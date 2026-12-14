import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  opendir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { ExecError } from "../core/types.ts";
import { windowsSystemRoot } from "../core/windows-environment.ts";
import { windowsPathName } from "../core/windows-paths.ts";

const execFileAsync = promisify(execFile);

export type CowCopyMode = "clone" | "copy";
export type CowCopyOperation = "sync" | "export" | "deps";

export interface CowCopyStats {
  readonly operation: CowCopyOperation;
  readonly mode: CowCopyMode;
  readonly files: number;
  readonly durationMs: number;
}

export interface CloneProbeOptions {
  readonly platform: NodeJS.Platform;
  readonly sourceRoot: string;
  readonly writableDir: string;
  readonly signal: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
  readonly windowsVolumeCache?: Map<string, boolean>;
}

export interface CopyPair {
  readonly src: string;
  readonly dst: string;
}

/**
 * Dependency trees cloned into fresh member worktrees only when CoW cloning is available.
 * Global caches such as `.pnpm-store` are excluded intentionally.
 */
export const CLONABLE_DEPENDENCY_DIRS = ["node_modules", ".venv", "venv"] as const;
const CLONABLE_DEPENDENCY_SET = new Set<string>(CLONABLE_DEPENDENCY_DIRS);
const DEP_SCAN_SKIP_DIRS = new Set([
  ".git",
  ".pibot",
  ".git-internal",
  ".pnpm-store",
  "__pycache__",
  ".ssh",
  ".aws",
  ".gnupg",
  ".Trash",
]);

const CONCURRENCY = 16;
const MAC_BATCH_MAX_FILES = 200;
const MAC_BATCH_MAX_ARG_BYTES = 64 * 1024;
const PROBE_BYTES = 4096;
const PROBE_TIMEOUT_MS = 5_000;
const WINDOWS_PROBE_TIMEOUT_MS = 10_000;
const COPY_TIMEOUT_MS = 30_000;
const DEP_CLONE_TIMEOUT_MS = 60_000;

export function isClonableDependencyDirName(name: string): boolean {
  return CLONABLE_DEPENDENCY_SET.has(name);
}

/**
 * Whether a `git status --porcelain=v1 --ignored=matching` entry names an ignored dependency
 * directory. Other ignored entries (such as `.env`) still mark a repository dirty.
 */
export function isIgnoredDependencyDirStatus(entry: string): boolean {
  if (!entry.startsWith("!! ")) return false;
  const normalized = entry.slice(3).replaceAll("\\", "/").replace(/\/+$/u, "");
  if (!normalized) return false;
  const lastSlash = normalized.lastIndexOf("/");
  const base = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
  return CLONABLE_DEPENDENCY_SET.has(base);
}

/** WSL mounts Windows drives over DrvFs/9p under `/mnt/<letter>`, which never supports FICLONE. */
export function isWslWindowsMount(targetPath: string): boolean {
  return /^\/mnt\/[a-z](?:\/|$)/iu.test(targetPath);
}

async function runTool(
  executable: string,
  args: readonly string[],
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ stdout: string }> {
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  const result = await execFileAsync(executable, args, {
    signal: combined,
    encoding: "utf8",
    maxBuffer: 256 * 1024,
    windowsHide: true,
  });
  return { stdout: result.stdout };
}

async function runPool<T>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (!items.length) return;
  let index = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (index < items.length) {
        signal.throwIfAborted();
        const item = items[index++];
        if (item !== undefined) await worker(item);
      }
    }),
  );
}

async function sameDevice(a: string, b: string): Promise<boolean> {
  const [sa, sb] = await Promise.all([lstat(a, { bigint: true }), lstat(b, { bigint: true })]);
  return sa.dev === sb.dev;
}

