import { posix, win32 } from "node:path";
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
