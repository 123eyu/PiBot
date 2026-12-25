// Reading outside the work folders is not what does harm; sending it somewhere is. A named
// outside path is opened read-only with the network cut, and later network use is asked about only
// when the same conversation also read content written by strangers.
import { containsPath, pathApi } from "../paths/paths.ts";
import { isVerifiedSandbox } from "./sandbox-level1.ts";
import type { EvaluationInput, Platform, PolicyResult, ResolvedPath } from "./types.ts";

/** Places every program reads to run at all; the sandbox already shows them. */
const SYSTEM_READS: Record<Platform, readonly string[]> = {
  darwin: [
    "/System",
    "/Library",
    "/Applications",
    "/usr",
    "/bin",
    "/sbin",
    "/etc",
    "/opt",
    "/dev",
    "/private/etc",
    "/private/var/db",
    "/nix",
  ],
  linux: [
    "/usr",
    "/bin",
    "/sbin",
    "/etc",
    "/lib",
    "/lib32",
    "/lib64",
    "/opt",
    "/dev",
    "/proc",
    "/sys",
    "/snap",
    "/nix",
  ],
  win32: [],
};
const SHARED_TEMP: Record<Platform, readonly string[]> = {
  darwin: ["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp"],
  linux: ["/tmp", "/var/tmp"],
  win32: [],
};

/** Files that usually hold keys wherever they are kept: these keep their question. */
const KEY_FILE =
  /^(?:\.env(?:\..+)?|\.netrc|\.npmrc|\.pypirc|\.pgpass|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\..+)?|secrets?(?:\.(?:json|ya?ml|toml|txt))?|.+\.(?:pem|key|p12|pfx|kdbx|keystore|jks|ovpn))$/i;

export function looksLikeKeyFile(path: string, platform: Platform) {
  const name = pathApi(platform).basename(path);
  return KEY_FILE.test(name) && !/\.(?:example|sample|template|pub)$/i.test(name);
}

/** A key by its name, except a Keynote presentation, which only shares the ending `.key`. */
export function isKeyFile(result: PolicyResult, path: string, platform: Platform) {
  return looksLikeKeyFile(path, platform) && !result.keynoteFiles?.includes(path);
}

export const containedIn = (roots: readonly string[], path: string, platform: Platform) =>
  roots.some((root) => containsPath(root, path, platform));

/** A shared temp file; Linux and WSL give every command a private folder in its place. */
export function sharedTempPath(path: string, platform: Platform) {
  return containedIn(SHARED_TEMP[platform], path, platform);
}

/** Whether the app offers the read-outside rules for this command (this computer, in a sandbox). */
export function outsideReadApplies(input: EvaluationInput) {
  return (
    !!input.outsideReads &&
    input.request.category === "run_command" &&
    input.request.outsideSandbox !== true &&
    !input.request.stdin &&
    isVerifiedSandbox(input.isolation)
  );
}

/**
 * Whether a missing file is asked about like one that is there: in a personal folder, and nobody
 * named it. Otherwise "no such file" would answer without the person whether they keep it. Not
 * what the call asks to write: that has its own question.
 */
function asksAboutMissing(input: EvaluationInput, path: string, platform: Platform) {
  return (
    asksAboutHomeFolders(input) &&
    containedIn(input.outsideReads?.personalRoots ?? [], path, platform) &&
    !input.userReferencedPaths?.some((ref) => containsPath(ref, path, platform))
  );
}

/**
 * The named outside paths this call may open. A protected place, or a folder wide enough to hold
 * one, is never opened: the command still runs and simply cannot see it. `written`: what the call
 * writes, which need not be there yet.
 */
export function openableReads(
  reads: readonly ResolvedPath[],
  input: EvaluationInput,
  protectedRoots: readonly string[],
  platform: Platform,
  written: readonly string[] = [],
) {
  const personal = input.outsideReads?.personalRoots ?? [];
  const opened: string[] = [];
  for (const { path, exists } of reads) {
    if (opened.includes(path)) continue;
    if (!exists && (written.includes(path) || !asksAboutMissing(input, path, platform))) continue;
    if (containedIn(SYSTEM_READS[platform], path, platform) || sharedTempPath(path, platform))
      continue;
    if (
      protectedRoots.some(
        (root) => containsPath(root, path, platform) || containsPath(path, root, platform),
      ) ||
      personal.some((root) => root !== path && containsPath(path, root, platform))
    )
      continue;
    opened.push(path);
  }
  return opened;
}

/**
 * The home folder, a folder above it (/Users, C:\Users) or a filesystem root (/, C:\). Listing
 * or searching one of these puts the names of everything the person keeps there in front of the
 * model, so it is asked about each time (`BROAD_LISTING_CONFIRM`); a folder inside home is not.
 * Case is folded on macOS too: its disks usually ignore case, and an extra question is harmless.
 */
export function isBroadFolder(path: string, home: string | undefined, platform: Platform) {
  const api = pathApi(platform);
  if (api.dirname(path) === path) return true;
  if (!home) return false;
  const fold = (value: string) => (platform === "linux" ? value : value.toLowerCase());
  return containsPath(fold(path), fold(home), platform);
}

/**
 * Whether a folder in home that nobody named (Desktop, Documents, a project) is asked about. Not
 * in a routine the person set up beforehand: it never counts as naming a path, and at night the
 * question would only stop work that ran before. One started by text from outside does ask, as
 * that text could be what sends it there. Home itself and a disk root: `asksAboutBroadFolders`.
 */
export const asksAboutHomeFolders = (input: EvaluationInput) =>
  !input.routineRun || !input.routineOwnWords;

/** The same for home itself and a disk root, also once text from outside has reached the run. */
export const asksAboutBroadFolders = (input: EvaluationInput) =>
  asksAboutHomeFolders(input) || !input.routineUntouched;

/**
 * One file opened in a personal folder: a folder the person remembered answers for an ordinary
 * file, never for one that looks like a key (also when a Windows command reads it). The person's
 * own routines keep the answers they had before.
 */
export function personalFileRead(
  input: EvaluationInput,
  result: PolicyResult,
  path: string,
  platform: Platform,
) {
  if (
    !input.outsideReads ||
    !asksAboutHomeFolders(input) ||
    input.request.category !== "read_file" ||
    input.request.enumerates === true ||
    !containedIn(input.outsideReads.personalRoots, path, platform)
  )
    return undefined;
  if (isKeyFile(result, path, platform)) return "key";
  return input.outsideReads.readTool ? "file" : undefined;
}

/** A file tool's outside read needs no card, unless it is a key or sweeps up every folder. */
export function readsQuietly(
  input: EvaluationInput,
  result: PolicyResult,
  category: "read_file" | "list_dir",
  path: string,
  platform: Platform,
) {
  if (!input.outsideReads?.readTool || isKeyFile(result, path, platform)) return false;
  const roots = [...input.outsideReads.personalRoots, ...(input.sensitiveReadRoots ?? [])];
  const enumerates =
    category === "list_dir" ||
    (input.request.category === "read_file" && input.request.enumerates === true);
  // A listing or search names what is inside: one of a personal folder (Desktop, Documents, a
  // cloud drive, also where it lives outside home) or anything in it is asked about.
  if (
    enumerates &&
    asksAboutHomeFolders(input) &&
    roots.some((root) => containsPath(root, path, platform))
  )
    return false;
  return (
    category === "list_dir" ||
    !roots.some((root) => root !== path && containsPath(path, root, platform))
  );
}
