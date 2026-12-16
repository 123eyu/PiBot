import { lstat, opendir, readdir } from "node:fs/promises";
import { win32 } from "node:path";
import { fileIdentityKey } from "../core/file-identity.ts";
import { type AliasFileSystem, ExecError } from "../core/types.ts";
import { windowsPathName } from "../core/windows-paths.ts";

/** Repositories whose metadata gets its own mounts; the ones after that stay read-only whole. */
const MAX_WRITABLE_REPOSITORIES = 64;
const MAX_METADATA_ENTRIES = 20_000;
const MAX_LINK_MOUNTS = 256;
const BATCH = 32;

export type GitMounts = {
  /** `.git` folders a command may commit in, mounted onto themselves so they cannot be renamed. */
  writable: string[];
  /** What Git runs or obeys by itself, plus metadata that could not be opened safely. */
  readonly: string[];
  /** Missing hook folders: an empty read-only one stands in, so no hook can be added. */
  empty: string[];
};

const missing = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "");

async function kind(path: string) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) return "other";
    return info.isDirectory() ? "directory" : info.isFile() && info.nlink === 1 ? "file" : "other";
  } catch (error) {
    if (missing(error)) return "missing";
    throw error;
  }
}

/** A hard link in here is another name for a file elsewhere, so writing would reach outside. */
async function ownsItsFiles(directory: string, signal: AbortSignal) {
  const queue = [directory];
  let entries = 0;
  for (const current of queue) {
    // Git may be packing or committing meanwhile: what disappeared needs no protection.
    const dir = await opendir(current).catch((error: unknown) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (!dir) continue;
    let files: string[] = [];
    const single = async () => {
      const found = await Promise.all(
        files.map((path) =>
          lstat(path).then(
            (info) => info.nlink === 1,
            (error: unknown) => {
              if (missing(error)) return true;
              throw error;
            },
          ),
        ),
      );
      files = [];
      return found.every(Boolean);
    };
    for await (const entry of dir) {
      signal.throwIfAborted();
      if (++entries > MAX_METADATA_ENTRIES) return false;
      const path = win32.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) queue.push(path);
      else files.push(path);
      if (files.length >= BATCH && !(await single())) return false;
    }
    if (!(await single())) return false;
  }
  return true;
}

/**
 * The same boundary as on Linux and macOS: a command may commit, but not change hooks or settings
 * that Git later runs outside the isolation. Anything unusual keeps the whole folder read-only.
 */
export async function wslGitMounts(
  directories: readonly string[],
  signal: AbortSignal,
): Promise<GitMounts> {
  const mounts: GitMounts = { writable: [], readonly: [], empty: [] };
  for (const directory of directories) {
    signal.throwIfAborted();
    const names = ["hooks", "config", "config.worktree", "modules"] as const;
    const [hooks, config, worktree, modules] = await Promise.all(
      names.map((name) => kind(win32.join(directory, name))),
    );
    if (
      mounts.writable.length >= MAX_WRITABLE_REPOSITORIES ||
      (await kind(directory)) !== "directory" ||
      config !== "file" ||
      (hooks !== "directory" && hooks !== "missing") ||
      (worktree !== "file" && worktree !== "missing") ||
      (modules !== "directory" && modules !== "missing") ||
      !(await ownsItsFiles(directory, signal))
    ) {
      mounts.readonly.push(directory);
      continue;
    }
    mounts.writable.push(directory);
    mounts.readonly.push(win32.join(directory, "config"));
    (hooks === "directory" ? mounts.readonly : mounts.empty).push(win32.join(directory, "hooks"));
    if (worktree === "file") mounts.readonly.push(win32.join(directory, "config.worktree"));
    if (modules === "directory") mounts.readonly.push(win32.join(directory, "modules"));
  }
  return mounts;
}

export function gitMountArgs(mounts: GitMounts, guestPath: (path: string) => string) {
  return [
    ...mounts.writable.flatMap((path) => ["--bind", guestPath(path), guestPath(path)]),
    ...mounts.readonly.flatMap((path) => ["--ro-bind", guestPath(path), guestPath(path)]),
    ...mounts.empty.flatMap((path) => [
      "--tmpfs",
      guestPath(path),
      "--remount-ro",
      guestPath(path),
    ]),
  ];
}

