import { execFile } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, copyFile, lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, win32 } from "node:path";
import { promisify } from "node:util";
import { installedWindowsRoot } from "../core/windows-environment.ts";

const execFileAsync = promisify(execFile);

/** Matches Visual C++ runtime DLLs bundled beside `srt-win.exe` (for example `vcruntime140.dll`). */
const SIBLING_DLL_PATTERN = /^(?:vcruntime|msvcp|concrt)[^\\/]*\.dll$/iu;

export type SrtWinStageEventKind = "staged" | "mismatch" | "failed";

export interface SrtWinStageEvent {
  kind: SrtWinStageEventKind;
  detail?:
    | "hash_mismatch"
    | "unexpected_file"
    | "missing_file"
    | "symlink_detected"
    | "acl_failed"
    | "stage_error";
}

export type SrtWinStageAudit = (event: SrtWinStageEvent) => void;

export class SrtWinStageError extends Error {
  constructor(
    readonly detail: NonNullable<SrtWinStageEvent["detail"]>,
    message = `srt_win_stage_${detail}`,
  ) {
    super(message);
    this.name = "SrtWinStageError";
  }
}

interface FileDigestCacheEntry {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  sha256: string;
}

interface ExpectedFile {
  name: string;
  sourcePath: string;
  sha256: string;
  size: number;
}

const sourceDigestCache = new Map<string, FileDigestCacheEntry>();
const stagedDigestCache = new Map<string, FileDigestCacheEntry>();
let cachedUserSid: Promise<string> | undefined;
let stagingQueue: Promise<unknown> = Promise.resolve();

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && value) return value;
  }
  return undefined;
}

function normalizeLocal(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/^"(.*)"$/, "$1");
  if (!/^[A-Za-z]:[\\/]/u.test(trimmed)) return undefined;
  const normalized = win32.normalize(trimmed);
  return `${normalized.charAt(0).toUpperCase()}${normalized.slice(1)}`;
}

function sameOrAncestor(ancestor: string, target: string): boolean {
  const a = normalizeLocal(ancestor)?.toLowerCase().replace(/\\+$/, "");
  const t = normalizeLocal(target)?.toLowerCase().replace(/\\+$/, "");
  if (!a || !t) return false;
  if (a.length === 2 && a[1] === ":") return t === a || t.startsWith(`${a}\\`);
  return t === a || t.startsWith(`${a}\\`);
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function digestsEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

async function cachedSha256(
  filePath: string,
  cache: Map<string, FileDigestCacheEntry>,
): Promise<{ sha256: string; size: number } | undefined> {
  const info = await lstat(filePath).catch(() => undefined);
  if (!info || info.isSymbolicLink() || !info.isFile()) return undefined;
  const key = filePath.toLowerCase();
  const prev = cache.get(key);
  if (
    prev &&
    prev.size === info.size &&
    prev.mtimeMs === info.mtimeMs &&
    prev.ctimeMs === info.ctimeMs &&
    prev.ino === info.ino
  ) {
    return { sha256: prev.sha256, size: prev.size };
  }
  const sha256 = await sha256File(filePath);
  cache.set(key, {
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
    ino: info.ino,
    sha256,
  });
  return { sha256, size: info.size };
}

/** Collects `srt-win.exe` and every bundled VC++ runtime DLL sitting beside it. */
async function bundledFiles(sourceExe: string): Promise<Map<string, ExpectedFile>> {
  const exeDigest = await cachedSha256(sourceExe, sourceDigestCache);
  if (!exeDigest) throw new SrtWinStageError("missing_file");
  const expected = new Map<string, ExpectedFile>();
  expected.set("srt-win.exe", {
    name: "srt-win.exe",
    sourcePath: sourceExe,
    sha256: exeDigest.sha256,
    size: exeDigest.size,
  });
  const sourceDir = dirname(sourceExe);
  const siblings = await readdir(sourceDir, { withFileTypes: true }).catch(() => []);
  for (const entry of siblings) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    if (!SIBLING_DLL_PATTERN.test(entry.name)) continue;
    const siblingPath = win32.join(sourceDir, entry.name);
    const digest = await cachedSha256(siblingPath, sourceDigestCache);
    if (!digest) continue;
    expected.set(entry.name.toLowerCase(), {
      name: entry.name,
      sourcePath: siblingPath,
      sha256: digest.sha256,
      size: digest.size,
    });
  }
  return expected;
}

