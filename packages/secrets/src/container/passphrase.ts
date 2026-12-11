// Linux container-only credentials; the mount is already a hard-protected execution path.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

const directory = "/run/secrets/pibot";
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const contains = (root: string, path: string) => {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`);
};

/** Called under the role's data-directory owner lock. Never replace a missing key for existing
 * encrypted data, or overwrite a file left by a failed creation. */
export async function containerPassphrase(
  dataDir: string,
  role: "brain" | "runner",
  existingFiles: readonly string[],
): Promise<{ value: string; created: boolean }> {
  if (process.platform !== "linux") throw new Error("container_platform_unsupported");
  const root = await realpath(directory);
  const data = await realpath(dataDir);
  const [secretStat, dataStat] = await Promise.all([
    lstat(root, { bigint: true }),
    lstat(data, { bigint: true }),
  ]);
  if (
    root !== directory ||
    !secretStat.isDirectory() ||
    secretStat.uid !== BigInt(process.getuid?.() ?? -1) ||
    (secretStat.mode & 0o077n) !== 0n ||
    contains(data, root) ||
    contains(root, data) ||
    (secretStat.dev === dataStat.dev && secretStat.ino === dataStat.ino)
  )
    throw new Error("container_secret_directory_invalid");

  const path = join(root, `${role}-passphrase`);
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error) => {
    if (missing(error)) return undefined;
    throw error;
  });
  if (file) {
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o777) !== 0o600 ||
        stat.nlink !== 1 ||
        stat.size !== 65
      )
        throw new Error("container_secret_file_invalid");
      const buffer = Buffer.alloc(65);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const text = buffer.toString("utf8");
      if (bytesRead !== 65 || !/^[0-9a-f]{64}\n$/.test(text))
        throw new Error("container_secret_file_invalid");
      return { value: text.slice(0, -1), created: false };
    } finally {
      await file.close();
    }
  }

  for (const name of existingFiles) {
    const existing = await lstat(join(data, name)).catch((error) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (existing) throw new Error("passphrase_required");
  }
  const value = randomBytes(32).toString("hex");
  // Exclusive creation prevents two containers sharing a secret volume from replacing a key.
  // A partial write is intentionally retained and rejected, not silently regenerated.
  const created = await open(path, "wx", 0o600);
  try {
    await created.chmod(0o600);
    await created.writeFile(`${value}\n`);
    await created.sync();
  } finally {
    await created.close();
  }
  const parent = await open(root, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
  return { value, created: true };
}
