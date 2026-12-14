import { posix, win32 } from "node:path";
import { windowsPathName, windowsWithin } from "../core/windows-paths.ts";
import { WslError } from "./host.ts";

/** Maps drive syntax only; callers must still verify the mount and both filesystem identities. */
export function wslPath(path: string): string {
  const native = path.replaceAll("/", "\\");
  if (
    !/^[a-z]:\\/i.test(native) ||
    /[\p{Cc}\p{Cf}]/u.test(native) ||
    /[:*?"<>|]/.test(native.slice(2)) ||
    native
      .slice(3)
      .split("\\")
      .some((part) => /[. ]$/.test(part))
  )
    throw new WslError("wsl_path_unsupported");
  const normalized = win32.normalize(native);
  return posix.join("/mnt", normalized[0]?.toLowerCase() ?? "", ...normalized.slice(3).split("\\"));
}

/**
 * Reverse-maps a WSL DrvFs path (`/mnt/<drive>/...`) to a canonical Windows path with an uppercase
 * drive letter (`D:\...`). Returns undefined for Linux-only paths (`/home/...`, `/tmp/...`) or
 * malformed / traversal spellings so callers fail closed instead of guessing.
 */
export function windowsPathFromWsl(guestPath: string): string | undefined {
  if (
    !guestPath ||
    guestPath.length > 4096 ||
    guestPath.includes("\\") ||
    /[\p{Cc}\p{Cf}\0]/u.test(guestPath)
  )
    return undefined;
  const rawParts = guestPath.split("/");
  if (rawParts.includes("..")) return undefined;
  const normalized = posix.normalize(guestPath);
  const match = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(normalized);
  if (!match?.[1]) return undefined;
  const drive = match[1].toUpperCase();
  const rest = match[2] ?? "";
  if (!rest) return `${drive}:\\`;
  const segments = rest.split("/").filter(Boolean);
  if (
    segments.some(
      (part) => part === "." || part === ".." || /[:*?"<>|]/.test(part) || /[. ]$/.test(part),
    )
  )
    return undefined;
  return win32.normalize(`${drive}:\\${segments.join("\\")}`);
}

const OWNED_HOME_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function wslAppDataPathAllowed(
  dataDir: string,
  path: string,
  ownedHome?: string | readonly string[],
) {
  const name = windowsPathName(path, []);
  const data = windowsPathName(dataDir, []);
  if (windowsWithin(name, data)) return false;
  if (!windowsWithin(data, name)) return true;
  const homes =
    typeof ownedHome === "string" ? [ownedHome] : Array.isArray(ownedHome) ? ownedHome : [];
  if (!homes.length) return false;
  const bots = windowsPathName(win32.join(dataDir, "bots"), []);
  const groups = windowsPathName(win32.join(dataDir, "groups"), []);
  return homes.some((candidate) => {
    const owner = windowsPathName(candidate, []);
    const parent = win32.dirname(owner.key);
    const grand = win32.dirname(parent);
    return (
      win32.basename(owner.key) === "home" &&
      (grand === bots.key || grand === groups.key) &&
      OWNED_HOME_ID.test(win32.basename(parent)) &&
      windowsWithin(owner, name)
    );
  });
}
