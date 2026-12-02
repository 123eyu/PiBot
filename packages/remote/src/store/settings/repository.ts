import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import {
  defaultRemoteDirect,
  type RemoteSettings,
  RemoteSettingsSchema,
} from "@pibot/remote-contract";

/**
 * The STUN choice 「自动」: compare the services in AUTO_STUN_URLS and use the faster one. The
 * address itself stays the default, and the flag is its own key rather than part of the settings
 * JSON, which older versions parse strictly: a downgrade keeps working with Cloudflare alone.
 */
const STUN_AUTO_KEY = "remote.stunAuto";
export class RemoteSettingsRepo {
  constructor(private readonly db: DatabaseSync) {
    const created = this.db
      .prepare("INSERT OR IGNORE INTO remote_settings(singleton,desktop_id,settings) VALUES(1,?,?)")
      .run(
        randomUUID(),
        JSON.stringify({
          enabled: false,
          relay: "official",
          relayUrl: null,
          desktopName: "Pi Bot",
          keepAwake: false,
          direct: defaultRemoteDirect(),
          lanDiscovery: true,
          version: 0,
        }),
      );
    // New installs start on 「自动」; their phone-link disclosure names both services. Installs
    // from before keep the Cloudflare-only setting they agreed to until the person picks again.
    if (created.changes === 1 && this.stunAuto() === undefined) this.setStunAuto(true);
  }
  get(): RemoteSettings {
    const row = this.db.prepare("SELECT settings FROM remote_settings WHERE singleton = 1").get();
    return RemoteSettingsSchema.parse(JSON.parse(String(row?.settings)));
  }
  /** undefined: an install from before the choice existed (treated as off). */
  stunAuto(): boolean | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE key=?").get(STUN_AUTO_KEY);
    return row ? row.value === "true" : undefined;
  }
  setStunAuto(allowed: boolean) {
    this.db
      .prepare(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(STUN_AUTO_KEY, String(allowed));
  }
  desktopId(): string {
    return String(
      this.db.prepare("SELECT desktop_id FROM remote_settings WHERE singleton = 1").get()
        ?.desktop_id,
    );
  }
  set(expectedVersion: number, patch: Partial<Omit<RemoteSettings, "version">>) {
    const current = this.get();
    if (current.version !== expectedVersion)
      throw new RpcError(RpcErrorCodes.invalidParams, "remote_settings_stale");
    const value = RemoteSettingsSchema.parse({
      ...current,
      ...patch,
      version: current.version + 1,
    });
    this.db
      .prepare("UPDATE remote_settings SET settings = ? WHERE singleton = 1")
      .run(JSON.stringify(value));
    return value;
  }
}
