import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AccessibilityNotes } from "@pibot/computer";

/**
 * The note of which apps have their accessibility tree switched on for Pi Bot (process ids and
 * flags only), so the next start can switch it off after a crash. No file means none are.
 */
export function createAccessibilityNotes(
  dataDir: string,
): AccessibilityNotes & { left(): boolean } {
  const file = join(dataDir, "computer-accessibility.json");
  return {
    left: () => existsSync(file),
    load: () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []),
    save(held) {
      if (!held.length) {
        rmSync(file, { force: true });
        return;
      }
      const next = `${file}.tmp`;
      writeFileSync(next, JSON.stringify(held), { mode: 0o600 });
      renameSync(next, file);
    },
  };
}
