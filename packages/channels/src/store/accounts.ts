import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChannelPlatform } from "@pibot/channels-contract";
import { type Row, text } from "./rows.ts";

export interface ChannelAccountRecord {
  id: string;
  platform: ChannelPlatform;
  label: string | null;
  enabled: boolean;
  cursor: string | null;
  createdAt: string;
}
const record = (row: Row): ChannelAccountRecord => ({
  id: String(row.id),
  platform: String(row.platform) as ChannelPlatform,
  label: text(row.label),
  enabled: Number(row.enabled) === 1,
  cursor: text(row.cursor),
  createdAt: String(row.created_at),
});

export class ChannelAccountsRepo {
  constructor(private readonly db: DatabaseSync) {}
  list(): ChannelAccountRecord[] {
    return this.db
      .prepare("SELECT * FROM channel_accounts ORDER BY created_at, id")
      .all()
      .map((row) => record(row as Row));
  }
  get(id: string): ChannelAccountRecord | undefined {
    const row = this.db.prepare("SELECT * FROM channel_accounts WHERE id = ?").get(id);
    return row ? record(row as Row) : undefined;
  }
  byPlatform(platform: ChannelPlatform): ChannelAccountRecord | undefined {
    const row = this.db.prepare("SELECT * FROM channel_accounts WHERE platform = ?").get(platform);
    return row ? record(row as Row) : undefined;
  }
  /** Reconnecting a platform keeps its people and chat mappings (one Pi per platform). */
  upsert(platform: ChannelPlatform, label: string | null): ChannelAccountRecord {
    const existing = this.byPlatform(platform);
    if (existing) {
      this.db
        .prepare("UPDATE channel_accounts SET label = ?, enabled = 1 WHERE id = ?")
        .run(label, existing.id);
      return { ...existing, label, enabled: true };
    }
    const created: ChannelAccountRecord = {
      id: randomUUID(),
      platform,
      label,
      enabled: true,
      cursor: null,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        "INSERT INTO channel_accounts(id,platform,label,enabled,cursor,created_at) VALUES(?,?,?,1,NULL,?)",
      )
      .run(created.id, platform, label, created.createdAt);
    return created;
  }
  setEnabled(id: string, enabled: boolean) {
    this.db
      .prepare("UPDATE channel_accounts SET enabled = ? WHERE id = ?")
      .run(enabled ? 1 : 0, id);
  }
  setLabel(id: string, label: string | null) {
    this.db.prepare("UPDATE channel_accounts SET label = ? WHERE id = ?").run(label, id);
  }
  setCursor(id: string, cursor: string | null) {
    this.db.prepare("UPDATE channel_accounts SET cursor = ? WHERE id = ?").run(cursor, id);
  }
  /** Cascades to people, pairings and chat mappings; Pi Bot conversations are not touched. */
  remove(id: string) {
    this.db.prepare("DELETE FROM channel_accounts WHERE id = ?").run(id);
  }
}
