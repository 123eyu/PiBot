// Tells a Keynote presentation from a key: both are named `something.key`.
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";

const PEEK_BYTES = 64 * 1024;
const PARTS = /Index\/[^/\0]+\.iwa|Index\.zip|index\.apxl/;

/** By its content; false (treated as a key) whenever it cannot be told, never a guess. */
export async function isKeynote(path: string, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  try {
    const info = await lstat(path);
    // Older presentations are folders that look like one file.
    if (info.isDirectory()) return await holdsPresentation(path);
    // No blocks: a cloud file that is not on this computer, which opening would download.
    if (!info.isFile() || info.size === 0 || info.blocks === 0) return false;
    const handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const peek = async (position: number) => {
        const { bytesRead, buffer } = await handle.read(
          Buffer.alloc(PEEK_BYTES),
          0,
          PEEK_BYTES,
          position,
        );
        return buffer.toString("latin1", 0, bytesRead);
      };
      const start = await peek(0);
      if (!start.startsWith("PK\u0003\u0004")) return false;
      // A zip lists its parts at the end; the first ones are named at the start too.
      return PARTS.test(start) || PARTS.test(await peek(Math.max(0, info.size - PEEK_BYTES)));
    } finally {
      await handle.close();
    }
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

async function holdsPresentation(folder: string) {
  for (const part of ["Index.zip", "index.apxl", "index.apxl.gz", join("Index", "Document.iwa")])
    if (
      await lstat(join(folder, part)).then(
        (info) => info.isFile(),
        () => false,
      )
    )
      return true;
  return false;
}
