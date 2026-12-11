import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import {
  RpcError,
  RpcErrorCodes,
  UPLOAD_CHUNK_CHARS,
  UPLOAD_DATA_FILE_MAX,
  UPLOAD_DATA_TOTAL_MAX,
} from "@pibot/browser-contract/full";

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".zip": "application/zip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export type UploadChunk = { id: string; file: number; index: number; data: string };

/**
 * Sends the contents of already-checked upload paths to the extension in pieces under the 1 MB
 * native message limit. Sizes are checked before anything is read, so an oversized upload costs
 * nothing; the extension forgets unused contents on its own.
 */
export async function stageUpload(
  paths: readonly string[],
  send: (chunk: UploadChunk) => Promise<unknown>,
  signal?: AbortSignal,
) {
  const sizes = await Promise.all(paths.map(async (path) => (await stat(path)).size));
  if (
    sizes.some((size) => size > UPLOAD_DATA_FILE_MAX) ||
    sizes.reduce((sum, size) => sum + size, 0) > UPLOAD_DATA_TOTAL_MAX
  )
    throw new RpcError(RpcErrorCodes.invalidParams, "browser_upload_too_large");
  const id = randomUUID();
  const files: { name: string; type: string; size: number }[] = [];
  for (const [file, path] of paths.entries()) {
    signal?.throwIfAborted();
    const bytes = await readFile(path, { signal });
    const data = bytes.toString("base64");
    // An empty file still sends one empty piece, so the extension knows it exists.
    for (
      let index = 0, at = 0;
      index === 0 || at < data.length;
      index++, at += UPLOAD_CHUNK_CHARS
    ) {
      signal?.throwIfAborted();
      await send({ id, file, index, data: data.slice(at, at + UPLOAD_CHUNK_CHARS) });
    }
    files.push({
      name: basename(path),
      type: TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
      size: bytes.length,
    });
  }
  return { id, files };
}
