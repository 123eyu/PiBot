import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Daily active installs, without telemetry (owner 2026-12-02): the first automatic update check
 * of each UTC day says "first today" with one fixed header, and the update server adds it to a
 * per-day × version × platform count. Nothing new is sent and nothing identifies the install; the
 * only state is the last day that was counted, kept here so a restart does not count twice.
 */
export interface DailyCheck {
  due(day: string): Promise<boolean>;
  done(day: string): Promise<void>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function dailyCheck(dataDir: string): DailyCheck {
  const path = join(dataDir, "update-daily.json");
  let last: string | undefined;
  let loaded = false;
  return {
    async due(day) {
      if (!loaded) {
        loaded = true;
        try {
          const value = JSON.parse(await readFile(path, "utf8")) as { day?: unknown };
          if (typeof value.day === "string" && DAY.test(value.day)) last = value.day;
        } catch {
          // Missing or unreadable: at worst this install is counted once more today.
        }
      }
      return last !== day;
    },
    async done(day) {
      last = day;
      const temporary = `${path}.tmp`;
      await writeFile(temporary, JSON.stringify({ day }));
      await rename(temporary, path);
    },
  };
}