async function probeWindowsRefs(
  sourceRoot: string,
  writableDir: string,
  signal: AbortSignal,
  env?: NodeJS.ProcessEnv,
  cache?: Map<string, boolean>,
): Promise<boolean> {
  const srcName = windowsPathName(sourceRoot);
  const dstName = windowsPathName(writableDir);
  if (srcName.kind !== "drive" || dstName.kind !== "drive") return false;
  const drive = srcName.path.charAt(0).toUpperCase();
  if (!/^[A-Z]$/.test(drive) || drive !== dstName.path.charAt(0).toUpperCase()) return false;
  let refs = cache?.get(drive);
  if (refs === undefined) {
    try {
      const powershell = join(
        windowsSystemRoot(env ?? {}),
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      // DriveInfo.DriveFormat needs no administrator privileges and is invariant across UI locales
      // (unlike fsutil fsinfo volumeinfo).
      const { stdout } = await runTool(
        powershell,
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `[System.IO.DriveInfo]::new('${drive}').DriveFormat`,
        ],
        signal,
        WINDOWS_PROBE_TIMEOUT_MS,
      );
      refs = stdout.trim().toLowerCase() === "refs";
      cache?.set(drive, refs);
    } catch {
      if (signal.aborted) throw signal.reason;
      cache?.set(drive, false);
      return false;
    }
  }
  if (!refs) return false;
  // Confirm a real copy-on-write clone succeeds in writableDir before reporting clone support;
  // libuv rejects COPYFILE_FICLONE_FORCE on Windows with ENOSYS, while COPYFILE_FICLONE invokes
  // Windows CopyFile which performs kernel block cloning automatically on ReFS / Dev Drive.
  const tag = randomUUID();
  const probeSrc = join(writableDir, `.pibot-cow-probe-${tag}.src`);
  const probeDst = join(writableDir, `.pibot-cow-probe-${tag}.dst`);
  try {
    await writeFile(probeSrc, Buffer.alloc(PROBE_BYTES, 0x50), { flag: "wx", mode: 0o600 });
    await copyFile(probeSrc, probeDst, constants.COPYFILE_FICLONE);
    const info = await stat(probeDst);
    return info.size === PROBE_BYTES;
  } catch {
    if (signal.aborted) throw signal.reason;
    return false;
  } finally {
    await Promise.all([
      rm(probeSrc, { force: true }).catch(() => {
        // Best-effort probe cleanup; absent files are expected when probe setup failed early.
      }),
      rm(probeDst, { force: true }).catch(() => {
        // Best-effort probe cleanup; absent when the test clone failed.
      }),
    ]);
  }
}

/**
 * Probes whether copy-on-write cloning works from `sourceRoot` into `writableDir` without ever
 * writing to `sourceRoot`. Probe files live solely in `writableDir` and are always removed.
 */
