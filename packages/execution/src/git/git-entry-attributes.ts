import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type ConfigSource, lastValue } from "./git-entry-config.ts";
import { EntryScanIncomplete, readBoundFile } from "./git-entry-files.ts";
import { bind, type Collector, expandHome, type Repository } from "./git-entry-layout.ts";

/**
 * A filter, diff or merge driver in config runs only for paths whose attributes select it
 * (`filter=lfs`). Git LFS puts `filter.lfs.*` in almost every global config, so counting it for
 * every repository made `git status` a danger card and refused `git status && git diff`
 * outright (owner 12-17: count a driver only when the repository's attributes name it).
 */
const DRIVER = /^(filter|diff|merge)\.(.+)\.([a-z]+)$/i;
const VARIABLES: Record<string, readonly string[]> = {
  filter: ["clean", "smudge", "process"],
  diff: ["command", "textconv"],
  merge: ["driver"],
};
/**
 * Commands that filter or diff only paths of the index or of history. Attribute files sit in
 * directories of tracked paths; one in a directory with no tracked file could still select a
 * driver for an old path there, but only one the user configured. Commands that bring in a new
 * tree (checkout, merge, stash) or add untracked files can meet attributes not on disk yet and
 * keep counting every driver.
 */
const TRACKED_ONLY = new Set([
  "status",
  "diff",
  "commit",
  "log",
  "show",
  "blame",
  "grep",
  "shortlog",
  "whatchanged",
  "format-patch",
  "range-diff",
  "cat-file",
  "describe",
]);
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const MAX_INDEX_ENTRIES = 500_000;
const MAX_DIRECTORIES = 20_000;
const MAX_ATTRIBUTE_BYTES = 4 * 1024 * 1024;

/** `filter=lfs` for `filter.lfs.clean`; undefined for keys attributes do not select. */
export function attributeDriver(key: string): string | undefined {
  const match = DRIVER.exec(key);
  if (!match) return;
  const kind = (match[1] as string).toLowerCase();
  if (!VARIABLES[kind]?.includes((match[3] as string).toLowerCase())) return;
  return `${kind}=${(match[2] as string).toLowerCase()}`;
}

/**
 * Every `filter=` / `diff=` / `merge=` value the attribute files Git would read for this command
 * name (macro definitions included), lowercased. Undefined when that cannot be shown within
 * limits; the caller then counts every driver, as before.
 */
export function attributeDrivers(
  repository: Repository,
  sources: readonly ConfigSource[],
  subcommand: string,
  rest: readonly string[],
  collector: Collector,
): Set<string> | undefined {
  if (!TRACKED_ONLY.has(subcommand) || !repository.worktree) return;
  if (rest.some((arg) => arg === "--no-index" || arg === "--untracked")) return;
  // Attributes read from a tree object instead of files.
  if (lastValue(sources, "attr.tree") !== undefined || collector.reader.env.GIT_ATTR_SOURCE) return;
  try {
    const hashSize =
      lastValue(sources, "extensions.objectformat")?.toLowerCase() === "sha256" ? 32 : 20;
    const paths = indexPaths(join(repository.gitDir, "index"), hashSize);
    if (!paths) return;
    const directories = new Set([""]);
    const tracked = new Set<string>();
    for (const path of paths) {
      if (path === ".gitattributes" || path.endsWith("/.gitattributes"))
        tracked.add(path.slice(0, -".gitattributes".length).replace(/\/$/, ""));
      for (let cut = path.lastIndexOf("/"); cut > 0; ) {
        const directory = path.slice(0, cut);
        if (directories.has(directory)) break;
        directories.add(directory);
        cut = directory.lastIndexOf("/");
      }
      if (directories.size > MAX_DIRECTORIES) return;
    }
    const files: { path: string; tracked: boolean }[] = [...directories].map((directory) => ({
      path: join(repository.worktree as string, directory, ".gitattributes"),
      tracked: tracked.has(directory),
    }));
    const global = globalAttributes(sources, collector);
    if (!global) return;
    files.push(
      { path: join(repository.commonDir, "info", "attributes"), tracked: false },
      { path: global, tracked: false },
    );
    const drivers = new Set<string>();
    let total = 0;
    for (const file of files) {
      const { bound, bytes } = readBoundFile(file.path);
      // A tracked file missing on disk is read from the index, which this does not open.
      if (bound.kind === "absent" && !file.tracked) continue;
      if (bound.kind !== "file" || !bytes) return;
      bind(collector, bound);
      total += bytes.length;
      if (total > MAX_ATTRIBUTE_BYTES) return;
      for (const token of bytes.toString("utf8").split(/\s+/)) {
        const match = /^(filter|diff|merge)=(.+)$/i.exec(token);
        if (match)
          drivers.add(
            `${(match[1] as string).toLowerCase()}=${(match[2] as string).toLowerCase()}`,
          );
      }
    }
    return drivers;
  } catch (error) {
    if (error instanceof EntryScanIncomplete) return;
    throw error;
  }
}

