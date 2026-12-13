import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  opendir,
  readFile,
  realpath,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { ExecError, type ExecOptions } from "../core/types.ts";
import { findGit, type GitProcessOptions, spawnGit } from "../git/git-process.ts";
import { gitHardening } from "../git/git-program.ts";
import {
  CLONABLE_DEPENDENCY_DIRS,
  type CopyPair,
  type CowCopyStats,
  copyFilesCloneFirst,
  probeCloneSupport,
} from "./cow-copy.ts";

/**
 * Group plans on a folder that is not a usable Git repository (maintainers 2026-11-14): Pi Bot keeps
 * its own repository under `<folder>/.pibot/managed-git/<id>` so plan steps can branch managed
 * worktrees from it. Git only lists source files when the folder is already a Git working tree.
 * Files move between the folder and this repository by bounded copies checked against a manifest of
 * what each side last agreed on, so a file someone else changed is a conflict, never overwritten.
 */
const CONTAINER = [".pibot", "managed-git"] as const;
const MANIFEST = "pibot-folder.json";
const MAX_FILES = 5_000;
const MAX_GIT_FILES = 15_000;
const MAX_BYTES = 200 * 1024 * 1024;
/**
 * Measured on macOS APFS (20k source files / 377 MiB: ~1.7 s concurrent sha256 walk, ~2.6 s
 * CoW clone, ~8.7 s Git index/commit). When cloning works, bytes are no longer a copy bottleneck;
 * file count and hash-time caps still bound sync latency well inside the 120 s step timeout.
 */
const COW_MAX_FILES = 50_000;
const COW_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const COW_MAX_WALK_MS = 30_000;
const HASH_CONCURRENCY = 16;
/** Bigger files stay only in the folder: members can still read them there. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const GIT_CONTENT_FLAGS = ["--cached", "--others", "--exclude-standard"];
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Never copied: Pi Bot's own metadata, other repositories, dependency trees and secrets. */
const SKIP_DIRS = new Set([
  ".pibot",
  ".git",
  ".git-internal",
  "node_modules",
  ".venv",
  "venv",
  ".pnpm-store",
  "__pycache__",
  ".ssh",
  ".aws",
  ".gnupg",
  ".Trash",
]);
const SKIP_FILES = new Set([
  ".DS_Store",
  ".git",
  ".git-internal",
  ".netrc",
  ".npmrc",
  ".git-credentials",
  ".gitconfig",
]);
const ManifestSchema = z.strictObject({
  version: z.literal(1),
  gitSource: z.literal(true).optional(),
  files: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
});
type Manifest = z.infer<typeof ManifestSchema>;
type Tree = Map<string, { hash: string; size: number }>;

export class ManagedFolderError extends ExecError {
  constructor(
    readonly folderCode:
      | "managed_folder_too_large"
      | "managed_folder_unsafe"
      | "managed_folder_git_failed",
  ) {
    super("invalid_input");
  }
}

export function managedFolderRepository(folder: string, id: string) {
  if (!ID.test(id)) throw new ManagedFolderError("managed_folder_unsafe");
  return join(folder, ...CONTAINER, id);
}

/** The repository belongs to `folder` only at this exact place; anything else is foreign. */
export function isManagedFolderRepository(folder: string, path: string) {
  const parts = relative(folder, path).split(sep);
  return (
    parts.length === 3 &&
    parts[0] === CONTAINER[0] &&
    parts[1] === CONTAINER[1] &&
    ID.test(parts[2] ?? "")
  );
}

function skipped(name: string) {
  return (
    SKIP_FILES.has(name) ||
    name === ".env" ||
    name.startsWith(".env.") ||
    /\.(?:pem|p12|pfx|key)$/i.test(name) ||
    /[\0\r\n]/.test(name)
  );
}

interface WalkLimits {
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly maxWalkMs?: number;
}

function walkLimits(cloneCapable: boolean, gitSource: boolean): WalkLimits {
  if (cloneCapable) {
    return {
      maxFiles: COW_MAX_FILES,
      maxBytes: COW_MAX_BYTES,
      maxWalkMs: COW_MAX_WALK_MS,
    };
  }
  return {
    maxFiles: gitSource ? MAX_GIT_FILES : MAX_FILES,
    maxBytes: MAX_BYTES,
  };
}