export async function probeCloneSupport(options: CloneProbeOptions): Promise<boolean> {
  const { platform, sourceRoot, writableDir, signal } = options;
  signal.throwIfAborted();
  if (platform === "win32")
    return probeWindowsRefs(
      sourceRoot,
      writableDir,
      signal,
      options.env,
      options.windowsVolumeCache,
    );
  if (platform !== "darwin" && platform !== "linux") return false;
  if (platform === "linux" && (isWslWindowsMount(sourceRoot) || isWslWindowsMount(writableDir)))
    return false;
  try {
    if (!(await sameDevice(sourceRoot, writableDir))) return false;
  } catch {
    if (signal.aborted) throw signal.reason;
    return false;
  }
  const tag = randomUUID();
  const probeSrc = join(writableDir, `.pibot-cow-probe-${tag}.src`);
  const probeDst = join(writableDir, `.pibot-cow-probe-${tag}.dst`);
  try {
    await writeFile(probeSrc, Buffer.alloc(PROBE_BYTES, 0x50), { flag: "wx", mode: 0o600 });
    if (platform === "darwin") {
      // Node/libuv's COPYFILE_FICLONE uses fcopyfile on macOS and returns ENOSYS for
      // COPYFILE_FICLONE_FORCE. System `/bin/cp -c` invokes APFS clonefile(2) directly.
      await runTool("/bin/cp", ["-c", "--", probeSrc, probeDst], signal, PROBE_TIMEOUT_MS);
      return true;
    }
    await copyFile(probeSrc, probeDst, constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    if (signal.aborted) throw signal.reason;
    return false;
  } finally {
    await Promise.all([
      rm(probeSrc, { force: true }).catch(() => {
        // Best-effort probe cleanup; absent files are expected when probe setup failed early.
      }),
      rm(probeDst, { force: true }).catch(() => {
        // Best-effort probe cleanup; absent when clone was rejected by the filesystem.
      }),
    ]);
  }
}

/** Refuses copying over an existing symlink so clone/copy never writes outside the target root. */
async function assertSafeDestination(dst: string): Promise<void> {
  try {
    const info = await lstat(dst);
    if (!info.isFile() || info.isSymbolicLink()) throw new ExecError("invalid_input");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

/**
 * Copies one regular file preferring OS copy-on-write cloning and falling back silently to a
 * normal copy when cloning is unavailable.
 */
export async function copyFileCloneFirst(
  src: string,
  dst: string,
  options: {
    readonly platform: NodeJS.Platform;
    readonly cloneCapable: boolean;
    readonly signal: AbortSignal;
  },
): Promise<CowCopyMode> {
  options.signal.throwIfAborted();
  await assertSafeDestination(dst);
  if (options.platform === "darwin" && options.cloneCapable) {
    try {
      await runTool("/bin/cp", ["-c", "-f", "--", src, dst], options.signal, COPY_TIMEOUT_MS);
      return "clone";
    } catch {
      if (options.signal.aborted) throw options.signal.reason;
    }
  }
  await copyFile(src, dst, constants.COPYFILE_FICLONE);
  return options.platform !== "darwin" && options.cloneCapable ? "clone" : "copy";
}

interface MacBatch {
  readonly targetDir: string;
  readonly pairs: CopyPair[];
}

function buildMacBatches(pairs: readonly CopyPair[]): { batches: MacBatch[]; singles: CopyPair[] } {
  const byDir = new Map<string, CopyPair[]>();
  const singles: CopyPair[] = [];
  for (const pair of pairs) {
    if (basename(pair.src) !== basename(pair.dst)) {
      singles.push(pair);
      continue;
    }
    const dir = dirname(pair.dst);
    const list = byDir.get(dir);
    if (list) list.push(pair);
    else byDir.set(dir, [pair]);
  }
  const batches: MacBatch[] = [];
  for (const [targetDir, list] of byDir) {
    let chunk: CopyPair[] = [];
    let chunkBytes = Buffer.byteLength(targetDir);
    const seen = new Set<string>();
    for (const pair of list) {
      const name = basename(pair.dst);
      const size = Buffer.byteLength(pair.src) + 1;
      if (
        chunk.length > 0 &&
        (seen.has(name) ||
          chunk.length >= MAC_BATCH_MAX_FILES ||
          chunkBytes + size > MAC_BATCH_MAX_ARG_BYTES)
      ) {
        batches.push({ targetDir, pairs: chunk });
        chunk = [];
        chunkBytes = Buffer.byteLength(targetDir);
        seen.clear();
      }
      seen.add(name);
      chunk.push(pair);
      chunkBytes += size;
    }
    if (chunk.length) batches.push({ targetDir, pairs: chunk });
  }
  return { batches, singles };
}

/**
 * Copies a set of regular files whose target parent directories already exist, using OS cloning
 * when supported and silently falling back to normal copies otherwise.
 */
export async function copyFilesCloneFirst(
  pairs: readonly CopyPair[],
  options: {
    readonly platform: NodeJS.Platform;
    readonly cloneCapable: boolean;
    readonly signal: AbortSignal;
    readonly operation: CowCopyOperation;
  },
): Promise<CowCopyStats> {
  const started = performance.now();
  const { platform, cloneCapable, signal, operation } = options;
  if (!pairs.length) {
    return {
      operation,
      mode: cloneCapable ? "clone" : "copy",
      files: 0,
      durationMs: Math.round(performance.now() - started),
    };
  }
  let fellBackToPlain = !cloneCapable;
  if (platform === "darwin" && cloneCapable) {
    const { batches, singles } = buildMacBatches(pairs);
    await runPool(batches, CONCURRENCY, signal, async (batch) => {
      for (const pair of batch.pairs) await assertSafeDestination(pair.dst);
      try {
        await runTool(
          "/bin/cp",
          ["-c", "-f", "--", ...batch.pairs.map((pair) => pair.src), batch.targetDir],
          signal,
          COPY_TIMEOUT_MS,
        );
      } catch {
        if (signal.aborted) throw signal.reason;
        fellBackToPlain = true;
        for (const pair of batch.pairs) {
          signal.throwIfAborted();
          await copyFile(pair.src, pair.dst, constants.COPYFILE_FICLONE);
        }
      }
    });
    await runPool(singles, CONCURRENCY, signal, async (pair) => {
      const mode = await copyFileCloneFirst(pair.src, pair.dst, { platform, cloneCapable, signal });
      if (mode === "copy") fellBackToPlain = true;
    });
  } else {
    await runPool(pairs, CONCURRENCY, signal, async (pair) => {
      await assertSafeDestination(pair.dst);
      await copyFile(pair.src, pair.dst, constants.COPYFILE_FICLONE);
    });
  }
  return {
    operation,
    mode: fellBackToPlain ? "copy" : "clone",
    files: pairs.length,
    durationMs: Math.round(performance.now() - started),
  };
}

/** Finds clonable dependency directories up to `maxDepth` without following symlinks. */
export async function findDependencyDirs(
  root: string,
  options: {
    readonly signal: AbortSignal;
    readonly maxDepth?: number;
    readonly maxVisitedDirs?: number;
  },
): Promise<string[]> {
  const maxDepth = options.maxDepth ?? 2;
  const maxVisitedDirs = options.maxVisitedDirs ?? 512;
  const found: string[] = [];
  let visited = 0;
  const visit = async (directory: string, depth: number) => {
    if (visited >= maxVisitedDirs) return;
    visited++;
    let handle: Awaited<ReturnType<typeof opendir>>;
    try {
      handle = await opendir(directory);
    } catch {
      if (options.signal.aborted) throw options.signal.reason;
      return;
    }
    for await (const entry of handle) {
      options.signal.throwIfAborted();
      if (!entry.isDirectory()) continue;
      const full = join(directory, entry.name);
      if (CLONABLE_DEPENDENCY_SET.has(entry.name)) {
        found.push(relative(root, full).split(sep).join("/"));
        continue;
      }
      if (depth >= maxDepth || DEP_SCAN_SKIP_DIRS.has(entry.name)) continue;
      await visit(full, depth + 1);
    }
  };
  await visit(root, 0);
  return found;
}

async function countFilesQuick(root: string, signal: AbortSignal): Promise<number> {
  let files = 0;
  const visit = async (directory: string) => {
    const handle = await opendir(directory);
    for await (const entry of handle) {
      signal.throwIfAborted();
      if (entry.isDirectory()) await visit(join(directory, entry.name));
      else if (entry.isFile()) files++;
    }
  };
  await visit(root);
  return files;
}

async function cloneDirectoryByFiles(
  srcDir: string,
  dstDir: string,
  platform: NodeJS.Platform,
  signal: AbortSignal,
): Promise<number> {
  const copyFlag =
    platform === "linux" ? constants.COPYFILE_FICLONE_FORCE : constants.COPYFILE_FICLONE;
  const files: CopyPair[] = [];
  const links: { target: string; dst: string; src: string }[] = [];
  const walk = async (src: string, dst: string) => {
    await mkdir(dst, { recursive: true });
    const handle = await opendir(src);
    for await (const entry of handle) {
      signal.throwIfAborted();
      const s = join(src, entry.name);
      const d = join(dst, entry.name);
      if (entry.isDirectory()) await walk(s, d);
      else if (entry.isSymbolicLink()) links.push({ target: await readlink(s), dst: d, src: s });
      else if (entry.isFile()) files.push({ src: s, dst: d });
    }
  };
  await walk(srcDir, dstDir);
  await runPool(files, CONCURRENCY, signal, async (pair) => {
    await copyFile(pair.src, pair.dst, copyFlag);
  });
  for (const link of links) {
    signal.throwIfAborted();
    if (platform === "win32") {
      // Directory links in pnpm/venv on Windows can be recreated as junctions without admin rights.
      // Rebase targets that pointed inside srcDir so the worktree stays isolated from the source.
      const isDir = await stat(link.src)
        .then((info) => info.isDirectory())
        .catch(() => false);
      if (isDir) {
        const resolved = resolve(dirname(link.src), link.target);
        const relToSrc = relative(srcDir, resolved);
        const target =
          relToSrc &&
          !relToSrc.startsWith(`..${sep}`) &&
          relToSrc !== ".." &&
          !relToSrc.includes(":")
            ? join(dstDir, relToSrc)
            : resolved;
        await symlink(target, link.dst, "junction");
      } else {
        try {
          await symlink(link.target, link.dst, "file");
        } catch (error) {
          // Non-developer-mode Windows refuses file symlinks with EPERM; clone the target file.
          if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
          await copyFile(link.src, link.dst, copyFlag);
        }
      }
    } else {
      await symlink(link.target, link.dst);
    }
  }
  return files.length;
}

async function cloneOneDependencyDir(
  srcDir: string,
  dstDir: string,
  platform: NodeJS.Platform,
  signal: AbortSignal,
): Promise<{ cloned: boolean; files: number }> {
  try {
    if (platform === "darwin") {
      await runTool("/bin/cp", ["-cRP", "--", srcDir, dstDir], signal, DEP_CLONE_TIMEOUT_MS);
      const files = await countFilesQuick(dstDir, signal);
      return { cloned: true, files };
    }
    const files = await cloneDirectoryByFiles(srcDir, dstDir, platform, signal);
    return { cloned: true, files };
  } catch {
    await rm(dstDir, { recursive: true, force: true }).catch(() => {
      // Best-effort cleanup of a partial dependency clone so the worktree stays clean.
    });
    if (signal.aborted) throw signal.reason;
    return { cloned: false, files: 0 };
  }
}

function insideRoot(root: string, relPosix: string): string | undefined {
  const absolute = resolve(root, ...relPosix.split("/"));
  return absolute !== root && absolute.startsWith(`${root}${sep}`) ? absolute : undefined;
}

/**
 * Clones eligible dependency directories into a fresh worktree only when copy-on-write cloning is
 * supported on the underlying volume. Never falls back to a plain copy.
 */
export async function cloneDependencyDirectories(input: {
  readonly sourceRoot: string;
  readonly worktreeRoot: string;
  readonly candidates: readonly string[];
  readonly platform: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly signal: AbortSignal;
  readonly windowsVolumeCache?: Map<string, boolean>;
  readonly assertAuthorized: () => void;
}): Promise<{ clonedDirs: number; skippedDirs: number; copy: CowCopyStats }> {
  const started = performance.now();
  const { sourceRoot, worktreeRoot, candidates, platform, signal } = input;
  if (!candidates.length) {
    return {
      clonedDirs: 0,
      skippedDirs: 0,
      copy: { operation: "deps", mode: "copy", files: 0, durationMs: 0 },
    };
  }
  const cloneCapable = await probeCloneSupport({
    platform,
    sourceRoot,
    writableDir: worktreeRoot,
    signal,
    env: input.env,
    windowsVolumeCache: input.windowsVolumeCache,
  });
  if (!cloneCapable) {
    return {
      clonedDirs: 0,
      skippedDirs: candidates.length,
      copy: {
        operation: "deps",
        mode: "copy",
        files: 0,
        durationMs: Math.round(performance.now() - started),
      },
    };
  }
  let clonedDirs = 0;
  let skippedDirs = 0;
  let totalFiles = 0;
  for (const rel of candidates) {
    signal.throwIfAborted();
    input.assertAuthorized();
    const srcDir = insideRoot(sourceRoot, rel);
    const dstDir = insideRoot(worktreeRoot, rel);
    if (!srcDir || !dstDir) {
      skippedDirs++;
      continue;
    }
    const srcInfo = await lstat(srcDir).catch(() => undefined);
    if (!srcInfo?.isDirectory() || srcInfo.isSymbolicLink()) {
      skippedDirs++;
      continue;
    }
    // Skip if the worktree already has this path (e.g., tracked in Git) or its parent is absent.
    const dstExists = (await lstat(dstDir).catch(() => undefined)) !== undefined;
    const dstParentInfo = await lstat(dirname(dstDir)).catch(() => undefined);
    if (dstExists || !dstParentInfo?.isDirectory() || dstParentInfo.isSymbolicLink()) {
      skippedDirs++;
      continue;
    }
    const result = await cloneOneDependencyDir(srcDir, dstDir, platform, signal);
    if (result.cloned) {
      clonedDirs++;
      totalFiles += result.files;
    } else {
      skippedDirs++;
    }
  }
  return {
    clonedDirs,
    skippedDirs,
    copy: {
      operation: "deps",
      mode: "clone",
      files: totalFiles,
      durationMs: Math.round(performance.now() - started),
    },
  };
}
