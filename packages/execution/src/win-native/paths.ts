import { constants, existsSync } from "node:fs";
import { access, copyFile, mkdir, readdir, realpath, rename, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, sep, win32 } from "node:path";
import {
  resolveSrtWin,
  type SrtWinSpawn,
  VENDORED_SRT_WIN_EXE,
} from "@anthropic-ai/sandbox-runtime";
import { bundledGit } from "../git/bundled-git.ts";

const ARCH_DIRS: Record<string, "x64" | "arm64"> = {
  x64: "x64",
  arm64: "arm64",
};

function unpackedAsar(path: string) {
  return path.replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`);
}

async function existingFile(path: string): Promise<string | undefined> {
  const real = await realpath(path).catch(() => undefined);
  if (!real) return undefined;
  return access(real, constants.F_OK).then(
    () => real,
    () => undefined,
  );
}

function workspaceRuntimeRoot(): string | undefined {
  try {
    return unpackedAsar(
      dirname(dirname(createRequire(import.meta.url).resolve("@anthropic-ai/sandbox-runtime"))),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw error;
    return undefined;
  }
}

/**
 * Copies `srt-win.exe` (and any sibling VC++ runtime DLLs) out of `%USERPROFILE%` into
 * `%ProgramData%\Pi Bot\srt-win\<arch>-<size>-<mtime>\` so `CreateProcessWithLogonW(srt-sandbox)`
 * can execute it on per-user NSIS installs. `srt-win install` stamps ambient write-deny for
 * `srt-sandbox` on `%ProgramData%`, while `BUILTIN\Users` inherits read+execute.
 */
async function stageSrtWinIfInUserProfile(
  sourceExe: string,
  arch: "x64" | "arm64",
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  if (process.platform !== "win32") return sourceExe;
  const profileRoot = (env ? envValue(env, "USERPROFILE") : undefined) ?? homedir();
  if (!profileRoot || !isWindowsSameOrAncestor(profileRoot, sourceExe)) return sourceExe;
  const programData =
    (env ? envValue(env, "ProgramData") : undefined) ??
    (windowsDriveLetter(sourceExe) ? `${windowsDriveLetter(sourceExe)}:\\ProgramData` : undefined);
  if (!programData) return sourceExe;
  try {
    const info = await stat(sourceExe);
    const versionTag = `${arch}-${info.size}-${Math.trunc(info.mtimeMs)}`;
    const targetDir = win32.join(programData, "Pi Bot", "srt-win", versionTag);
    const targetExe = win32.join(targetDir, "srt-win.exe");
    const alreadyStaged = await access(targetExe, constants.F_OK).then(
      () => true,
      () => false,
    );
    if (!alreadyStaged) {
      await mkdir(targetDir, { recursive: true });
      const tempExe = `${targetExe}.tmp-${process.pid}-${Date.now()}`;
      await copyFile(sourceExe, tempExe);
      await rename(tempExe, targetExe).catch(async () => {
        // Another concurrent probe may have raced and staged the exact same immutable versionTag.
        await access(targetExe, constants.F_OK);
      });
    }
    // Mirror any sibling Visual C++ runtime DLLs placed beside the bundled binary.
    const sourceDir = dirname(sourceExe);
    const siblings = await readdir(sourceDir).catch(() => []);
    for (const file of siblings) {
      if (!/^(?:vcruntime|msvcp|concrt)[^\\/]*\.dll$/iu.test(file)) continue;
      const dest = win32.join(targetDir, file);
      const exists = await access(dest, constants.F_OK).then(
        () => true,
        () => false,
      );
      if (!exists) {
        await copyFile(win32.join(sourceDir, file), dest).catch(() => undefined);
      }
    }
    return targetExe;
  } catch {
    // If %ProgramData% is locked down, fall back to the original resolved path.
    return sourceExe;
  }
}

/**
 * Resolves the packaged or workspace `srt-win.exe` binary. Always uses the explicit path required
 * by `@anthropic-ai/sandbox-runtime`'s `resolveSrtWin` (which never falls back implicitly).
 */
export async function resolveSrtWinPath(options: {
  resourcesDir?: string;
  arch?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<string | undefined> {
  const arch = ARCH_DIRS[options.arch ?? process.arch];
  if (!arch) return undefined;
  const runtime = join("node_modules", "@anthropic-ai", "sandbox-runtime");
  const relative = join("vendor", "srt-win", arch, "srt-win.exe");
  const candidates: string[] = [];
  if (options.resourcesDir) {
    candidates.push(
      join(options.resourcesDir, "app.asar.unpacked", runtime, relative),
      join(options.resourcesDir, runtime, relative),
    );
  }
  const workspace = workspaceRuntimeRoot();
  if (workspace) candidates.push(join(workspace, relative));
  if (typeof VENDORED_SRT_WIN_EXE === "string" && VENDORED_SRT_WIN_EXE) {
    candidates.push(unpackedAsar(VENDORED_SRT_WIN_EXE));
  }
  for (const candidate of candidates) {
    const found = await existingFile(candidate);
    if (found) return stageSrtWinIfInUserProfile(found, arch, options.env);
  }
  return undefined;
}

export async function resolveSrtWinSpawn(options: {
  resourcesDir?: string;
  arch?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<{ path: string; spawn: SrtWinSpawn } | undefined> {
  const path = await resolveSrtWinPath(options);
  if (!path) return undefined;
  return { path, spawn: resolveSrtWin({ path }) };
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && value) return value;
  }
  return undefined;
}

/** Canonical uppercase drive-letter path comparison; rejects drive-relative (`C:foo`) and UNC. */
export function normalizeLocalWindowsPath(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/^"(.*)"$/, "$1");
  if (!/^[A-Za-z]:[\\/]/u.test(trimmed)) return undefined;
  const normalized = win32.normalize(trimmed);
  return `${normalized.charAt(0).toUpperCase()}${normalized.slice(1)}`;
}

export function windowsDriveLetter(path: string): string | undefined {
  const normalized = normalizeLocalWindowsPath(path);
  return normalized ? normalized.charAt(0) : undefined;
}

export function isWindowsSameOrAncestor(ancestor: string, target: string): boolean {
  const a = normalizeLocalWindowsPath(ancestor)?.toLowerCase().replace(/\\+$/, "");
  const t = normalizeLocalWindowsPath(target)?.toLowerCase().replace(/\\+$/, "");
  if (!a || !t) return false;
  // Drive root `c:` matches `c:\...`
  if (a.length === 2 && a[1] === ":") return t === a || t.startsWith(`${a}\\`);
  return t === a || t.startsWith(`${a}\\`);
}

function isProfileOrTempRoot(path: string, env: NodeJS.ProcessEnv): boolean {
  const profile = envValue(env, "USERPROFILE");
  const localAppData = envValue(env, "LOCALAPPDATA");
  const appData = envValue(env, "APPDATA");
  const temp = envValue(env, "TEMP") ?? envValue(env, "TMP");
  const norm = normalizeLocalWindowsPath(path)?.toLowerCase().replace(/\\+$/, "");
  if (!norm) return true;
  // Drive roots (e.g. `C:\`) must never be granted read broadly.
  if (norm.length === 2 && norm[1] === ":") return true;
  const forbidden = [
    profile,
    appData,
    localAppData,
    localAppData ? win32.join(localAppData, "Temp") : undefined,
    temp,
  ]
    .map((entry) =>
      entry ? normalizeLocalWindowsPath(entry)?.toLowerCase().replace(/\\+$/, "") : undefined,
    )
    .filter((entry): entry is string => Boolean(entry));
  return forbidden.includes(norm);
}

/**
 * Toolchain and PATH directories that sandboxed commands need read+execute access to when the
 * user profile read grant is skipped (`skipProfileGrant: true`). Never grants the user profile
 * root, AppData roots, Temp root, drive roots, or anything covering credential directories.
 */
export function windowsNativeAllowReadPaths(options: {
  env: NodeJS.ProcessEnv;
  resourcesDir?: string;
  readRoots?: readonly string[];
  denyRead?: readonly string[];
}): string[] {
  const { env, resourcesDir, readRoots = [], denyRead = [] } = options;
  const denyNormalized = denyRead
    .map(normalizeLocalWindowsPath)
    .filter((p): p is string => Boolean(p));
  const candidates: string[] = [];

  for (const key of ["ProgramFiles", "ProgramFiles(x86)", "SystemRoot"]) {
    const value = envValue(env, key);
    if (value) candidates.push(value);
  }
  const pathEnv = envValue(env, "PATH") ?? "";
  for (const entry of pathEnv.split(";")) {
    const normalized = normalizeLocalWindowsPath(entry);
    if (normalized) candidates.push(normalized);
  }
  if (resourcesDir) {
    const bundled = bundledGit("win32", env, resourcesDir);
    if (bundled) candidates.push(win32.dirname(win32.dirname(bundled.program)));
    candidates.push(win32.join(resourcesDir, "bin"));
  }
  for (const root of readRoots) {
    const normalized = normalizeLocalWindowsPath(root);
    if (normalized) candidates.push(normalized);
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of candidates) {
    const normalized = normalizeLocalWindowsPath(raw);
    if (!normalized) continue;
    if (isProfileOrTempRoot(normalized, env)) continue;
    // Never grant a directory that equals, sits inside, or sits above a read-denied credential store.
    if (
      denyNormalized.some(
        (denied) =>
          isWindowsSameOrAncestor(denied, normalized) ||
          isWindowsSameOrAncestor(normalized, denied),
      )
    )
      continue;
    if (!existsSync(normalized)) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

/**
 * Defense-in-depth write denies for directories that `BUILTIN\Users` can normally write on Windows
 * (data drive roots and non-ProgramFiles PATH directories). `srt-win` already strips group write
 * access via `--write-restricted-token`, and its ACL ranker downgrades any `allowWrite` beneath a
 * `denyWrite` path to read-only — so we never emit a `denyWrite` that is an ancestor of an active
 * `allowWrite` root.
 */
export function windowsNativeDenyWritePaths(options: {
  env: NodeJS.ProcessEnv;
  allowWrite: readonly string[];
  probeExistingDrive?: (driveRoot: string) => boolean;
}): string[] {
  const { env, allowWrite, probeExistingDrive = existsSync } = options;
  const writeRoots = allowWrite
    .map(normalizeLocalWindowsPath)
    .filter((p): p is string => Boolean(p));
  const writeDrives = new Set(
    writeRoots.map(windowsDriveLetter).filter((d): d is string => Boolean(d)),
  );
  const candidates: string[] = [];

  // System drive from env (never hardcode C:) plus any other existing local drive roots not
  // hosting an allowWrite root.
  const systemDrive = envValue(env, "SystemDrive") ?? envValue(env, "SystemRoot");
  const systemLetter = systemDrive ? windowsDriveLetter(`${systemDrive}\\`) : undefined;
  for (let code = 65; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    if (writeDrives.has(letter)) continue;
    // Skip probing floppy letters A/B unless they match SystemDrive.
    if ((letter === "A" || letter === "B") && letter !== systemLetter) continue;
    const root = `${letter}:\\`;
    if (probeExistingDrive(root)) candidates.push(root);
  }

  // PATH directories that are not ancestors of any allowWrite root (covers custom user-writable
  // PATH directories outside Program Files).
  const pathEnv = envValue(env, "PATH") ?? "";
  for (const entry of pathEnv.split(";")) {
    const normalized = normalizeLocalWindowsPath(entry);
    if (!normalized) continue;
    if (writeRoots.some((root) => isWindowsSameOrAncestor(normalized, root))) continue;
    if (writeRoots.some((root) => isWindowsSameOrAncestor(root, normalized))) continue;
    if (existsSync(normalized)) candidates.push(normalized);
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const candidate of candidates) {
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

/** Filters Windows deny lists to existing paths (or paths with existing parents) to avoid ACL stamp errors. */
export function filterExistingWindowsDenyPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    const normalized = normalizeLocalWindowsPath(raw);
    if (!normalized) continue;
    if (!existsSync(normalized)) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}
