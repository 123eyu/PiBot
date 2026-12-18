import type { DatabaseSync } from "node:sqlite";
import {
  type BotPermissionOverrides,
  BotPermissionOverridesSchema,
  DEFAULT_PERMISSION_LEVELS,
  type PermissionsPatch,
  PermissionsPatchSchema,
  type PermissionsSettings,
  PermissionsSettingsSchema,
  type SandboxCommandMode,
  SandboxCommandModeSchema,
} from "@pibot/protocol-base";
import { transaction } from "../database/database.ts";
import { defined } from "../database/paging.ts";

export const DEFAULT_PERMISSIONS = Object.freeze({
  levels: DEFAULT_PERMISSION_LEVELS,
  network: Object.freeze({ allowAll: true, domains: Object.freeze([] as string[]) }),
  pathEntries: Object.freeze([] as string[]),
});
export const OUTSIDE_WORKPLACE_LEVELS = Object.freeze({
  read_file: "ask",
  list_dir: "ask",
  write_file: "never",
  run_command: "ask",
} as const);

export class PermissionsRepo {
  constructor(private readonly db: DatabaseSync) {}

  get(): PermissionsSettings {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'permissions'").get();
    // Parsing returns fresh objects, so callers cannot mutate the shared defaults.
    return PermissionsSettingsSchema.parse(
      row ? JSON.parse(String(row.value)) : DEFAULT_PERMISSIONS,
    );
  }

  /**
   * Forget aliases the user's ~/.ssh/config no longer defines. Kept separate from `set`
   * because a patch merges by alias and therefore cannot express a removal.
   */
  pruneSshHosts(keep: ReadonlySet<string>): number {
    const current = this.get();
    if (!current.sshHosts) return 0;
    const next = Object.fromEntries(
      Object.entries(current.sshHosts).filter(([alias]) => keep.has(alias)),
    );
    const removed = Object.keys(current.sshHosts).length - Object.keys(next).length;
    if (!removed) return 0;
    this.db
      .prepare(`INSERT INTO settings(key, value) VALUES ('permissions', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(JSON.stringify(PermissionsSettingsSchema.parse({ ...current, sshHosts: next })));
    return removed;
  }

  set(patch: PermissionsPatch): PermissionsSettings {
    const parsed = PermissionsPatchSchema.parse(patch);
    return transaction(this.db, () => {
      const current = this.get();
      const next = PermissionsSettingsSchema.parse({
        ...current,
        ...defined(parsed),
        levels: { ...current.levels, ...defined(parsed.levels ?? {}) },
        network: { ...current.network, ...defined(parsed.network ?? {}) },
        // The settings panel writes one row at a time. Merging by alias keeps a quick second
        // toggle from replacing an alias written by the first, which was still in flight.
        ...(parsed.sshHosts ? { sshHosts: { ...current.sshHosts, ...parsed.sshHosts } } : {}),
      });
      this.db
        .prepare(`INSERT INTO settings(key, value) VALUES ('permissions', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .run(JSON.stringify(next));
      return next;
    });
  }

  getBotOverrides(botId: string): BotPermissionOverrides | undefined {
    const row = this.db.prepare("SELECT permission_overrides FROM bots WHERE id = ?").get(botId);
    return row
      ? BotPermissionOverridesSchema.parse(JSON.parse(String(row.permission_overrides)))
      : undefined;
  }

  getBotCommandMode(botId: string): SandboxCommandMode | undefined {
    const row = this.db
      .prepare("SELECT sandbox_command_mode AS mode FROM bots WHERE id = ?")
      .get(botId);
    return row?.mode == null ? undefined : SandboxCommandModeSchema.parse(row.mode);
  }

  setBotCommandMode(botId: string, mode: SandboxCommandMode | null) {
    this.db
      .prepare("UPDATE bots SET sandbox_command_mode = ?, updated_at = ? WHERE id = ?")
      .run(mode, new Date().toISOString(), botId);
  }

  getGroupOverrides(groupId: string): BotPermissionOverrides | undefined {
    const row = this.db
      .prepare(`SELECT p.overrides FROM groups g
      LEFT JOIN group_permissions p ON p.group_id=g.id WHERE g.id=?`)
      .get(groupId);
    return row
      ? BotPermissionOverridesSchema.parse(
          row.overrides === null ? {} : JSON.parse(String(row.overrides)),
        )
      : undefined;
  }

  setGroupOverrides(groupId: string, overrides: BotPermissionOverrides): void {
    const value = BotPermissionOverridesSchema.parse(overrides);
    this.db
      .prepare(`INSERT INTO group_permissions(group_id,overrides) VALUES (?,?)
      ON CONFLICT(group_id) DO UPDATE SET overrides=excluded.overrides`)
      .run(groupId, JSON.stringify(value));
  }

  setBotOverrides(
    botId: string,
    overrides: BotPermissionOverrides,
  ): BotPermissionOverrides | undefined {
    const value = BotPermissionOverridesSchema.parse(overrides);
    const result = this.db
      .prepare(`UPDATE bots SET permission_overrides = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(value), new Date().toISOString(), botId);
    return result.changes ? value : undefined;
  }
}
