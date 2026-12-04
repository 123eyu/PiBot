import { CryptoDigestAlgorithm, digest, randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { isAvailableAsync, shareAsync } from "expo-sharing";
import {
  encodeRedactedScreenshot,
  readScreenshotPng,
  ScreenshotError,
  type ScreenshotMask,
} from "./screenshot-png.ts";

export type ReviewedScreenshot = ReturnType<typeof readScreenshotPng> & { digest: string };

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, bytes));
  return Array.from(hash, (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function reviewScreenshot(base64: string): Promise<ReviewedScreenshot> {
  const reviewed = readScreenshotPng(base64);
  return { ...reviewed, digest: await sha256(reviewed.bytes) };
}

export async function shareRedactedScreenshot(
  source: ReviewedScreenshot,
  masks: readonly ScreenshotMask[],
  options?: { signal?: AbortSignal },
): Promise<void> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  if (!(await isAvailableAsync())) throw new ScreenshotError("share_unavailable");
  signal?.throwIfAborted();
  // Snapshot before crossing an async native API. Hash exactly the bytes that will be encoded.
  const bytes = source.bytes.slice();
  if ((await sha256(bytes)) !== source.digest) throw new ScreenshotError("image_changed");
  signal?.throwIfAborted();
  const data = encodeRedactedScreenshot(bytes, masks);
  const folder = new Directory(Paths.cache, `pibot-evidence-${randomUUID()}`);
  try {
    folder.create();
    const copy = new File(folder, "pibot-evidence-redacted.png");
    copy.create();
    await copy.write(data);
    signal?.throwIfAborted();
    // Expo resolves on return from the OS sheet. It exposes no recipient or send confirmation.
    await shareAsync(copy.uri, { mimeType: "image/png", UTI: "public.png" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ScreenshotError("share_failed");
  } finally {
    try {
      if (folder.exists) folder.delete();
    } catch {
      // Preserve the share outcome if cache cleanup fails. Only the redacted copy was written.
      console.warn(JSON.stringify({ module: "evidence-export", code: "cache_cleanup_failed" }));
    }
  }
}
