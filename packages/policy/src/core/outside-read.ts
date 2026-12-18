// Reading outside the work folders is not what does harm; sending it somewhere is. A named
// outside path is opened read-only with the network cut, and later network use is asked about only
// when the same conversation also read content written by strangers.
import { containsPath, pathApi } from "../paths/paths.ts";
import { isVerifiedSandbox } from "./sandbox-level1.ts";
import type { EvaluationInput, Platform, ResolvedPath } from "./types.ts";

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
 * The named outside paths this call may open. A protected place, or a folder wide enough to hold
 * one, is never opened: the command still runs and simply cannot see it.
 */
export function openableReads(
  reads: readonly ResolvedPath[],
  input: EvaluationInput,
  protectedRoots: readonly string[],
  platform: Platform,
) {
  const personal = input.outsideReads?.personalRoots ?? [];
  const opened: string[] = [];
  for (const { path, exists } of reads) {
    if (!exists || opened.includes(path)) continue;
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

/** A file tool's outside read needs no card, unless it is a key or sweeps up every folder. */
export function readsQuietly(
  input: EvaluationInput,
  category: "read_file" | "list_dir",
  path: string,
  platform: Platform,
) {
  if (!input.outsideReads?.readTool || looksLikeKeyFile(path, platform)) return false;
  return (
    category === "list_dir" ||
    ![...input.outsideReads.personalRoots, ...(input.sensitiveReadRoots ?? [])].some(
      (root) => root !== path && containsPath(path, root, platform),
    )
  );
}