/** Regular files only (no links, devices or hard-linked files), bounded by count, size and time. */
async function walk(
  root: string,
  exclude: readonly string[],
  signal: AbortSignal,
  limits: WalkLimits,
  git?: { paths: ReadonlySet<string> },
) {
  const started = performance.now();
  const checkBudget = () => {
    if (limits.maxWalkMs !== undefined && performance.now() - started > limits.maxWalkMs)
      throw new ManagedFolderError("managed_folder_too_large");
  };
  const files: Tree = new Map();
  const pending: { name: string; path: string; size: number }[] = [];
  const directories = new Set<string>();
  for (const file of git?.paths ?? []) {
    for (let i = file.indexOf("/"); i !== -1; i = file.indexOf("/", i + 1))
      directories.add(file.slice(0, i));
  }
  let bytes = 0;
  const visit = async (directory: string) => {
    const handle = await opendir(directory);
    for await (const entry of handle) {
      signal.throwIfAborted();
      checkBudget();
      const path = join(directory, entry.name);
      const name = relative(root, path).split(sep).join("/");
      if (entry.isDirectory()) {
        if (
          SKIP_DIRS.has(entry.name) ||
          exclude.some((item) => item === path) ||
          (git && !directories.has(name))
        )
          continue;
        await visit(path);
        continue;
      }
      if (!entry.isFile() || skipped(entry.name) || (git && !git.paths.has(name))) continue;
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE_BYTES) continue;
      bytes += info.size;
      if (pending.length >= limits.maxFiles || bytes > limits.maxBytes)
        throw new ManagedFolderError("managed_folder_too_large");
      pending.push({ name, path, size: info.size });
    }
  };
  await visit(root);
  let cursor = 0;
  const workers = Math.min(HASH_CONCURRENCY, pending.length);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (cursor < pending.length) {
        signal.throwIfAborted();
        checkBudget();
        const item = pending[cursor++];
        if (!item) continue;
        const hash = createHash("sha256")
          .update(await readFile(item.path))
          .digest("hex");
        files.set(item.name, { hash, size: item.size });
      }
    }),
  );
  return files;
}

async function fileHash(path: string) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1) return "foreign";
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Walk only real directories, optionally creating the ones that are missing. */
async function realParents(root: string, path: string, create = true) {
  let current = root;
  for (const part of relative(root, dirname(path)).split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (!info.isDirectory()) throw new ManagedFolderError("managed_folder_unsafe");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!create) return false;
      await mkdir(current).catch((failure: NodeJS.ErrnoException) => {
        if (failure.code !== "EEXIST") throw failure;
      });
      if (!(await lstat(current)).isDirectory())
        throw new ManagedFolderError("managed_folder_unsafe");
    }
  }
  return true;
}

function inside(root: string, relativePath: string) {
  const absolute = resolve(root, ...relativePath.split("/"));
  if (absolute === root || !absolute.startsWith(`${root}${sep}`))
    throw new ManagedFolderError("managed_folder_unsafe");
  return absolute;
}