async function isRealDirectory(dirPath: string): Promise<"ok" | "missing" | "symlink"> {
  const info = await lstat(dirPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
  if (!info) return "missing";
  if (info.isSymbolicLink() || !info.isDirectory()) return "symlink";
  const resolved = await realpath(dirPath).catch(() => undefined);
  const normA = normalizeLocal(dirPath)?.toLowerCase().replace(/\\+$/, "");
  const normB = resolved ? normalizeLocal(resolved)?.toLowerCase().replace(/\\+$/, "") : undefined;
  if (!normA || !normB || normA !== normB) return "symlink";
  return "ok";
}

async function verifyStagedDirectory(
  targetDir: string,
  expected: Map<string, ExpectedFile>,
): Promise<
  { ok: true } | { ok: false; exists: boolean; detail: NonNullable<SrtWinStageEvent["detail"]> }
> {
  const dirState = await isRealDirectory(targetDir);
  if (dirState === "missing") return { ok: false, exists: false, detail: "missing_file" };
  if (dirState === "symlink") return { ok: false, exists: true, detail: "symlink_detected" };

  const entries = await readdir(targetDir, { withFileTypes: true }).catch(() => undefined);
  if (!entries) return { ok: false, exists: true, detail: "stage_error" };

  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) {
      return { ok: false, exists: true, detail: "unexpected_file" };
    }
    const lower = entry.name.toLowerCase();
    const spec = expected.get(lower);
    if (!spec) {
      // Any unexpected sibling DLL (e.g. version.dll search-order hijack) or leftover file fails closed.
      return { ok: false, exists: true, detail: "unexpected_file" };
    }
    seen.add(lower);
    const destPath = win32.join(targetDir, entry.name);
    const actual = await cachedSha256(destPath, stagedDigestCache).catch(() => undefined);
    if (!actual) return { ok: false, exists: true, detail: "symlink_detected" };
    if (actual.size !== spec.size || !digestsEqual(actual.sha256, spec.sha256)) {
      stagedDigestCache.delete(destPath.toLowerCase());
      return { ok: false, exists: true, detail: "hash_mismatch" };
    }
  }
  if (seen.size !== expected.size) {
    return { ok: false, exists: true, detail: "missing_file" };
  }
  return { ok: true };
}

async function resolveCurrentUserSid(systemRoot: string): Promise<string> {
  cachedUserSid ??= (async () => {
    const whoami = win32.join(systemRoot, "System32", "whoami.exe");
    const { stdout } = await execFileAsync(whoami, ["/user", "/fo", "csv", "/nh"], {
      windowsHide: true,
      timeout: 10_000,
      encoding: "utf8",
    });
    const match = /\b(S-1-5-\d+(?:-\d+)+)\b/u.exec(stdout);
    if (!match?.[1]) throw new SrtWinStageError("acl_failed");
    return match[1];
  })().catch((error) => {
    cachedUserSid = undefined;
    throw error;
  });
  return cachedUserSid;
}

/**
 * Stamps an explicit non-inheriting DACL on the staged directory so other local standard users
 * cannot plant or replace `srt-win.exe` or sibling DLLs:
 * - SYSTEM (`*S-1-5-18`) and Administrators (`*S-1-5-32-544`): Full Control
 * - Current installing user SID: Modify
 * - Users (`*S-1-5-32-545`) and `srt-sandbox` (when provisioned): Read & Execute only
 */
async function hardenStagedDirectoryAcl(targetDir: string, env: NodeJS.ProcessEnv): Promise<void> {
  const systemRoot = installedWindowsRoot(env);
  if (!systemRoot) throw new SrtWinStageError("acl_failed");
  const icacls = win32.join(systemRoot, "System32", "icacls.exe");
  const userSid = await resolveCurrentUserSid(systemRoot);
  try {
    await execFileAsync(
      icacls,
      [
        targetDir,
        "/inheritance:r",
        "/grant:r",
        "*S-1-5-18:(OI)(CI)F",
        "*S-1-5-32-544:(OI)(CI)F",
        `*${userSid}:(OI)(CI)M`,
        "*S-1-5-32-545:(OI)(CI)RX",
      ],
      { windowsHide: true, timeout: 15_000, encoding: "utf8" },
    );
  } catch {
    throw new SrtWinStageError("acl_failed");
  }
  // Best-effort explicit RX grant for `srt-sandbox`; succeeds once provisioned, while
  // BUILTIN\Users (`*S-1-5-32-545`) already grants RX before or after provisioning.
  await execFileAsync(icacls, [targetDir, "/grant", "srt-sandbox:(OI)(CI)RX"], {
    windowsHide: true,
    timeout: 10_000,
    encoding: "utf8",
  }).catch(() => undefined);
}

