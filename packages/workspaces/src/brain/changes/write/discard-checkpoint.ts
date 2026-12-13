import { randomUUID } from "node:crypto";
import { mkdir, open, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  type CheckpointBytes,
  checkpointParents,
  ExecError,
  hashCheckpointFile,
  ManagedExecError,
  type ManagedPathIdentity,
  prepareCheckpointRecovery,
  restoreCheckpointFile,
} from "@pibot/execution";
import { managedScopeKey, writableManagedScope } from "../../managed/managed-resource-ports.ts";
import { type ChangesScope, changesError } from "../changes-scope.ts";
import type { ChangesService } from "../changes-service.ts";
import {
  readDiscardExpiry,
  recordDiscardExpiry,
  scanDiscardExpiries,
  sealDiscardForRecovery,
} from "./discard-expiry.ts";

const WINDOW_MS = 8_000;

function optionalFile<T>(work: Promise<T>) {
  return work.catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

export interface DiscardUndoTicket {
  id: string;
  expiresAt: number;
}
interface Pending {
  botId: string;
  scopeKey: string;
  root: ManagedPathIdentity;
  path: string;
  before: CheckpointBytes | null;
  after: CheckpointBytes | null;
  directory: string;
  journal: string;
  recovery: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/** User discards have no Bot run to attach a checkpoint row to. Keep the short-lived receipt
 * in memory and use the same private blob directory, journal, and compare-and-restore recipe.
 */
export class DiscardCheckpoints {
  private readonly tickets = new Map<string, Pending>();
  private readonly cleaning = new Set<Promise<void>>();

  private readonly startup: Promise<void>;
  private readonly leftovers = new Map<string, number>();
  private leftoverTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly changes: ChangesService) {
    this.startup = this.findLeftovers();
  }

  private async findLeftovers() {
    const { deps } = this.changes.local;
    const signal = this.changes.signal(30_000);
    try {
      for await (const entry of scanDiscardExpiries(deps.dataDir, signal)) {
        signal.throwIfAborted();
        this.leftovers.set(entry.directory, entry.expiresAt);
      }
    } catch {
      if (!signal.aborted) deps.logger.warn("Discard checkpoint startup scan unavailable");
    }
    await this.expireLeftovers();
  }

  private async expireLeftovers() {
    const signal = this.changes.signal();
    let next = Infinity;
    for (const [directory, expiresAt] of this.leftovers) {
      if (signal.aborted) return;
      if (expiresAt > Date.now()) {
        next = Math.min(next, expiresAt);
        continue;
      }
      this.leftovers.delete(directory);
      try {
        // Recheck the marker after a delayed expiry and never process this instance's tickets.
        if (
          (await readDiscardExpiry(directory, basename(directory))) === expiresAt &&
          !signal.aborted
        )
          await this.remove(directory);
      } catch {
        this.changes.local.deps.logger.warn("Discard checkpoint cleanup unavailable");
      }
    }
    if (next < Infinity && !signal.aborted) {
      this.leftoverTimer = setTimeout(
        () => {
          const operation = this.expireLeftovers();
          this.cleaning.add(operation);
          void operation.finally(() => this.cleaning.delete(operation));
        },
        Math.min(86_400_000, Math.max(0, next - Date.now())),
      );
      this.leftoverTimer.unref();
    }
  }

  async around<T>(
    scope: ChangesScope,
    relative: string,
    signal: AbortSignal,
    assertAuthorized: () => void,
    operate: () => Promise<T>,
    succeeded: (result: T) => boolean,
    expected?: string,
  ): Promise<{ result: T; undo?: DiscardUndoTicket }> {
    // Finish enumerating inherited windows before creating a ticket for this instance.
    await this.startup;
    signal.throwIfAborted();
    if (this.tickets.size >= 24) throw changesError("changes_busy");
    const root = writableManagedScope(scope);
    const path = join(root.path, ...relative.split("/"));
    const id = randomUUID();
    const restoreId = randomUUID();
    const itemId = randomUUID();
    const deps = this.changes.local.deps;
    const scopeKey = managedScopeKey(scope);
    const home = join(deps.dataDir, "bots", scope.botId, "home");
    const base = join(deps.dataDir, "bots", scope.botId, "file-checkpoints");
    const directory = join(base, id);
    const journalDir = join(directory, "restores", restoreId);
    const journal = join(journalDir, `${itemId}.jsonl`);
    const recovery = join(journalDir, "files", itemId);
    const maxBytes = /\.(docx|xlsx|pptx)$/i.test(path) ? 100 * 1024 * 1024 : undefined;
    let check = assertAuthorized;
    let before: CheckpointBytes | null = null;
    let keep = false;
    let created = false;
    try {
      try {
        check();
        await checkpointParents(root, path, signal);
        const authorize = this.changes.authorizeDiscardPath;
        if (!authorize) throw changesError("changes_discard_checkpoint_unavailable");
        const authority = await authorize(scope, path, signal);
        check = () => {
          assertAuthorized();
          authority.assertAuthorized();
        };
        check();
        const captured = await optionalFile(
          this.changes.local.target.readCheckpoint(path, signal, maxBytes),
        );
        if (expected && captured?.image.hash !== expected) throw changesError("changes_stale");
        before = captured?.image ?? null;
        await mkdir(base, { recursive: true, mode: 0o700 });
        await mkdir(directory, { mode: 0o700 });
        created = true;
        await this.changes.turn.withSnapshotLease(async () => {
          if (captured) {
            const budget = this.changes.turn.snapshotBudget;
            await budget?.admit(captured.bytes.length, signal);
            const blob = await open(join(directory, captured.image.hash), "wx", 0o600);
            try {
              await blob.writeFile(captured.bytes, { signal });
              await blob.sync();
              budget?.added(captured.bytes.length);
            } finally {
              await blob.close();
            }
          }
        }, signal);
        await mkdir(journalDir, { recursive: true, mode: 0o700 });
        await writeFile(journal, '{"phase":"intent"}\n', { mode: 0o600, flag: "wx", signal });
        await prepareCheckpointRecovery(this.execOptions(), {
          root,
          checkpointId: id,
          restoreId,
          itemIds: [itemId],
          home,
          dataDir: deps.dataDir,
          assertAuthorized: check,
          signal,
        });
        const fresh = await optionalFile(hashCheckpointFile(path, signal, maxBytes));
        if (fresh?.hash !== before?.hash || fresh?.mode !== before?.mode)
          throw changesError("changes_stale");
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.message === "changes_stale") throw error;
        if (
          error instanceof ManagedExecError &&
          (error.managedCode === "checkpoint_cross_device" ||
            error.managedCode === "checkpoint_hardlink_unsupported")
        )
          throw changesError("changes_discard_checkpoint_volume");
        if (
          error instanceof ExecError &&
          (error.code === "file_conflict" || error.code === "outside_workplace")
        )
          throw changesError("changes_discard_checkpoint_file");
        throw changesError("changes_discard_checkpoint_unavailable");
      }
      check();
      // A failed write may have already changed the file. Retain its journal and before-image.
      keep = true;
      const result = await operate();
      if (!succeeded(result)) return { result };
      let after: CheckpointBytes | null;
      try {
        await checkpointParents(root, path, signal);
        after = await optionalFile(hashCheckpointFile(path, signal, maxBytes));
        check();
      } catch {
        // The discard succeeded, but an unverified post-image must never authorize overwriting a file.
        // Keep the captured blob under the normal checkpoint pruning policy.
        deps.logger.warn("Discard checkpoint post-image unavailable");
        return { result };
      }
      const expiresAt = Date.now() + WINDOW_MS;
      try {
        await recordDiscardExpiry(directory, id, expiresAt);
      } catch {
        deps.logger.warn("Discard checkpoint expiry marker unavailable");
        return { result };
      }
      const timer = setTimeout(
        () => {
          this.tickets.delete(id);
          void this.remove(directory);
        },
        Math.max(0, expiresAt - Date.now()),
      );
      timer.unref();
      this.tickets.set(id, {
        botId: scope.botId,
        scopeKey,
        root,
        path,
        before,
        after,
        directory,
        journal,
        recovery,
        expiresAt,
        timer,
      });
      return { result, undo: { id, expiresAt } };
    } finally {
      if (created && !keep) await this.remove(directory);
    }
  }

  async undo(scope: ChangesScope, id: string, signal: AbortSignal) {
    const root = writableManagedScope(scope);
    const ticket = this.tickets.get(id);
    if (
      !ticket ||
      ticket.botId !== scope.botId ||
      ticket.scopeKey !== managedScopeKey(scope) ||
      ticket.root.path !== root.path ||
      ticket.root.device !== root.device ||
      ticket.root.inode !== root.inode ||
      ticket.expiresAt <= Date.now()
    )
      throw changesError("changes_discard_undo_expired");
    const lease = this.changes.userWriteLease;
    if (!lease) throw changesError("changes_busy");
    return lease(
      scope,
      signal,
      async (bound, assertAuthorized) => {
        if (this.tickets.get(id) !== ticket || ticket.expiresAt <= Date.now())
          throw changesError("changes_discard_undo_expired");
        this.tickets.delete(id);
        clearTimeout(ticket.timer);
        try {
          await sealDiscardForRecovery(ticket.directory);
        } catch {
          throw changesError("changes_discard_undo_interrupted");
        }
        const { dataDir } = this.changes.local.deps;
        const audit = this.changes.local.approvals.audit;
        const detail = { toolName: "changes.undoDiscard", actor: "user" as const };
        audit.append({
          botId: scope.botId,
          kind: "exec.started",
          summary: "Restore discarded file / 恢复已撤回的文件",
          detail,
        });
        let clean = false;
        let restored = false;
        try {
          const result = await restoreCheckpointFile(this.execOptions(), {
            root,
            target: ticket.path,
            recovery: ticket.recovery,
            journal: ticket.journal,
            before: ticket.before,
            after: ticket.after,
            blob: ticket.before ? join(ticket.directory, ticket.before.hash) : null,
            home: join(dataDir, "bots", scope.botId, "home"),
            cwd: root.path,
            dataDir,
            signal: bound,
            assertAuthorized,
          });
          clean = result.state !== "interrupted";
          restored = result.state === "restored";
          if (!restored)
            throw changesError(clean ? "changes_stale" : "changes_discard_undo_interrupted");
          return { ok: true as const };
        } finally {
          // An interrupted recipe may hold the original inode in its private journal directory.
          if (clean) await this.remove(ticket.directory);
          this.changes.forget(root.path);
          this.changes.notify(scope);
          audit.append({
            botId: scope.botId,
            kind: "exec.finished",
            summary: "Restore discarded file finished / 恢复已撤回的文件结束",
            detail: { ...detail, exitCode: restored ? 0 : 1 },
          });
        }
      },
      ticket.path,
    );
  }

  async dispose() {
    await this.startup;
    clearTimeout(this.leftoverTimer);
    this.leftovers.clear();
    for (const ticket of this.tickets.values()) {
      clearTimeout(ticket.timer);
      void this.remove(ticket.directory);
    }
    this.tickets.clear();
    await Promise.all(this.cleaning);
  }

  private execOptions() {
    const { deps } = this.changes.local;
    return {
      platform: deps.platform,
      env: deps.env,
      systemHome: deps.userHome,
      tempDir: deps.tempDir,
      resourcesDir: deps.resourcesDir,
      proxy: deps.proxy,
      redactor: deps.redactor,
    };
  }

  private remove(directory: string) {
    const operation = rm(directory, { recursive: true, force: true })
      .catch(() => this.changes.local.deps.logger.warn("Discard checkpoint cleanup unavailable"))
      .then(() => this.changes.turn.snapshotBudget?.invalidate());
    this.cleaning.add(operation);
    void operation.then(
      () => this.cleaning.delete(operation),
      () => this.cleaning.delete(operation),
    );
    return operation;
  }
}