/**
 * Hard-linked files can be read but not written, as on Linux. Package managers link thousands of
 * them: beyond the mount limit the deepest ones are covered by their folder, never by a work folder.
 */
export function hardLinkMounts(aliases: readonly string[], roots: readonly string[]): string[] {
  const top = new Set(roots.map((root) => windowsPathName(root, []).key));
  const depth = (path: string) => path.split("\\").length;
  const fixed = (path: string) => top.has(windowsPathName(win32.dirname(path), []).key);
  const levels = new Map<number, Set<string>>();
  const add = (path: string) => {
    const level = depth(path);
    const paths = levels.get(level) ?? new Set<string>();
    paths.add(path);
    levels.set(level, paths);
  };
  for (const path of aliases) if (!top.has(windowsPathName(path, []).key)) add(path);
  // Entries that cannot be widened: a file an approval opened is a root itself, and the folder of
  // one directly inside a work folder is that work folder.
  const kept = aliases.filter((path) => top.has(windowsPathName(path, []).key));
  const count = () => [...levels.values()].reduce((sum, paths) => sum + paths.size, kept.length);
  const deepest = Math.max(0, ...levels.keys());
  for (let level = deepest; level > 0 && count() > MAX_LINK_MOUNTS; level--) {
    const paths = levels.get(level);
    if (!paths) continue;
    levels.delete(level);
    for (const path of paths) {
      if (fixed(path)) kept.push(path);
      else add(win32.dirname(path));
    }
  }
  const result = new Set([...kept, ...[...levels.values()].flatMap((paths) => [...paths])]);
  if (result.size > MAX_LINK_MOUNTS) throw new ExecError("isolation_scan_limit");
  // A folder that was covered for only a few files gets those files back one by one, so one stray
  // link next to a large dependency folder does not close the source folder around it.
  const groups = new Map<string, string[]>();
  for (const path of aliases) {
    let folder = path;
    while (!result.has(folder) && win32.dirname(folder) !== folder) folder = win32.dirname(folder);
    if (folder === path || !result.has(folder)) continue;
    const files = groups.get(folder);
    if (files) files.push(path);
    else groups.set(folder, [path]);
  }
  for (const [folder, files] of [...groups].sort((a, b) => a[1].length - b[1].length)) {
    if (result.size - 1 + files.length > MAX_LINK_MOUNTS) break;
    result.delete(folder);
    for (const file of files) result.add(file);
  }
  return [...result];
}

/** Other names of protected files: these stay hidden, because reading them is what is protected. */
export async function privateLinkNames(
  aliases: readonly string[],
  privatePaths: readonly string[],
  signal: AbortSignal,
  files: Pick<AliasFileSystem, "lstat"> = { lstat },
): Promise<string[]> {
  if (!aliases.length) return [];
  const identities = new Set<string>();
  const note = async (path: string) => {
    const info = await files.lstat(path, { bigint: true }).catch((error: unknown) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (info?.isFile() && info.nlink > 1n) identities.add(fileIdentityKey(info));
    return info;
  };
  for (const path of privatePaths) {
    signal.throwIfAborted();
    const info = await note(path);
    if (!info?.isDirectory()) continue;
    // Credential folders keep their keys at the first level (.ssh, .aws, .gnupg).
    const names = await readdir(path).catch((error: NodeJS.ErrnoException) => {
      // The account running the command has no access either, under any name it could give it.
      if (error.code === "EACCES" || error.code === "EPERM" || missing(error)) return [];
      throw error;
    });
    for (let start = 0; start < names.length; start += BATCH)
      await Promise.all(
        names.slice(start, start + BATCH).map((name) => note(win32.join(path, name))),
      );
  }
  if (!identities.size) return [];
  const found: string[] = [];
  for (let start = 0; start < aliases.length; start += BATCH) {
    signal.throwIfAborted();
    const batch = aliases.slice(start, start + BATCH);
    const stats = await Promise.all(batch.map((path) => files.lstat(path, { bigint: true })));
    for (const [index, info] of stats.entries())
      if (identities.has(fileIdentityKey(info))) found.push(batch[index] as string);
  }
  return found;
}
