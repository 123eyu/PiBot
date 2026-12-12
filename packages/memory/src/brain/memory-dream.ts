import { setImmediate } from "node:timers/promises";
import {
  type MemoryDreamSummary,
  type MemoryDreamTrigger,
  type MemoryFailureReason,
  memoryFailureReason,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol-base";
import {
  BotsRepo,
  DEFAULT_SETTINGS,
  type DreamRun,
  MemoryDreamRepo,
  memoryMaintenanceUsage,
  SettingsRepo,
  toMemoryDreamSummary,
  transaction,
} from "@pibot/storage";
import { DreamDailyBudgetError, draftDreamOwner, dreamConflict } from "./memory-dream-plan.ts";
import { programDreamOwner } from "./memory-dream-program.ts";
import { proposeDreamReflection } from "./memory-dream-reflection.ts";
import { dayStart } from "./memory-extraction-attempt.ts";
import { referenceNotes, staleReferenceNotes } from "./memory-layer-moves.ts";
import { ORGANIZATION_PROPOSALS } from "./memory-organization.ts";
import { organizationErrorDetails } from "./memory-organization-errors.ts";
import type { OrganizationDeps } from "./memory-organization-queue.ts";

const scanMs = 60_000;
const nightIdleSeconds = 600;
const fullIdleSeconds = 3600;
const checkEnabledMs = 500;
const runMs = 300_000;
const userCursor = "!";

class DreamBatchBoundary extends Error {}

function localDay(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function isStorageFull(error: unknown) {
  const e = error as { code?: unknown; errcode?: unknown } | null;
  return (
    e?.code === "ERR_SQLITE_ERROR" && typeof e.errcode === "number" && (e.errcode & 255) === 13
  );
}

interface DreamDeps extends OrganizationDeps {
  activity?(
    signal: AbortSignal,
  ): Promise<{ idleSeconds: number; supply: "ac" | "battery" | "unknown" } | null>;
  interrupt(): boolean;
  prepareDailyReview?(signal: AbortSignal): Promise<boolean>;
  finished(id: string): void;
}

export class MemoryDream {
  private readonly repo: MemoryDreamRepo;
  private readonly bots: BotsRepo;
  private readonly automaticSetting;
  private readonly localOnlySetting;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private operation: Promise<MemoryDreamSummary | null> | undefined;
  private readonly closing = new AbortController();
  private owner: AbortController | undefined;
  private stopped = false;
  private lastBotWork = Date.now();

  constructor(private readonly deps: DreamDeps) {
    this.repo = new MemoryDreamRepo(deps.db);
    this.bots = new BotsRepo(deps.db);
    this.automaticSetting = deps.db.prepare(
      "SELECT value FROM settings WHERE key='memoryDreamEnabled'",
    );
    this.localOnlySetting = deps.db.prepare(
      "SELECT value FROM settings WHERE key='memoryDreamLocalOnly'",
    );
  }

  start() {
    this.repo.recover(new Date().toISOString());
    // The former automatic queue no longer runs. Its old streaks should not be shown as failures
    // of a program-only pass, and its receipts remain available in the old maintenance ledger.
    this.deps.db
      .prepare("DELETE FROM background_task_health WHERE task='memory_organization'")
      .run();
    this.repo.pruneFacts();
    this.schedule();
  }

  private schedule() {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.tick().finally(() => this.schedule());
    }, scanMs);
    this.timer.unref?.();
  }

  enabled() {
    const setting = this.automaticSetting.get();
    return setting ? setting.value === "true" : DEFAULT_SETTINGS.memoryDreamEnabled === true;
  }

  idle() {
    return !this.operation;
  }

  userWork() {
    this.lastBotWork = Date.now();
    this.owner?.abort();
  }

  private async tick() {
    try {
      if (!this.enabled() || this.stopped || !this.idle() || !this.deps.isIdle()) return;
      await this.run(false, this.closing.signal);
    } catch (error) {
      if (
        !this.closing.signal.aborted &&
        !(error instanceof RpcError && error.code === RpcErrorCodes.busy)
      )
        this.warn("memory_dream_schedule_failed", error);
    }
  }

  /** The latest run, with "待你确认" counting Dream suggestions still open from any run. */
  last() {
    const run = this.repo.last();
    return run ? { ...this.summary(run), proposed: this.repo.pendingProposals() } : null;
  }

  private summary(run: DreamRun): MemoryDreamSummary {
    return toMemoryDreamSummary(run);
  }

  private canResume(run: DreamRun, manual: boolean) {
    if (run.undone || run.batchLimited) return false;
    if (run.status === "interrupted") return true;
    if (run.status === "failed") return manual;
    if (run.status !== "limited") return false;
    if (run.budgetUpdate === "continue") return manual;
    if (run.budgetUpdate !== "retry") return false;
    const used = memoryMaintenanceUsage(this.deps.db, dayStart());
    const settings = new SettingsRepo(this.deps.db).get();
    return (
      used.costUsd < (settings.memoryExtractionDailyCostUsd ?? 0.5) &&
      used.tokens < (settings.memoryExtractionDailyTokens ?? 2_000_000)
    );
  }

  async run(manual: true, requestSignal: AbortSignal): Promise<MemoryDreamSummary>;
  async run(manual: false, requestSignal: AbortSignal): Promise<MemoryDreamSummary | null>;
  async run(manual: boolean, requestSignal: AbortSignal): Promise<MemoryDreamSummary | null> {
    if (!this.idle() || this.stopped || !this.deps.isIdle())
      throw new RpcError(RpcErrorCodes.busy, "memory_dream_busy");
    const day = localDay();
    // A resumed checkpoint on another date gets its own ledger row. Prevent a model request
    // started today from spending against yesterday's row after the local budget rolls over.
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const timeout = Math.max(1, Math.min(runMs, midnight.getTime() - Date.now()));
    const previous = this.repo.last();
    const controller = new AbortController();
    const signal = AbortSignal.any([
      requestSignal,
      this.closing.signal,
      controller.signal,
      AbortSignal.timeout(timeout),
    ]);
    // Stop an in-flight model request when the owner turns off automation or restricts it to
    // local models. Completed program transactions remain valid and resume skips them.
    const allowRemote = this.localOnlySetting.get()?.value !== "true";
    const watch = setInterval(() => {
      if (signal.aborted) return;
      try {
        if (
          (!manual && !this.enabled()) ||
          (allowRemote && this.localOnlySetting.get()?.value === "true")
        )
          controller.abort();
      } catch (error) {
        controller.abort();
        this.warn("memory_dream_setting_read_failed", error);
      }
    }, checkEnabledMs);
    watch.unref?.();
    let checkingActivity = false;
    const watchActivity = manual
      ? undefined
      : setInterval(() => {
          if (checkingActivity || signal.aborted) return;
          checkingActivity = true;
          void this.automaticReady(signal)
            .then((ready) => {
              if (!ready) controller.abort();
            })
            .catch((error: unknown) => {
              if (!signal.aborted) this.warn("memory_dream_activity_unavailable", error);
              controller.abort();
            })
            .finally(() => {
              checkingActivity = false;
            });
        }, 10_000);
    watchActivity?.unref?.();
    const holder = this.startRun(manual, day, previous, signal);
    // Store the in-progress admission check too, so another model worker cannot overtake it.
    this.operation = holder;
    void this.operation.catch(() => {
      /* The original promise reports the failure. */
    });
    this.owner = controller;
    try {
      return await holder;
    } catch (error) {
      if (!manual && signal.aborted) return null;
      if (manual && isStorageFull(error))
        throw new RpcError(RpcErrorCodes.internal, "memory_dream_disk_full");
      throw error;
    } finally {
      clearInterval(watch);
      if (watchActivity) clearInterval(watchActivity);
      controller.abort();
      this.operation = undefined;
      this.owner = undefined;
    }
  }

  private canContinue(manual: boolean, signal: AbortSignal) {
    signal.throwIfAborted();
    return this.deps.isIdle() && (manual || this.enabled());
  }

  private async automaticTrigger(signal: AbortSignal): Promise<"schedule" | "idle" | null> {
    if (!this.canContinue(false, signal)) return null;
    const activity = await this.deps.activity?.(signal);
    if (!this.canContinue(false, signal)) return null;
    // Missing power or idle information cannot imply a plugged-in, idle computer.
    if (activity?.supply !== "ac") return null;
    const now = new Date();
    const idle = Math.min((now.getTime() - this.lastBotWork) / 1000, activity.idleSeconds);
    const night = now.getHours() >= 23 || now.getHours() < 6;
    if (idle < (night ? nightIdleSeconds : fullIdleSeconds)) return null;
    return night ? "schedule" : "idle";
  }

  private async automaticReady(signal: AbortSignal) {
    return (await this.automaticTrigger(signal)) !== null;
  }

  private async startRun(
    manual: boolean,
    day: string,
    previous: DreamRun | undefined,
    signal: AbortSignal,
  ) {
    // An interrupted attempt keeps its checkpoint rather than starting a second pass.
    // A capped/failed/completed pass is not automatically retried on the same local day.
    const sameDay =
      previous &&
      (previous.day.startsWith(day) ||
        (previous.finishedAt && localDay(new Date(previous.finishedAt)) === day));
    const rowToday = previous?.day.startsWith(day);
    const continuation =
      previous?.undone === 0 &&
      (previous.batchLimited ||
        (!rowToday &&
          (previous.status === "limited" ||
            previous.status === "interrupted" ||
            (manual && previous.status === "failed"))))
        ? previous
        : undefined;
    const resume = previous && this.canResume(previous, manual) ? previous : undefined;
    const resumable =
      rowToday && resume && (manual || resume.status === "interrupted") ? resume : undefined;
    if (!manual && sameDay && !resumable) return null;
    let trigger: MemoryDreamTrigger = "manual";
    if (!manual) {
      const automatic = await this.automaticTrigger(signal);
      if (!automatic) return null;
      trigger = automatic;
    }
    // Let the extraction queue work first; it shares the same daily budget. A queued
    // topic already covered or capped by that worker must not indefinitely block cleanup.
    if (!manual && !resumable && !continuation && (await this.deps.prepareDailyReview?.(signal)))
      return null;
    if (!this.canContinue(manual, signal)) {
      if (manual) throw new RpcError(RpcErrorCodes.busy, "memory_dream_busy");
      return null;
    }
    // A legacy light pass may complete from its cursor as originally recorded. New daily passes
    // always include the model reflection stage as well as deterministic cleanup.
    const mode = (resumable ?? continuation)?.mode ?? "full";
    const now = new Date().toISOString();
    const changedSince = continuation?.changedSince ?? null;
    if (!this.deps.interrupt()) {
      if (manual) throw new RpcError(RpcErrorCodes.busy, "memory_dream_busy");
      return null;
    }
    const settings = new SettingsRepo(this.deps.db).get();
    const cursor = (resumable ?? continuation)?.cursor ?? null;
    const id =
      resumable?.id ??
      this.repo.start(day, now, cursor, mode, changedSince, continuation?.stage, trigger);
    if (resumable) this.repo.resume(id, trigger);
    this.deps.logger.info?.(
      JSON.stringify({
        module: "memory",
        reasonCode: "memory_dream_started",
        runId: id,
        trigger,
        resumed: Boolean(resumable),
      }),
    );
    let failureReason: MemoryFailureReason | undefined;
    let batchLimit = false;
    let status: Exclude<DreamRun["status"], "running"> = "done";
    try {
      const current = this.read(id);
      if (!(await this.processOwners(current, manual, signal))) status = "interrupted";
      else if (current.stage === "program" && mode === "full") {
        this.repo.advanceToReflection(id);
        if (!(await this.processOwners(this.read(id), manual, signal))) status = "interrupted";
      }
    } catch (error) {
      if (isStorageFull(error)) {
        status = "interrupted";
        throw error;
      }
      batchLimit = error instanceof DreamBatchBoundary;
      const { error: reason } = organizationErrorDetails(error);
      status = signal.aborted
        ? "interrupted"
        : reason === "budget_exhausted" || batchLimit
          ? "limited"
          : "failed";
      if (status === "failed") {
        failureReason = memoryFailureReason(
          reason,
          new SettingsRepo(this.deps.db).get().memoryDreamLocalOnly === true,
        );
        this.warn("memory_dream_run_failed", error);
      } else if (status === "limited" && error instanceof DreamDailyBudgetError) {
        failureReason = "budget_exhausted";
      }
    } finally {
      const at = new Date().toISOString();
      if (batchLimit) this.repo.finishBatch(id, at);
      else {
        if (
          status === "done" &&
          mode === "full" &&
          settings.memoryDreamLocalOnly &&
          ((!settings.defaultModel && !settings.auxiliaryModel) || !this.deps.draftMemories)
        )
          failureReason = "local_only_no_model";
        this.repo.finish(id, status, at, failureReason);
      }
    }
    const result = this.summary(this.read(id));
    this.deps.logger.info?.(
      JSON.stringify({
        module: "memory",
        reasonCode: "memory_dream_finished",
        runId: id,
        trigger,
        status: result.status,
        merged: result.merged,
        retired: result.retired,
        proposed: result.proposed,
        ...(result.failureReason ? { failureReason: result.failureReason } : {}),
      }),
    );
    this.repo.prune(new Date(Date.now() - 35 * 86_400_000).toISOString());
    this.repo.pruneFacts();
    this.deps.finished(id);
    return result;
  }

  private async processOwners(run: DreamRun, manual: boolean, signal: AbortSignal) {
    let cursor = run.cursor;
    if (cursor === null) {
      const main = this.bots.getMain();
      const first = main && !main.archivedAt ? main.id : this.bots.activeIds()[0];
      if (first && !(await this.process(run, first, "user", userCursor, manual, signal)))
        return false;
      cursor = userCursor;
    }
    for (;;) {
      const batch = this.bots.activeIds(cursor);
      if (!batch.length) return true;
      for (const botId of batch) {
        if (!(await this.process(this.read(run.id), botId, "bot", botId, manual, signal)))
          return false;
        cursor = botId;
      }
    }
  }

  private read(id: string) {
    const run = this.repo.get(id);
    if (!run) throw new Error("dream_run_unowned");
    return run;
  }

  private async process(
    run: DreamRun,
    botId: string,
    scope: "user" | "bot",
    cursor: string,
    manual: boolean,
    signal: AbortSignal,
  ) {
    // Yield at scope boundaries so a queued chat can pre-empt program-only passes as well.
    await setImmediate();
    if (!this.canContinue(manual, signal) || (!manual && !(await this.automaticReady(signal))))
      return false;
    const memory = this.deps.memory;
    const owner = scope === "user" ? "user" : botId;
    // Resident notes are bounded by their cap; the model only ever sees these.
    const notes = memory.list(botId, scope, owner, { limit: 100 }, "resident");
    const factOwner = { scope, ownerId: owner };
    if (run.stage === "program") {
      const now = Date.now();
      // Keep reference placement unchanged: a nightly run must have an undo receipt for
      // every mutation. Recall-driven retirement uses the ordinary confirmation pathway.
      const all = [
        ...notes,
        ...referenceNotes(this.deps.db, this.deps.redactor, botId, factOwner, signal),
      ];
      const program = programDreamOwner(this.deps.db, factOwner, all, now, run.changedSince);
      if (run.mode === "full") {
        const offered = new Set(
          program.proposals.flatMap((proposal) => [...proposal.ids, proposal.comparisonId ?? ""]),
        );
        for (const note of staleReferenceNotes(
          this.deps.db,
          this.deps.redactor,
          botId,
          factOwner,
          now,
        )) {
          if (program.proposals.length >= ORGANIZATION_PROPOSALS) break;
          if (!offered.has(note.id)) program.proposals.push({ action: "remove", ids: [note.id] });
        }
      }
      this.applyProgram(run, botId, factOwner, cursor, all, program, signal);
      return true;
    }
    const plan = await draftDreamOwner(this.deps, this.repo, run, botId, factOwner, notes, signal);
    // Counts only: why a run found nothing (no model call, nothing reported, everything filtered)
    // must be visible without putting memory text or ids in the log. Empty scopes stay quiet.
    if (plan.counts.candidates > 0)
      this.deps.logger.info?.(
        JSON.stringify({
          module: "memory",
          reasonCode: "memory_dream_reflection",
          runId: run.id,
          botId,
          scope,
          ...plan.counts,
          dropped: plan.dropped,
          merges: plan.merges.length,
          suggested: plan.suggested.length,
          ...(plan.programOnly ? { programOnly: plan.programOnly } : {}),
        }),
      );
    if (plan.dropped)
      this.deps.logger.warn(
        JSON.stringify({
          module: "memory",
          reasonCode: "memory_dream_proposals_dropped",
          count: Math.min(plan.dropped, 100),
        }),
      );
    if (!this.canContinue(manual, signal) || (!manual && !(await this.automaticReady(signal))))
      return false;
    const noteById = new Map(notes.map((note) => [note.id, note]));
    const outcome = transaction(this.deps.db, () => {
      signal.throwIfAborted();
      if (!manual && !this.enabled())
        return { continued: false, changed: false, incomplete: false };
      const receipts: DreamRun["receipts"] = [];
      let remaining = 100 - run.receipts.length;
      let incomplete = false;
      let merged = 0;
      let proposed = 0;
      for (const group of plan.merges) {
        const [survivor, ...copies] = group;
        if (!survivor || !copies.length) continue;
        if (copies.length > remaining) {
          incomplete = true;
          continue;
        }
        if (!memory.dreamCurrent(botId, scope, owner, [survivor, ...copies])) continue;
        receipts.push(...memory.dreamArchive(botId, copies, "merged", survivor));
        remaining -= copies.length;
        merged++;
      }
      for (const proposal of plan.suggested) {
        const expected = [
          ...proposal.ids,
          ...(proposal.comparisonId ? [proposal.comparisonId] : []),
        ].map((id) => noteById.get(id));
        if (!memory.dreamCurrent(botId, scope, owner, expected)) continue;
        proposed += memory.applyOrganization(botId, scope, owner, proposal, true);
      }
      for (const note of plan.projects) {
        try {
          if (memory.dreamProject(botId, note)) proposed++;
        } catch (error) {
          if (!dreamConflict(error)) this.warn("memory_dream_project_suggestion_failed", error);
        }
      }
      if (
        plan.reflection &&
        memory.dreamCurrent(
          botId,
          scope,
          owner,
          plan.reflection.ids.map((id) => noteById.get(id)),
        )
      )
        proposed += proposeDreamReflection(this.deps, botId, plan.reflection);
      const result = { receipts, merged, retired: 0, proposed, fallback: plan.fallback };
      this.repo.checkpoint(
        run.id,
        incomplete ? run.cursor : cursor,
        result,
        plan.processedFactSequence === undefined
          ? undefined
          : { ...factOwner, through: plan.processedFactSequence },
        plan.programOnly,
      );
      return { continued: true, changed: receipts.length > 0, incomplete };
    });
    if (outcome.changed) memory.dreamChanged(botId);
    if (outcome.incomplete) throw new DreamBatchBoundary();
    return outcome.continued;
  }

  private applyProgram(
    run: DreamRun,
    botId: string,
    owner: { scope: "user" | "bot"; ownerId: string },
    cursor: string,
    notes: ReturnType<OrganizationDeps["memory"]["list"]>,
    program: ReturnType<typeof programDreamOwner>,
    signal: AbortSignal,
  ) {
    const currentNotes = new Map(notes.map((note) => [note.id, note]));
    const memory = this.deps.memory;
    const result = transaction(this.deps.db, () => {
      signal.throwIfAborted();
      const receipts: DreamRun["receipts"] = [];
      let remaining = 100 - run.receipts.length;
      let incomplete = program.retires.length > remaining;
      let merged = 0;
      let retired = 0;
      let proposed = 0;
      for (const note of program.retires.slice(0, remaining)) {
        receipts.push(...memory.dreamArchive(botId, [note], "expired"));
        retired++;
      }
      remaining -= receipts.length;
      for (const group of program.merges) {
        if (group.length - 1 > remaining) {
          incomplete = true;
          continue;
        }
        const [survivor, ...copies] = group;
        receipts.push(...memory.dreamArchive(botId, copies, "merged", survivor));
        remaining -= copies.length;
        merged++;
      }
      for (const proposal of program.proposals) {
        const expected = [
          ...proposal.ids,
          ...(proposal.comparisonId ? [proposal.comparisonId] : []),
        ].map((id) => currentNotes.get(id));
        if (!memory.dreamCurrent(botId, owner.scope, owner.ownerId, expected)) continue;
        proposed += memory.applyOrganization(botId, owner.scope, owner.ownerId, proposal, true);
      }
      this.repo.checkpoint(run.id, incomplete ? run.cursor : cursor, {
        receipts,
        merged,
        retired,
        proposed,
      });
      return { changed: receipts.length > 0, incomplete };
    });
    if (result.changed) memory.dreamChanged(botId);
    if (result.incomplete) throw new DreamBatchBoundary();
  }

  changes(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const run = this.read(id);
    if (run.status === "running" || run.undone) return [];
    return run.receipts.flatMap(({ botId, proposalId }) => {
      const snapshot = this.deps.memory.dreamChange(botId, proposalId);
      const bot = this.bots.get(botId);
      return snapshot && bot
        ? [
            {
              proposalId,
              botName: this.deps.redactor.redact(bot.name).slice(0, 1000),
              text: this.deps.redactor.redact(snapshot).slice(0, 8000),
            },
          ]
        : [];
    });
  }

  undo(id: string, signal: AbortSignal) {
    if (!this.idle()) throw new RpcError(RpcErrorCodes.busy, "memory_dream_busy");
    const run = this.read(id);
    if (run.status === "running" || run.undone || !run.receipts.length)
      throw new RpcError(RpcErrorCodes.invalidParams, "memory_dream_undo_unavailable");
    signal.throwIfAborted();
    transaction(this.deps.db, () => {
      for (const receipt of [...run.receipts].reverse()) {
        this.deps.memory.dreamUndo(receipt.botId, receipt.proposalId);
      }
      this.repo.markUndone(id);
    });
    for (const botId of new Set(run.receipts.map((receipt) => receipt.botId)))
      this.deps.memory.dreamChanged(botId);
    this.deps.finished(id);
    return { ok: true as const };
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.closing.abort();
    await this.operation?.catch(() => {
      /* Startup or the active RPC reports the failure. */
    });
  }

  private warn(reasonCode: string, error: unknown) {
    this.deps.logger.warn(
      JSON.stringify({ module: "memory", reasonCode, ...organizationErrorDetails(error) }),
    );
  }
}
