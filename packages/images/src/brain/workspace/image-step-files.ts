import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { readManagedImage } from "@pibot/brain/kit";
import type { ImageGenerationResults } from "@pibot/images-contract/full";

/**
 * An image member's plan step: picture i is written to deliverable i (paths from the group's
 * hand-off, always inside the plan's output folder), so the step's `exists` checks and the next
 * step find it by the name in the plan. A rerun replaces the earlier picture. Returns how many
 * files were written; failures are logged and left for the step's own checks to report.
 */
export async function writeImageStepFiles(
  deps: Parameters<typeof readManagedImage>[0] & {
    logger: { warn(message: string): void; info(message: string): void };
  },
  runId: string,
  files: readonly string[],
  results: ImageGenerationResults | undefined,
  signal: AbortSignal,
) {
  let written = 0;
  for (const [index, item] of (results?.items ?? []).entries()) {
    const file = files[index];
    if (!file || item.status !== "success") continue;
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      const { bytes } = await readManagedImage(deps, item.attachmentId, signal);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
      await rename(temp, file);
      written++;
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {
        // Best effort: a leftover temporary file never counts as the deliverable.
      });
      deps.logger.warn(
        JSON.stringify({
          module: "images",
          event: "image_step_file_failed",
          runId,
          index,
          code: (error as { code?: unknown }).code ?? "error",
        }),
      );
    }
  }
  deps.logger.info(
    JSON.stringify({
      module: "images",
      event: "image_step_files",
      runId,
      written,
      expected: files.length,
    }),
  );
  return written;
}
