import { fstatSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sameFile } from "./file-identity.ts";

/** The entrypoint holds the existing volume flock on FD 9 across exec. A CLI flag alone cannot
 * establish which PID namespace wrote a previous ownership claim. */
export async function requireContainerVolume(root: string) {
  if (process.platform !== "linux" || root !== "/data")
    throw new Error("container_data_dir_invalid");
  const directory = await lstat(root);
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || directory.mode & 0o077)
    throw new Error("container_data_dir_invalid");
  try {
    const path = await lstat(join(root, ".container-owner.lock"), { bigint: true });
    const descriptor = fstatSync(9, { bigint: true });
    const locks = await readFile("/proc/self/fdinfo/9", "utf8");
    // fdinfo reports locks associated with this open file description, even if another PID
    // acquired the lock before exec. Opening somebody else's locked file does not prove ownership.
    if (
      path.isFile() &&
      sameFile(path, descriptor) &&
      /^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\b/m.test(locks)
    )
      return;
  } catch {
    // Missing or unreadable proof must never authorize container claim recovery.
  }
  throw new Error("container_volume_lock_required");
}
