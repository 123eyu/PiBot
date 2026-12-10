// Persisted tool-listing cache metadata for on-demand stdio connectors.
// The tool definitions themselves live in `connector_tools`; this row binds a
// published `catalog_version` to the exact plugin id, version and config digest
// that produced it so brain startup can stay idle without spawning the server.
import type { DatabaseSync } from "node:sqlite";
import { IdSchema } from "@pibot/plugins-contract/full";
import { z } from "zod";

const CACHE_KEY_PREFIX = "connector-tool-cache:";

const ToolCatalogCacheSchema = z.strictObject({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  catalogVersion: z.number().int().nonnegative().safe(),
  toolCount: z.number().int().nonnegative().safe(),
  cachedAt: z.string().min(1),
});

export type ToolCatalogCacheEntry = z.output<typeof ToolCatalogCacheSchema>;

const settingKey = (connectorId: string) => `${CACHE_KEY_PREFIX}${IdSchema.parse(connectorId)}`;

export function readToolCatalogCache(
  db: DatabaseSync,
  connectorId: string,
): ToolCatalogCacheEntry | undefined {
  const row = db.prepare("SELECT value FROM settings WHERE key=?").get(settingKey(connectorId));
  if (!row) return undefined;
  try {
    const parsed = ToolCatalogCacheSchema.safeParse(JSON.parse(String(row.value)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // A corrupt or unreadable cache entry is treated as a cache miss so the next start refreshes it.
    return undefined;
  }
}

export function writeToolCatalogCache(
  db: DatabaseSync,
  connectorId: string,
  entry: ToolCatalogCacheEntry,
): void {
  const validated = ToolCatalogCacheSchema.parse(entry);
  db.prepare(
    "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  ).run(settingKey(connectorId), JSON.stringify(validated));
}

/** Tool permission edits copy `connector_tools` to `nextVersion` without changing server tools. */
export function advanceToolCatalogCacheVersion(
  db: DatabaseSync,
  connectorId: string,
  fromVersion: number,
  toVersion: number,
): void {
  const existing = readToolCatalogCache(db, connectorId);
  if (!existing || existing.catalogVersion !== fromVersion) return;
  writeToolCatalogCache(db, connectorId, { ...existing, catalogVersion: toVersion });
}

export function deleteToolCatalogCache(db: DatabaseSync, connectorId: string): void {
  db.prepare("DELETE FROM settings WHERE key=?").run(settingKey(connectorId));
}