async function pruneOldStageFolders(stageRoot: string, keepName: string): Promise<void> {
  const entries = await readdir(stageRoot, { withFileTypes: true }).catch(() => []);
  const keepLower = keepName.toLowerCase();
  for (const entry of entries) {
    if (entry.name.toLowerCase() === keepLower) continue;
    await rm(win32.join(stageRoot, entry.name), { recursive: true, force: true }).catch(() => {
      // Another running Pi Bot process may still hold an older version open; clean on next start.
    });
  }
}

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = stagingQueue.then(work, work);
  stagingQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Stages `srt-win.exe` and its bundled VC++ runtime DLLs into a hardened directory under
 * `%ProgramData%\Pi Bot\srt-win\<arch>-<sha256Prefix>\` when the bundled binary sits inside
 * `%USERPROFILE%` (per-user NSIS installs where `CreateProcessWithLogonW(srt-sandbox)` cannot
 * traverse `%USERPROFILE%`).
 *
 * Security invariants:
 * - Elevated operations (install/uninstall behind UAC) NEVER call this; they run the bundled path.
 * - Before every use, verifies that neither the staged directory nor any file is a symlink, that
 *   NO unexpected sibling files exist, and that SHA-256 of `srt-win.exe` and every sibling DLL
 *   matches the bundled originals (cached per process and re-hashed on any stat change).
 * - On any mismatch or unexpected file, audits the event, deletes the directory, and re-stages
 *   with an explicit non-inheriting ACL — or refuses with `SrtWinStageError` if cleanup/hardening
 *   fails. Never trusts pre-existing files in `%ProgramData%`.
 */
export async function ensureVerifiedStagedSrtWin(options: {
  sourceExe: string;
  arch: "x64" | "arm64";
  env?: NodeJS.ProcessEnv;
  onStageEvent?: SrtWinStageAudit;
}): Promise<string> {
  if (process.platform !== "win32") return options.sourceExe;
  const env = options.env ?? process.env;
  const profileRoot = envValue(env, "USERPROFILE") ?? homedir();
  if (!profileRoot || !sameOrAncestor(profileRoot, options.sourceExe)) {
    return options.sourceExe;
  }
  const drive = normalizeLocal(options.sourceExe)?.charAt(0);
  const programData =
    envValue(env, "ProgramData") ?? (drive ? `${drive}:\\ProgramData` : undefined);
  if (!programData) throw new SrtWinStageError("stage_error");

  return serialize(async () => {
    const expected = await bundledFiles(options.sourceExe);
    const exeSpec = expected.get("srt-win.exe");
    if (!exeSpec) throw new SrtWinStageError("missing_file");

    const piBotRoot = win32.join(programData, "Pi Bot");
    const stageRoot = win32.join(piBotRoot, "srt-win");
    const versionTag = `${options.arch}-${exeSpec.sha256.slice(0, 16)}`;
    const targetDir = win32.join(stageRoot, versionTag);
    const targetExe = win32.join(targetDir, "srt-win.exe");

    // Verify parent roots are not symlinks/junctions before trusting anything beneath them.
    for (const parent of [piBotRoot, stageRoot]) {
      const parentState = await isRealDirectory(parent);
      if (parentState === "symlink") {
        options.onStageEvent?.({ kind: "mismatch", detail: "symlink_detected" });
        throw new SrtWinStageError("symlink_detected");
      }
    }

    const initial = await verifyStagedDirectory(targetDir, expected);
    if (initial.ok) return targetExe;

    if (initial.exists) {
      options.onStageEvent?.({ kind: "mismatch", detail: initial.detail });
      await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
      const stillThere = await lstat(targetDir).then(
        () => true,
        () => false,
      );
      if (stillThere) {
        // Another standard user may own the planted folder and deny us delete access.
        // Refuse rather than running or trusting anything inside an untrusted directory.
        options.onStageEvent?.({ kind: "failed", detail: initial.detail });
        throw new SrtWinStageError(initial.detail);
      }
    }

    try {
      await mkdir(stageRoot, { recursive: true });
      for (const parent of [piBotRoot, stageRoot]) {
        if ((await isRealDirectory(parent)) !== "ok") {
          throw new SrtWinStageError("symlink_detected");
        }
      }
      await mkdir(targetDir);
      await hardenStagedDirectoryAcl(targetDir, env);
      for (const spec of expected.values()) {
        const dest = win32.join(targetDir, spec.name);
        const temp = `${dest}.tmp-${process.pid}-${Date.now()}`;
        try {
          await copyFile(spec.sourcePath, temp);
          await rename(temp, dest);
        } catch (error) {
          await rm(temp, { force: true }).catch(() => undefined);
          throw error;
        }
      }
      // Clear cached hashes for targetDir so the post-stage check hashes the freshly written files.
      for (const spec of expected.values()) {
        stagedDigestCache.delete(win32.join(targetDir, spec.name).toLowerCase());
      }
      const verified = await verifyStagedDirectory(targetDir, expected);
      if (!verified.ok) {
        await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
        throw new SrtWinStageError(verified.detail);
      }
      await access(targetExe, constants.F_OK);
      await pruneOldStageFolders(stageRoot, versionTag);
      options.onStageEvent?.({ kind: "staged" });
      return targetExe;
    } catch (error) {
      await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
      const detail = error instanceof SrtWinStageError ? error.detail : "stage_error";
      options.onStageEvent?.({ kind: "failed", detail });
      if (error instanceof SrtWinStageError) throw error;
      throw new SrtWinStageError("stage_error");
    }
  });
}
