import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrationSteps } from "./migration-steps.ts";
import { readTransaction, transaction } from "./transactions.ts";

export { readTransaction, transaction };

/** Pre-create privately so SQLite also inherits 0600 for WAL/SHM, even under a permissive umask. */
function privateDatabaseFile(path: string, create: boolean) {
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDWR | constants.O_NOFOLLOW | (create ? constants.O_CREAT : 0),
      0o600,
    );
  } catch (error) {
    if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) throw new Error("database_file_identity_invalid");
    fchmodSync(fd, 0o600);
  } finally {
    closeSync(fd);
  }
}

export function openDatabase(path: string): DatabaseSync {
  const privateFiles = process.platform !== "win32" && path !== ":memory:" && path !== "";
  if (privateFiles) {
    privateDatabaseFile(path, true);
    privateDatabaseFile(`${path}-wal`, false);
    privateDatabaseFile(`${path}-shm`, false);
  }
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    // SQLite creates new sidecars from the main file's mode. Once SQLite has opened a sidecar,
    // closing an independent descriptor on the same inode can release this process's POSIX locks.
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Runs every migration file in `dir`; the entry's `runMigrations` supplies the bundled directory. */
type Migration = { file: string; version: number };

/**
 * Additive migrations (nullable columns, indexes, triggers) that a build without them can keep
 * using are marked `-- pibot:compatible` in their leading comments and recorded here instead of
 * in `schema_migrations`. Every released build refuses a database whose `schema_migrations`
 * holds a version it does not know (`database_newer_than_app`); keeping these versions out of
 * that ledger lets someone go back to the previous release without losing access to their data
 * (from 0.1.3 on; earlier releases had no such ledger). Compatible also means the previous release
 * can still parse every value written afterwards: a widened enum, for example, is not compatible
 * while that release reads the column with a strict schema.
 */
const COMPATIBLE_LEDGER = "schema_migrations_compatible";

function isCompatible(sql: string): boolean {
  for (const line of sql.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!line.startsWith("--")) return false;
    if (/^-- pibot:compatible\s*$/.test(line)) return true;
  }
  return false;
}

function isApplied(db: DatabaseSync, version: number): boolean {
  return (
    !!db.prepare("SELECT version FROM schema_migrations WHERE version = ?").get(version) ||
    !!db.prepare(`SELECT version FROM ${COMPATIBLE_LEDGER} WHERE version = ?`).get(version)
  );
}

/** Versions to consider, validated; creates the ledger table. Shared by both apply paths. */
function planMigrations(db: DatabaseSync, dir: string): Migration[] {
  const migrations = readdirSync(dir)
    .filter((file) => /^\d+_.+\.sql$/.test(file))
    .map((file) => ({ file, version: Number(file.split("_")[0]) }))
    .sort((a, b) => a.version - b.version);
  const versions = new Set<number>();
  for (const { version } of migrations) {
    if (!Number.isSafeInteger(version) || version < 1 || versions.has(version)) {
      throw new Error("Invalid or duplicate migration version");
    }
    versions.add(version);
  }
  if (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
      .get()
  ) {
    const stored = Number(
      db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()?.version ?? 0,
    );
    if (stored > (migrations.at(-1)?.version ?? 0)) throw new Error("database_newer_than_app");
  }
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  // Compatible versions this build does not know are left alone: they were made to be ignored.
  db.exec(
    `CREATE TABLE IF NOT EXISTS ${COMPATIBLE_LEDGER} (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`,
  );
  return migrations;
}

/**
 * `<version>_<name>.deferred.sql`: known to this build, but startup leaves it alone. Its feature
 * runs it with `applyDeferredMigration` when someone first uses it, so only those people lose the
 * way back to a release that does not know it.
 */
const isDeferred = ({ file }: Migration) => file.endsWith(".deferred.sql");

