import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "@pibot/observability";
import { type LiveIslandPosition, LiveIslandPositionSchema } from "@pibot/protocol";
import { z } from "zod";

const IslandStateFileSchema = z.strictObject({
  position: LiveIslandPositionSchema.nullable(),
});

const FILE_NAME = "live-island-state.json";

export function writeIslandPosition(
  dataDir: string,
  position: LiveIslandPosition | null,
  logger: Logger,
): void {
  const file = join(dataDir, FILE_NAME);
  const temporary = `${file}.tmp`;
  try {
    const payload = IslandStateFileSchema.parse({ position });
    writeFileSync(temporary, JSON.stringify(payload), { mode: 0o600 });
    renameSync(temporary, file);
  } catch {
    logger.warn(JSON.stringify({ module: "live-island", event: "state_write_failed" }));
  }
}

export function islandState(dataDir: string, logger: Logger) {
  const file = join(dataDir, FILE_NAME);
  let position: LiveIslandPosition | null = null;
  try {
    const parsed = IslandStateFileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    position = parsed.position;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      logger.warn(JSON.stringify({ module: "live-island", event: "state_read_failed" }));
    }
  }
  return {
    get position() {
      return position;
    },
    save(next: LiveIslandPosition | null) {
      position = next;
      writeIslandPosition(dataDir, next, logger);
    },
  };
}