export function createManagedFolders(
  options: Pick<ExecOptions, "platform" | "env" | "tempDir" | "resourcesDir">,
) {
  // An empty HOME: the user's global Git config (filters, hooks, signing) never applies here.
  const home = join(options.tempDir, "managed-folder-home");
  const processOptions: GitProcessOptions = {
    platform: options.platform,
    env: options.env,
    userHome: home,
    resourcesDir: options.resourcesDir,
  };
  async function git(repository: string, args: string[], signal: AbortSignal) {
    const program = await findGit(processOptions);
    if (!program) throw new ExecError("git_unavailable");
    await mkdir(home, { recursive: true, mode: 0o700 });
    const result = await spawnGit(processOptions, {
      executable: program,
      args: [
        ...gitHardening(options.platform, program),
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.safecrlf=false",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "init.defaultBranch=main",
        "-c",
        "user.name=Pi Bot",
        "-c",
        "user.email=pibot@localhost",
        ...(options.platform === "win32" ? ["-c", `safe.directory=${repository}`] : []),
        ...args,
      ],
      cwd: repository,
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      cancelled: () => signal.aborted,
      // CoW-enabled repos admit up to 50k files, whose `ls-files -z` listing can exceed 4 MiB.
      maxBytes: 16 * 1024 * 1024,
    });
    if (result.exitCode !== 0 || result.overflow)
      throw new ManagedFolderError("managed_folder_git_failed");
    return result.stdout.toString("utf8");
  }
  // One operation per repository at a time: steps of one plan start together and share it.
  const chains = new Map<string, Promise<unknown>>();
  const windowsVolumeCache = new Map<string, boolean>();
  const shadowExcludePatterns = [".pibot", ...CLONABLE_DEPENDENCY_DIRS.map((dir) => `${dir}/`)];
  /**
   * Keeps `.pibot` and CoW-cloned dependency trees ignored in Pi Bot's shadow repository so member
   * worktrees can use cloned `node_modules`/`.venv` without polluting `git status` or commits.
   */
  async function ensureShadowExclude(repository: string) {
    const excludeFile = join(repository, ".git", "info", "exclude");
    const existing = await readFile(excludeFile, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    const lines = new Set(existing.split(/\r?\n/u).map((line) => line.trim()));
    const missing = shadowExcludePatterns.filter((pattern) => !lines.has(pattern));
    if (!missing.length) return;
    await mkdir(dirname(excludeFile), { recursive: true });
    const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
    await writeFile(excludeFile, `${existing}${prefix}${missing.join("\n")}\n`);
  }
  function serial<T>(repository: string, operation: () => Promise<T>): Promise<T> {
    const prior = chains.get(repository) ?? Promise.resolve();
    const next = prior.then(operation, operation);
    const tail = next.catch(() => {});
    chains.set(repository, tail);
    void tail.then(() => {
      if (chains.get(repository) === tail) chains.delete(repository);
    });
    return next;
  }
  async function manifest(repository: string): Promise<Manifest> {
    try {
      return ManifestSchema.parse(
        JSON.parse(await readFile(join(repository, ".git", MANIFEST), "utf8")),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, files: {} };
      throw new ManagedFolderError("managed_folder_unsafe");
    }
  }
  const save = (repository: string, value: Manifest) =>
    writeFile(join(repository, ".git", MANIFEST), JSON.stringify(value), { mode: 0o600 });
  async function gitPaths(repository: string, flags: string[], signal: AbortSignal) {
    return new Set(
      (await git(repository, ["ls-files", "-z", ...flags, "--", "."], signal))
        .split("\0")
        .filter(Boolean),
    );
  }
  async function commit(
    repository: string,
    message: string,
    signal: AbortSignal,
    first: boolean,
    force: string[],
  ) {
    await git(repository, ["add", "-A", "--", "."], signal);
    if (force.length) {
      // A tracked input can also match .gitignore. Admit just those exact paths.
      const pathspec = join(repository, ".git", `pibot-paths-${randomUUID()}`);
      await writeFile(pathspec, `${force.join("\0")}\0`, { flag: "wx", mode: 0o600 });
      try {
        await git(
          repository,
          [
            "--literal-pathspecs",
            "add",
            "-f",
            `--pathspec-from-file=${pathspec}`,
            "--pathspec-file-nul",
          ],
          signal,
        );
      } finally {
        await unlink(pathspec);
      }
    }
    // The first commit exists even for an empty folder: worktrees branch from a real HEAD.
    if (!first && !(await git(repository, ["status", "--porcelain", "-z"], signal))) return false;
    await git(
      repository,
      ["commit", "-q", "--no-verify", ...(first ? ["--allow-empty"] : []), "-m", message],
      signal,
    );
    return true;
  }
  const ops = {
    async hasSnapshot(folder: string, repository: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!isManagedFolderRepository(folder, repository))
        throw new ManagedFolderError("managed_folder_unsafe");
      const head = join(repository, ".git", "HEAD");
      if (!(await realParents(folder, head, false))) return false;
      const marker = join(repository, ".git", MANIFEST);
      const [headHash, markerHash] = await Promise.all([fileHash(head), fileHash(marker)]);
      if (headHash === "foreign" || markerHash === "foreign")
        throw new ManagedFolderError("managed_folder_unsafe");
      if (!headHash || !markerHash) return false;
      await manifest(repository);
      signal.throwIfAborted();
      return true;
    },
    /**
     * Brings the folder's current files into the repository (first call creates it with a base
     * commit). The folder side wins only where it changed since the last agreement, so merged
     * results that were already written back are never replaced by older copies.
     */
    async sync(input: {
      folder: string;
      repository: string;
      exclude: readonly string[];
      signal: AbortSignal;
      gitSource?: true;
    }) {
      const { folder, repository, signal } = input;
      if (!isManagedFolderRepository(folder, repository))
        throw new ManagedFolderError("managed_folder_unsafe");
      await realParents(folder, join(repository, "x"));
      const fresh = (await fileHash(join(repository, ".git", "HEAD"))) === undefined;
      if (fresh) {
        await git(repository, ["init", "-q"], signal);
      }
      await ensureShadowExclude(repository);
      const known = await manifest(repository);
      if (input.gitSource) known.gitSource = true;
      if (known.gitSource) {
        const root = (await git(folder, ["rev-parse", "--show-toplevel"], signal)).replace(
          /\r?\n$/u,
          "",
        );
        if (!root || (await realpath(root)) !== (await realpath(folder)))
          throw new ManagedFolderError("managed_folder_unsafe");
      }
      const cloneCapable = await probeCloneSupport({
        platform: options.platform,
        env: options.env,
        sourceRoot: folder,
        writableDir: join(repository, ".git"),
        signal,
        windowsVolumeCache,
      });
      const limits = walkLimits(cloneCapable, !!known.gitSource);
      const source = await walk(
        folder,
        [...input.exclude, join(folder, CONTAINER[0])],
        signal,
        limits,
        known.gitSource ? { paths: await gitPaths(folder, GIT_CONTENT_FLAGS, signal) } : undefined,
      );
      const copy = await walk(
        repository,
        [],
        signal,
        limits,
        known.gitSource
          ? { paths: await gitPaths(repository, GIT_CONTENT_FLAGS, signal) }
          : undefined,
      );
      const toCopy: { path: string; pair: CopyPair; hash: string }[] = [];
      const createdDirs = new Set<string>();
      for (const [path, file] of source) {
        if (known.files[path] === file.hash) continue;
        if (copy.get(path)?.hash !== file.hash) {
          const target = inside(repository, path);
          const parent = dirname(target);
          if (!createdDirs.has(parent)) {
            await realParents(repository, target);
            createdDirs.add(parent);
          }
          toCopy.push({ path, pair: { src: inside(folder, path), dst: target }, hash: file.hash });
        } else {
          known.files[path] = file.hash;
        }
      }
      const copyStats: CowCopyStats = await copyFilesCloneFirst(
        toCopy.map((item) => item.pair),
        {
          platform: options.platform,
          cloneCapable,
          signal,
          operation: "sync",
        },
      );
      if (known.gitSource && toCopy.length) {
        // Re-verify cloned bytes against the walked digest so concurrent user edits fail loudly.
        let cursor = 0;
        const workers = Math.min(HASH_CONCURRENCY, toCopy.length);
        await Promise.all(
          Array.from({ length: workers }, async () => {
            while (cursor < toCopy.length) {
              signal.throwIfAborted();
              const item = toCopy[cursor++];
              if (!item) continue;
              const actual = createHash("sha256")
                .update(await readFile(item.pair.dst))
                .digest("hex");
              if (actual !== item.hash) {
                await unlink(item.pair.dst).catch(() => {
                  // Best-effort removal of a concurrently modified copy before throwing conflict.
                });
                throw new ExecError("file_conflict");
              }
            }
          }),
        );
      }
      for (const item of toCopy) known.files[item.path] = item.hash;
      for (const [path, hash] of Object.entries(known.files)) {
        if (source.has(path)) continue;
        if (copy.get(path)?.hash === hash) await unlink(inside(repository, path));
        delete known.files[path];
      }
      const ignored = known.gitSource
        ? await gitPaths(folder, ["--cached", "--ignored", "--exclude-standard"], signal)
        : [];
      const force = [...ignored].filter((path) => source.has(path));
      const changed = await commit(repository, fresh ? "base" : "sync", signal, fresh, force);
      await save(repository, known);
      return { changed, copy: copyStats };
    },
    /**
     * Writes the repository's merged files back into the folder. Every target is checked first
     * and nothing is written when any of them changed since the last agreement.
     */
    async export(input: {
      folder: string;
      repository: string;
      signal: AbortSignal;
      assertAuthorized(): void;
    }) {
      const { folder, repository, signal } = input;
      if (!isManagedFolderRepository(folder, repository))
        throw new ManagedFolderError("managed_folder_unsafe");
      const known = await manifest(repository);
      const cloneCapable = await probeCloneSupport({
        platform: options.platform,
        env: options.env,
        sourceRoot: folder,
        writableDir: join(repository, ".git"),
        signal,
        windowsVolumeCache,
      });
      const limits = walkLimits(cloneCapable, !!known.gitSource);
      const merged = await walk(
        repository,
        [],
        signal,
        limits,
        known.gitSource ? { paths: await gitPaths(repository, ["--cached"], signal) } : undefined,
      );
      const writes: string[] = [],
        removals: string[] = [],
        conflicts: string[] = [];
      for (const [path, file] of merged) {
        const expected = known.files[path];
        if (expected === file.hash) continue;
        const current = await fileHash(inside(folder, path));
        if (current === file.hash) known.files[path] = file.hash;
        else if (current === expected) writes.push(path);
        else conflicts.push(path);
      }
      for (const [path, hash] of Object.entries(known.files)) {
        if (merged.has(path)) continue;
        const current = await fileHash(inside(folder, path));
        if (current === undefined) delete known.files[path];
        else if (current === hash) removals.push(path);
        else conflicts.push(path);
      }
      if (conflicts.length) {
        return {
          written: [],
          removed: [],
          conflicts,
          copy: {
            operation: "export" as const,
            mode: cloneCapable ? ("clone" as const) : ("copy" as const),
            files: 0,
            durationMs: 0,
          },
        };
      }
      input.assertAuthorized();
      const writePairs: CopyPair[] = [];
      const createdDirs = new Set<string>();
      for (const path of writes) {
        signal.throwIfAborted();
        const target = inside(folder, path);
        const parent = dirname(target);
        if (!createdDirs.has(parent)) {
          await realParents(folder, target);
          createdDirs.add(parent);
        }
        writePairs.push({ src: inside(repository, path), dst: target });
      }
      const copyStats = await copyFilesCloneFirst(writePairs, {
        platform: options.platform,
        cloneCapable,
        signal,
        operation: "export",
      });
      for (const path of writes) known.files[path] = merged.get(path)?.hash as string;
      for (const path of removals) {
        signal.throwIfAborted();
        await unlink(inside(folder, path));
        delete known.files[path];
      }
      await save(repository, known);
      return { written: writes, removed: removals, conflicts, copy: copyStats };
    },
    /** Undoes a merge whose write-back was refused, so the repository never runs ahead. */
    async rewind(input: { folder: string; repository: string; head: string; signal: AbortSignal }) {
      if (
        !isManagedFolderRepository(input.folder, input.repository) ||
        !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(input.head)
      )
        throw new ManagedFolderError("managed_folder_unsafe");
      await git(input.repository, ["reset", "-q", "--hard", input.head], input.signal);
    },
    /** Removes the whole repository; its container goes too once empty. */
    async remove(input: { folder: string; repository: string }) {
      if (!isManagedFolderRepository(input.folder, input.repository))
        throw new ManagedFolderError("managed_folder_unsafe");
      const info = await lstat(input.repository).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!info) return;
      if (!info.isDirectory()) throw new ManagedFolderError("managed_folder_unsafe");
      await rm(input.repository, { recursive: true, force: true, maxRetries: 3 });
      await rmdir(dirname(input.repository)).catch(() => {
        // Another plan's repository still lives in the container; it stays.
      });
    },
  };
  return {
    hasSnapshot: (folder: string, repository: string, signal: AbortSignal) =>
      serial(repository, () => ops.hasSnapshot(folder, repository, signal)),
    sync: (input: Parameters<typeof ops.sync>[0]) =>
      serial(input.repository, () => ops.sync(input)),
    export: (input: Parameters<typeof ops.export>[0]) =>
      serial(input.repository, () => ops.export(input)),
    rewind: (input: Parameters<typeof ops.rewind>[0]) =>
      serial(input.repository, () => ops.rewind(input)),
    remove: (input: Parameters<typeof ops.remove>[0]) =>
      serial(input.repository, () => ops.remove(input)),
  };
}
export type ManagedFolders = ReturnType<typeof createManagedFolders>;
