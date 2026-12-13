import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "@pibot/observability";
import { type LiveIslandPosition, LiveIslandPositionSchema } from "@pibot/protocol";
import { z } from "zod";

const IslandStateFileSchema = z.strictObject({
  position: LiveIslandPositionSchema.nullable(),
  computerTipShown: z.boolean().optional(),
});
type IslandStateFile = z.infer<typeof IslandStateFileSchema>;

const FILE_NAME = "live-island-state.json";

function writeIslandFile(dataDir: string, payload: IslandStateFile, logger: Logger): void {
  const file = join(dataDir, FILE_NAME);
  const temporary = `${file}.tmp`;
  try {
    const validated = IslandStateFileSchema.parse(payload);
    writeFileSync(temporary, JSON.stringify(validated), { mode: 0o600 });
    renameSync(temporary, file);
  } catch {
    logger.warn(JSON.stringify({ module: "live-island", event: "state_write_failed" }));
  }
}

export function writeIslandPosition(
  dataDir: string,
  position: LiveIslandPosition | null,
  logger: Logger,
): void {
  const existing = islandState(dataDir, logger);
  writeIslandFile(
    dataDir,
    {
      position,
      ...(existing.computerTipShown ? { computerTipShown: true } : {}),
    },
    logger,
  );
}

export function islandState(dataDir: string, logger: Logger) {
  const file = join(dataDir, FILE_NAME);
  let position: LiveIslandPosition | null = null;
  let computerTipShown = false;
  try {
    const parsed = IslandStateFileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    position = parsed.position;
    computerTipShown = parsed.computerTipShown === true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      logger.warn(JSON.stringify({ module: "live-island", event: "state_read_failed" }));
    }
  }
  const persist = () =>
    writeIslandFile(
      dataDir,
      { position, ...(computerTipShown ? { computerTipShown: true } : {}) },
      logger,
    );
  return {
    get position() {
      return position;
    },
    get computerTipShown() {
      return computerTipShown;
    },
    save(next: LiveIslandPosition | null) {
      position = next;
      persist();
    },
    markComputerTipShown() {
      if (computerTipShown) return;
      computerTipShown = true;
      persist();
    },
  };
}