/** core.attributesFile, else `$XDG_CONFIG_HOME/git/attributes` or `~/.config/git/attributes`. */
function globalAttributes(sources: readonly ConfigSource[], collector: Collector) {
  const configured = lastValue(sources, "core.attributesfile");
  if (configured) {
    const path = expandHome(configured, collector.botHome);
    return isAbsolute(path) ? path : undefined;
  }
  const xdg = collector.reader.env.XDG_CONFIG_HOME;
  return xdg && isAbsolute(xdg)
    ? join(xdg, "git", "attributes")
    : join(collector.botHome, ".config", "git", "attributes");
}

/**
 * Paths listed in a Git index (versions 2–4). Undefined for anything it cannot list completely:
 * a split or sparse index, submodule entries (their attributes live in another repository), or
 * a file over the limits.
 */
function indexPaths(path: string, hashSize: number): string[] | undefined {
  let bytes: Buffer;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > MAX_INDEX_BYTES) return;
    bytes = readFileSync(path);
  } catch {
    // No readable index: nothing shows which directories hold attribute files.
    return;
  }
  if (bytes.length < 12 + hashSize || bytes.toString("latin1", 0, 4) !== "DIRC") return;
  const version = bytes.readUInt32BE(4);
  const count = bytes.readUInt32BE(8);
  if (version < 2 || version > 4 || count > MAX_INDEX_ENTRIES) return;
  const end = bytes.length - hashSize;
  const paths: string[] = [];
  let previous: Buffer = Buffer.alloc(0);
  let at = 12;
  for (let index = 0; index < count; index++) {
    const start = at;
    if (at + 42 + hashSize > end) return;
    const type = bytes.readUInt32BE(at + 24) & 0o170000;
    if (type === 0o040000 || type === 0o160000) return;
    const flags = bytes.readUInt16BE(at + 40 + hashSize);
    at += 42 + hashSize;
    if (flags & 0x4000) {
      if (version < 3) return;
      at += 2;
    }
    let name: Buffer;
    if (version === 4) {
      // Prefix compression: drop `strip` bytes from the previous path, then append the suffix.
      let byte = bytes[at++] ?? 0;
      let strip = byte & 127;
      while (byte & 128) {
        byte = bytes[at++] ?? 0;
        strip = ((strip + 1) << 7) + (byte & 127);
      }
      const stop = bytes.indexOf(0, at);
      if (stop < 0 || stop >= end || strip > previous.length) return;
      name = Buffer.concat([
        previous.subarray(0, previous.length - strip),
        bytes.subarray(at, stop),
      ]);
      at = stop + 1;
    } else {
      const stop = bytes.indexOf(0, at);
      if (stop < 0 || stop >= end) return;
      name = bytes.subarray(at, stop);
      at = start + ((stop - start + 8) & ~7);
    }
    previous = name;
    paths.push(name.toString("utf8"));
  }
  while (at + 8 <= end) {
    const signature = bytes.toString("latin1", at, at + 4);
    if (signature === "link" || signature === "sdir") return;
    at += 8 + bytes.readUInt32BE(at + 4);
  }
  return paths;
}
