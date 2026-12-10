import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_JUDGMENT_SETTINGS,
  type JudgmentSettings,
  JudgmentSettingsSchema,
  UsageSchema,
} from "@pibot/judgment-contract";
import { transaction } from "@pibot/storage";

const SETTINGS_KEY = "judgment.settings";
const usageKey = (day: string) => `judgment.usage.${day}`;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export class JudgmentStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock = Date.now,
  ) {}
  private read(key: string): unknown {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    if (!row) return undefined;
    try {
      return JSON.parse(String(row.value));
    } catch {
      // A corrupt settings record must never enable outbound requests.
      return undefined;
    }
  }
  private write(key: string, value: unknown) {
    this.db
      .prepare(
        "INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, JSON.stringify(value));
  }
  settings() {
    return (
      JudgmentSettingsSchema.safeParse(this.read(SETTINGS_KEY)).data ?? {
        ...DEFAULT_JUDGMENT_SETTINGS,
        scenarios: {},
        thresholds: {},
      }
    );
  }
  set(settings: JudgmentSettings) {
    this.write(SETTINGS_KEY, JudgmentSettingsSchema.parse(settings));
  }
  private usage(day: string) {
    return UsageSchema.safeParse(this.read(usageKey(day))).data ?? { day, calls: 0, characters: 0 };
  }
  count(characters: number) {
    transaction(this.db, () => {
      const now = this.clock();
      const day = dayOf(now);
      const previous = this.usage(day);
      this.write(usageKey(day), {
        day,
        calls: previous.calls + 1,
        characters: previous.characters + characters,
      });
      const oldest = usageKey(dayOf(now - 6 * 86400000));
      this.db
        .prepare("DELETE FROM settings WHERE key LIKE 'judgment.usage.%' AND key < ?")
        .run(oldest);
    });
  }
  recent() {
    const now = this.clock();
    return Array.from({ length: 7 }, (_, i) => this.usage(dayOf(now - i * 86400000)));
  }
}
