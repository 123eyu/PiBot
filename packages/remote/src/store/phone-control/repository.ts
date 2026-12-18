import type { DatabaseSync } from "node:sqlite";
import {
  type ControlledPhone,
  ControlledPhoneIdSchema,
  PhoneControlDriverIdSchema,
  PhonePlatformSchema,
} from "@pibot/remote-contract";
import { z } from "zod";

/** One key of the generic settings table: older versions ignore it, so no migration is needed. */
const KEY = "remote.phoneControl";
/** Phones remembered for the settings page; the least recently used ones are forgotten first. */
const MAX_PHONES = 100;

const StoredPhoneSchema = z.object({
  allowed: z.boolean(),
  name: z.string().min(1).max(200),
  driver: PhoneControlDriverIdSchema,
  platform: PhonePlatformSchema.optional(),
  lastUsedAt: z.iso.datetime().optional(),
});
const StoredSchema = z.object({
  pinky: z.object({ allowed: z.boolean() }).default({ allowed: false }),
  phones: z.record(ControlledPhoneIdSchema, StoredPhoneSchema).default({}),
});
export type PhoneControlSettings = z.infer<typeof StoredSchema>;

/**
 * "Let Bots operate this phone", per phone (off until the person turns it on), plus one switch
 * for phones reached through Pinky, which are only known once a Bot has connected to one.
 */
export class PhoneControlSettingsRepo {
  constructor(private readonly db: DatabaseSync) {}
  get(): PhoneControlSettings {
    const row = this.db.prepare("SELECT value FROM settings WHERE key=?").get(KEY);
    if (!row) return StoredSchema.parse({});
    // A value written by a newer version that this one cannot read falls back to "all off".
    const parsed = StoredSchema.safeParse(JSON.parse(String(row.value)));
    return parsed.success ? parsed.data : StoredSchema.parse({});
  }
  private save(value: PhoneControlSettings) {
    const entries = Object.entries(value.phones)
      .sort(([, a], [, b]) => (b.lastUsedAt ?? "").localeCompare(a.lastUsedAt ?? ""))
      .slice(0, MAX_PHONES);
    this.db
      .prepare(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(KEY, JSON.stringify({ ...value, phones: Object.fromEntries(entries) }));
  }
  /** Whether Bots may operate this phone now. */
  allowed(phone: Pick<ControlledPhone, "id" | "driver">): boolean {
    const settings = this.get();
    const own = settings.phones[phone.id]?.allowed;
    return phone.driver === "pinky" ? settings.pinky.allowed && own !== false : own === true;
  }
  setPhone(phone: Pick<ControlledPhone, "id" | "name" | "driver" | "platform">, allowed: boolean) {
    const settings = this.get();
    const old = settings.phones[phone.id];
    settings.phones[phone.id] = {
      ...old,
      name: phone.name,
      driver: phone.driver,
      ...(phone.platform ? { platform: phone.platform } : {}),
      allowed,
    };
    this.save(settings);
  }
  setPinky(allowed: boolean) {
    const settings = this.get();
    settings.pinky = { allowed };
    this.save(settings);
  }
  /** A Bot used this phone: remember its name for the settings page; never changes the switch. */
  used(phone: Pick<ControlledPhone, "id" | "name" | "driver" | "platform">, at: Date) {
    const settings = this.get();
    const old = settings.phones[phone.id];
    settings.phones[phone.id] = {
      allowed: old?.allowed ?? phone.driver === "pinky",
      name: phone.name,
      driver: phone.driver,
      ...((phone.platform ?? old?.platform) ? { platform: phone.platform ?? old?.platform } : {}),
      lastUsedAt: at.toISOString(),
    };
    this.save(settings);
  }
}