function applyMigration(db: DatabaseSync, dir: string, { file, version }: Migration): void {
  const sql = readFileSync(join(dir, file), "utf8");
  const rebuild = /^\uFEFF?-- pibot:rebuild-referenced-tables\r?\n/.test(sql);
  const stepName = /^\uFEFF?-- pibot:step ([a-z0-9-]+)\r?\n/.exec(sql)?.[1];
  const step = stepName === undefined ? undefined : migrationSteps[stepName];
  if (stepName !== undefined && !step) throw new Error("Unknown migration step");
  const compatible = isCompatible(sql);
  // A table rebuild changes what older builds read and write; it can never be compatible.
  if (compatible && rebuild) throw new Error("A table rebuild cannot be a compatible migration");
  // SQLite's DROP of a referenced table leaves deferred violations even when IDs are restored.
  // Disable only this connection, outside BEGIN; the write lock and explicit FK check protect the rebuild.
  if (rebuild && db.isTransaction)
    throw new Error("Referenced-table migration requires its own transaction");
  const foreignKeys = Number(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys ?? 0);
  if (rebuild) db.exec("PRAGMA foreign_keys = OFF");
  try {
    transaction(db, () => {
      // Check under the write lock so simultaneous startup cannot apply a version twice.
      if (isApplied(db, version)) {
        // An experimental products build occupied compatible slot 326 before approval_outward.
        // Replay only this idempotent migration for that layout, preserving the original ledger.
        if (
          file === "0326_approval_outward.sql" &&
          compatible &&
          db
            .prepare(`SELECT 1 FROM ${COMPATIBLE_LEDGER} WHERE version=326
            AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='products')
            AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE name='approval_outward')`)
            .get()
        ) {
          db.exec(sql);
        }
        return;
      }
      db.exec(sql);
      // Seed only with the initial schema, atomically: upgrades must retain the old missing-key default.
      if (file === "0001_init.sql")
        db.prepare("INSERT INTO settings(key,value) VALUES (?,?)").run("openAtLogin", "false");
      step?.(db);
      if (rebuild && db.prepare("PRAGMA foreign_key_check").get())
        throw new Error("Migration would leave invalid foreign keys");
      db.prepare(
        `INSERT INTO ${compatible ? COMPATIBLE_LEDGER : "schema_migrations"} (version, applied_at) VALUES (?, ?)`,
      ).run(version, new Date().toISOString());
    });
  } finally {
    if (rebuild) db.exec(foreignKeys ? "PRAGMA foreign_keys = ON" : "PRAGMA foreign_keys = OFF");
  }
}

export function applyMigrations(db: DatabaseSync, dir: string): void {
  for (const migration of planMigrations(db, dir))
    if (!isDeferred(migration)) applyMigration(db, dir, migration);
}

/** Waiting for another connection's write lock blocks the whole process; the person can retry. */
const DEFERRED_BUSY_MS = 1000;

/**
 * Runs one deferred migration, which rebuilds the table its first line names, unless it already
 * ran. All or nothing: any error, a lock held by another connection included, leaves the database
 * as it was. Only the rebuilt table and the tables that reference it are checked, so an old bad row
 * elsewhere does not matter here.
 */
export function applyDeferredMigration(db: DatabaseSync, dir: string, name: string): void {
  const migration = planMigrations(db, dir).find(
    (m) => isDeferred(m) && m.file.replace(/^\d+_|\.deferred\.sql$/g, "") === name,
  );
  if (!migration) throw new Error("Unknown deferred migration");
  if (isApplied(db, migration.version)) return;
  const sql = readFileSync(join(dir, migration.file), "utf8");
  const table = /^\uFEFF?-- pibot:deferred ([a-z0-9_]+)\r?\n/.exec(sql)?.[1];
  if (!table) throw new Error("A deferred migration must name the table it rebuilds");
  // The foreign_keys switch has no effect inside a transaction.
  if (db.isTransaction) throw new Error("A deferred migration requires its own transaction");
  const foreignKeys = Number(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys ?? 0);
  const busyTimeout = Number(db.prepare("PRAGMA busy_timeout").get()?.timeout ?? 0);
  db.exec(`PRAGMA foreign_keys = OFF; PRAGMA busy_timeout = ${DEFERRED_BUSY_MS};`);
  try {
    transaction(db, () => {
      // Again under the write lock: another connection may have run it meanwhile.
      if (isApplied(db, migration.version)) return;
      const referencing = db
        .prepare(
          `SELECT DISTINCT m.name FROM sqlite_schema m JOIN pragma_foreign_key_list(m.name) f
           WHERE m.type = 'table' AND f."table" = ? ORDER BY m.name`,
        )
        .all(table)
        .map((row) => String(row.name));
      const counts = () =>
        [table, ...referencing]
          .map((t) => Number(db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get()?.n))
          .join();
      const before = counts();
      db.exec(sql);
      if (counts() !== before) throw new Error("Migration would lose rows");
      for (const t of referencing)
        if (db.prepare(`PRAGMA foreign_key_check("${t}")`).get())
          throw new Error("Migration would leave invalid foreign keys");
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(
        migration.version,
        new Date().toISOString(),
      );
    });
  } finally {
    db.exec(
      `PRAGMA foreign_keys = ${foreignKeys ? "ON" : "OFF"}; PRAGMA busy_timeout = ${busyTimeout};`,
    );
  }
}

/**
 * The same, yielding to the event loop between migrations once ~250 ms of work has passed. A
 * fresh install applies 160+ migrations (11.6 s on kali, more on a slow disk); done in one
 * synchronous call, the background process could neither report startup progress nor use the
 * CPU the host's watchdog counts, so first launches were killed mid-migration three times
 * (Linux acceptance 2026-11-15). Each migration is still one transaction.
 */
export async function applyMigrationsYielding(
  db: DatabaseSync,
  dir: string,
  between: () => Promise<void>,
): Promise<void> {
  let since = performance.now();
  for (const migration of planMigrations(db, dir)) {
    if (isDeferred(migration)) continue;
    applyMigration(db, dir, migration);
    if (performance.now() - since >= 250) {
      await between();
      since = performance.now();
    }
  }
}
