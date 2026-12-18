import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const MARKER = "discard-undo-window.json";
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MARKER_BYTES = 192;
const KIND = "completed-user-discard";
const expiryMarker = z.strictObject({
  version: z.literal(1),
  kind: z.literal(KIND),
  id: z.string().regex(ID),
  expiresAt: z.number().int().positive(),
});

interface DiscardExpiry {
  directory: string;
  expiresAt: number;
}

export async function recordDiscardExpiry(directory: string, id: string, expiresAt: number) {
  const file = await open(join(directory, MARKER), "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify({ version: 1, kind: KIND, id, expiresAt }));
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function sealDiscardForRecovery(directory: string) {
  const path = join(directory, MARKER);
  const marker = await lstat(path);
  if (!marker.isFile() || marker.nlink !== 1) throw new Error("Invalid discard expiry marker");
  const file = await open(path, "r+");
  try {
    if (!sameMarker(marker, await file.stat())) throw new Error("Discard expiry marker changed");
    // Invalidate the marker in-place and flush it before restore can move the live inode.
    // Directory unlink durability varies by platform; an interrupted seal fails closed.
    await file.truncate(0);
    await file.sync();
  } finally {
    await file.close();
  }
}

function sameMarker(expected: Awaited<ReturnType<typeof lstat>>, actual: typeof expected) {
  return (
    actual.isFile() &&
    actual.nlink === 1 &&
    actual.dev === expected.dev &&
    actual.ino === expected.ino &&
    actual.size === expected.size
  );
}

async function absent<T>(operation: Promise<T>) {
  return operation.catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
}

export async function readDiscardExpiry(directory: string, id: string) {
  const info = await absent(lstat(directory));
  if (!info?.isDirectory() || (await absent(realpath(directory))) !== directory) return;
  const path = join(directory, MARKER);
  const marker = await absent(lstat(path));
  if (!marker?.isFile() || marker.nlink !== 1 || !marker.size || marker.size > MARKER_BYTES) return;
  const file = await absent(open(path, "r"));
  if (!file) return;
  try {
    if (!sameMarker(marker, await file.stat())) return;
    const buffer = Buffer.alloc(MARKER_BYTES);
    const read = await file.read(buffer, 0, buffer.length, 0);
    if (read.bytesRead !== marker.size) return;
    try {
      const value = expiryMarker.safeParse(
        JSON.parse(buffer.subarray(0, read.bytesRead).toString()),
      );
      if (value.success && value.data.id === id) return value.data.expiresAt;
    } catch {
      // An incomplete or invalidated marker is recovery material.
    }
  } finally {
    await file.close();
  }
}

export async function* scanDiscardExpiries(dataDir: string, signal: AbortSignal) {
  const canonical = await absent(realpath(dataDir));
  if (!canonical) return;
  const bots = join(canonical, "bots");
  if (!(await absent(lstat(bots)))?.isDirectory()) return;
  for (const bot of (await absent(readdir(bots, { withFileTypes: true }))) ?? []) {
    signal.throwIfAborted();
    if (!bot.isDirectory() || !ID.test(bot.name)) continue;
    const base = join(bots, bot.name, "file-checkpoints");
    if (!(await absent(lstat(base)))?.isDirectory()) continue;
    for (const entry of (await absent(readdir(base, { withFileTypes: true }))) ?? []) {
      signal.throwIfAborted();
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      const directory = join(base, entry.name);
      const expiresAt = await readDiscardExpiry(directory, entry.name);
      if (expiresAt) yield { directory, expiresAt } satisfies DiscardExpiry;
    }
  }
}
