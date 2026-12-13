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

export function wslAppDataPathAllowed(dataDir: string, path: string, ownedHome?: string) {
  const name = windowsPathName(path, []);
  const data = windowsPathName(dataDir, []);
  if (windowsWithin(name, data)) return false;
  if (!windowsWithin(data, name)) return true;
  if (!ownedHome) return false;
  const owner = windowsPathName(ownedHome, []);
  const bots = windowsPathName(win32.join(dataDir, "bots"), []);
  return (
    win32.basename(owner.key) === "home" &&
    win32.dirname(win32.dirname(owner.key)) === bots.key &&
    /^[a-f0-9-]{36}$/i.test(win32.basename(win32.dirname(owner.key))) &&
    windowsWithin(owner, name)
  );
}
