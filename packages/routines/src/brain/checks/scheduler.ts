import { abortable } from "@pibot/brain/kit";
import {
  ROUTINE_CHECK_COMMAND_TIMEOUT_MS,
  ROUTINE_CHECK_DOMAIN_RATE_LIMIT_PER_MIN,
  ROUTINE_CHECK_FAILURE_NOTICE_THRESHOLD,
  ROUTINE_CHECK_MAX_BACKOFF_MS,
  ROUTINE_CHECK_WEB_TIMEOUT_MS,
  type Routine,
  type RoutineCheck,
  type RoutineCheckNowParams,
  RoutineCheckNowParamsSchema,
  type RoutineCheckNowResult,
  RoutineCheckNowResultSchema,
  type RoutineRun,
  RpcError,
} from "@pibot/protocol";
import { BotsRepo, transaction } from "@pibot/storage";
import type { z } from "zod";
import {
  checkConfigHash,
  type RoutineCheckStateRecord,
  RoutineCheckStateRepo,
} from "../../store/index.ts";
import type { RoutineService } from "../service.ts";
import { checkTargetLabel, executeRoutineCheck } from "./runner.ts";

/** Maximum check jobs executing concurrently across all routines. */
const MAX_CONCURRENT_CHECKS = 4;
const DOMAIN_WINDOW_MS = 60_000;
const JOB_GRACE_MS = 30_000;

function checkHostname(check: RoutineCheck): string | null {
  if (check.kind === "command") return null;
  try {
    return new URL(check.url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return null;
  }
}

/** Computes next check interval with 0–20% random jitter and exponential failure backoff (max 1h). */
export function computeNextCheckAt(
  check: RoutineCheck,
  nowMs: number,
  consecutiveFailures: number,
  random: () => number = Math.random,
): { nextCheckAt: string; backoffUntil: string | null } {
  const minIntervalMin = check.kind === "command" ? 1 : 5;
  const baseMs = Math.max(minIntervalMin, check.intervalMin) * 60_000;
  const jitter = 1 + Math.max(0, Math.min(0.2, random() * 0.2));
  if (consecutiveFailures <= 0) {
    return {
      nextCheckAt: new Date(nowMs + Math.round(baseMs * jitter)).toISOString(),
      backoffUntil: null,
    };
  }
  const exponent = Math.min(10, consecutiveFailures - 1);
  const backedOffMs = Math.min(ROUTINE_CHECK_MAX_BACKOFF_MS, baseMs * 2 ** exponent);
  const nextMs = nowMs + Math.round(backedOffMs * jitter);
  const iso = new Date(nextMs).toISOString();
  return { nextCheckAt: iso, backoffUntil: iso };
}

/**
 * Schedules and executes routine check-first watchers with per-domain rate capping (<=6/min),
 * 0–20% jitter, exponential failure backoff (<=1h), sleep recovery (1 prompt check, no catchup),
 * and one-time 3-consecutive-failure notices without invoking any model.
 */
export class RoutineCheckScheduler {
  readonly repo: RoutineCheckStateRepo;
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly domainHits = new Map<string, number[]>();
  private cancelled = new AbortController();

  constructor(private readonly service: RoutineService) {
    this.repo = new RoutineCheckStateRepo(service.deps.db);
  }

  isIdle(): boolean {
    return this.jobs.size === 0;
  }

  async cancel(): Promise<void> {
    this.cancelled.abort();
    await Promise.allSettled([...this.jobs.values()]);
    this.cancelled = new AbortController();
  }

  /** Called when waking from computer sleep: runs 1 prompt check without catching up missed slots. */
  onWakeFromSleep(nowMs = Date.now()): void {
    this.repo.schedulePromptCheckAfterWake(new Date(nowMs).toISOString());
  }

  /** Sliding-window per-domain rate limiter (max 6 checks/minute per hostname across all checks). */
  private acquireDomainSlot(hostname: string, nowMs: number): number | null {
    const cutoff = nowMs - DOMAIN_WINDOW_MS;
    const recent = (this.domainHits.get(hostname) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= ROUTINE_CHECK_DOMAIN_RATE_LIMIT_PER_MIN) {
      this.domainHits.set(hostname, recent);
      return (recent[0] ?? nowMs) + DOMAIN_WINDOW_MS + 1000;
    }
    recent.push(nowMs);
    this.domainHits.set(hostname, recent);
    return null;
  }

  schedule(routine: Routine, nowMs: number): void {
    const check = routine.check;
    if (!check || this.jobs.has(routine.id) || this.jobs.size >= MAX_CONCURRENT_CHECKS) return;
    const hash = checkConfigHash(check);
    const state = this.repo.get(routine.id);
    const sameConfig = state?.checkHash === hash;
    const dueAt = sameConfig && state?.nextCheckAt ? Date.parse(state.nextCheckAt) : 0;
    if (Number.isFinite(dueAt) && dueAt > nowMs) return;

    const host = checkHostname(check);
    if (host) {
      const deferUntil = this.acquireDomainSlot(host, nowMs);
      if (deferUntil !== null) {
        this.repo.setNextCheckAt(
          routine.id,
          hash,
          new Date(deferUntil).toISOString(),
          new Date(nowMs).toISOString(),
        );
        return;
      }
    }

    const job = this.runScheduled(routine, check, hash, sameConfig ? state : undefined).finally(
      () => this.jobs.delete(routine.id),
    );
    this.jobs.set(routine.id, job);
  }

  private async runScheduled(
    routine: Routine,
    check: RoutineCheck,
    checkHash: string,
    previous: RoutineCheckStateRecord | undefined,
  ): Promise<void> {
    const cancelled = this.cancelled.signal;
    // The fetch and the command carry their own timeouts; this also bounds policy and
    // workplace preparation so a stuck step cannot hold the routine's only check slot.
    const signal = AbortSignal.any([
      this.service.lifetime.signal,
      cancelled,
      AbortSignal.timeout(
        (check.kind === "command"
          ? ROUTINE_CHECK_COMMAND_TIMEOUT_MS
          : ROUTINE_CHECK_WEB_TIMEOUT_MS) + JOB_GRACE_MS,
      ),
    ]);
    try {
      await this.runScheduledInside(routine, check, checkHash, previous, signal, cancelled);
    } catch (error) {
      if (this.service.lifetime.signal.aborted || cancelled.aborted) return;
      // Nobody awaits a scheduled job, so a rejection here would be unhandled; the next scan
      // retries. Log the error class only: messages can carry page or command text.
      this.service.deps.logger.warn(
        JSON.stringify({
          module: "routine-check",
          routineId: routine.id,
          kind: check.kind,
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
  }

  private async runScheduledInside(
    routine: Routine,
    check: RoutineCheck,
    checkHash: string,
    previous: RoutineCheckStateRecord | undefined,
    signal: AbortSignal,
    cancelled: AbortSignal,
  ): Promise<void> {
    const result = await executeRoutineCheck(
      this.service.deps.local,
      { botId: routine.botId, routineId: routine.id, routine },
      check,
      previous,
      signal,
    );
    if (this.service.lifetime.signal.aborted || cancelled.aborted) return;

    // Never log fingerprints, page text, command output, or diffs.
    this.service.deps.logger.info(
      JSON.stringify({
        module: "routine-check",
        routineId: routine.id,
        kind: check.kind,
        outcome: result.outcome,
        ...(result.errorCode ? { code: result.errorCode } : {}),
        durationMs: result.durationMs,
      }),
    );

    const nowMs = Date.parse(result.checkedAt);
    const nextFailures = result.outcome === "failed" ? (previous?.consecutiveFailures ?? 0) + 1 : 0;
    const timing = computeNextCheckAt(check, nowMs, nextFailures);
    await this.commitOutcome(routine, check, checkHash, result, timing, true, "cron");
  }

  private async commitOutcome(
    routine: Routine,
    check: RoutineCheck,
    checkHash: string,
    result: Awaited<ReturnType<typeof executeRoutineCheck>>,
    timing: { nextCheckAt: string; backoffUntil: string | null },
    allowWake: boolean,
    /** Who asked for the check: a scheduled tick, or the person (editor / inbox "check now"). */
    reason: "cron" | "manual",
  ): Promise<void> {
    let queued: RoutineRun | undefined;
    let newlyNotifiedFailure = false;
    let committed = false;

    transaction(this.service.deps.db, () => {
      const current = this.service.repo.get(routine.id);
      if (
        !current ||
        current.deletedAt ||
        !current.check ||
        checkConfigHash(current.check) !== checkHash
      )
        return;
      // On scheduled ticks, ensure the routine is still enabled and unpaused before waking.
      const canWake =
        allowWake &&
        result.outcome === "changed" &&
        result.summary !== null &&
        current.enabled &&
        !current.pausedReason &&
        !current.authorizationError &&
        !this.service.host.suspended &&
        !this.service.settings.pausedUntil();

      let woke = false;
      if (canWake && result.summary) {
        queued = this.service.runs.enqueue(
          {
            routineId: current.id,
            botId: current.botId,
            triggerId: null,
            // Keep existing reason enum so routine_runs needs no table rebuild and stays compatible.
            // A check the person started is a manual run; the ledger read "定时触发" for it.
            reason,
            scheduledFor: result.checkedAt,
            dedupeKey: `check:${current.id}:${result.checkedAt}`,
          },
          this.service.timing.queueWaitMs,
        );
        woke = queued.status === "scheduled";
        if (woke) {
          this.service.execution.triggerMessages.ensure(queued, current, {
            paths: [],
            total: 0,
            check: {
              kind: check.kind,
              target: result.target,
              summary: result.summary,
            },
          });
          this.service.audit("routine.check.woke", current, {
            actor: "system",
            routineRunId: queued.id,
            checkKind: check.kind,
            checkOutcome: "changed",
            durationMs: result.durationMs,
          });
        }
      }

      const recorded = this.repo.recordOutcome({
        routineId: current.id,
        checkHash,
        outcome: result.outcome,
        checkedAt: result.checkedAt,
        durationMs: result.durationMs,
        woke,
        nextCheckAt: timing.nextCheckAt,
        backoffUntil: timing.backoffUntil,
        ...(result.fingerprint !== undefined ? { fingerprint: result.fingerprint } : {}),
        ...(result.snapshotText !== undefined ? { snapshotText: result.snapshotText } : {}),
        ...(result.seenIds !== undefined ? { seenIds: result.seenIds } : {}),
        ...(result.noiseUpdate !== undefined ? { noiseUpdate: result.noiseUpdate } : {}),
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
      });
      newlyNotifiedFailure = recorded.newlyNotifiedFailure;
      committed = true;
    });

    if (!committed) return;
    if (queued) {
      const fresh = this.service.repo.get(routine.id);
      if (fresh) await this.service.publish(queued, fresh);
    }
    if (newlyNotifiedFailure) {
      await this.notifyConsecutiveFailure(
        routine,
        result.errorMessage ?? result.errorCode ?? "check_failed",
      );
    }
    this.service.changed(routine.id);
  }

  private async notifyConsecutiveFailure(routine: Routine, reason: string): Promise<void> {
    // "Never notify" covers this routine's alerts too; the Inbox item still shows the failure.
    if (!this.service.deps.host.notify || routine.notify === "never") return;
    const redactor = this.service.deps.redactor;
    // The brain has no UI language; failure reasons are stored as "中文 / English" pairs.
    const [zh, en = zh] = reason.split(" / ");
    const times = ROUTINE_CHECK_FAILURE_NOTICE_THRESHOLD;
    const body = redactor
      .redact(
        `${routine.name} 的检查连续 ${times} 次失败：${zh} / Check failed ${times} times in a row: ${en}`,
      )
      .slice(0, 140);
    await abortable(
      this.service.deps.host.notify(
        {
          title: redactor.redact(`Pi · ${routine.name}`),
          body,
          botId: routine.botId,
          conversationId: routine.topicConversationId,
        },
        this.service.signal(),
      ),
      this.service.signal(),
    ).catch(() => this.service.deps.logger.warn("Routine check failure notification unavailable"));
  }

  /** Runs one check immediately for the editor's "Check now" button or Inbox "Retry". */
  async checkNow(
    rawParams: RoutineCheckNowParams,
    signal: AbortSignal,
  ): Promise<RoutineCheckNowResult> {
    const params = RoutineCheckNowParamsSchema.parse(rawParams);
    const combined = AbortSignal.any([signal, this.service.lifetime.signal]);
    if ("id" in params) {
      if (params.check) return this.checkNowOnce(params, combined);
      const id = params.id;
      // One check per routine at a time: a scheduled run and a manual one reading the same
      // previous fingerprint would both see the change and wake the Bot twice.
      for (let job = this.jobs.get(id); job; job = this.jobs.get(id))
        await abortable(job, combined);
      let release = () => {};
      const own = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.jobs.set(id, own);
      try {
        return await this.checkNowOnce(params, combined);
      } finally {
        this.jobs.delete(id);
        release();
      }
    }
    return this.checkNowOnce(params, combined);
  }

  private async checkNowOnce(
    params: z.output<typeof RoutineCheckNowParamsSchema>,
    combined: AbortSignal,
  ): Promise<RoutineCheckNowResult> {
    if ("id" in params) {
      const routine = this.service.require(params.id);
      const check = params.check ?? routine.check;
      if (!check) throw new RpcError(-32602, "routine_check_missing");
      const hash = checkConfigHash(check);
      const saved = this.repo.get(routine.id);
      const previous = saved?.checkHash === hash ? saved : undefined;
      const isSavedCheck = !params.check;

      const result = await executeRoutineCheck(
        this.service.deps.local,
        { botId: routine.botId, routineId: routine.id, routine },
        check,
        previous,
        combined,
        { detectBaselineNoise: isSavedCheck },
      );

      this.service.deps.logger.info(
        JSON.stringify({
          module: "routine-check",
          routineId: routine.id,
          kind: check.kind,
          outcome: result.outcome,
          ...(result.errorCode ? { code: result.errorCode } : {}),
          durationMs: result.durationMs,
        }),
      );

      if (isSavedCheck && !combined.aborted) {
        const nowMs = Date.parse(result.checkedAt);
        const nextFailures =
          result.outcome === "failed" ? (previous?.consecutiveFailures ?? 0) + 1 : 0;
        const timing = computeNextCheckAt(check, nowMs, nextFailures);
        await this.commitOutcome(
          routine,
          check,
          hash,
          result,
          timing,
          params.wakeOnChange === true,
          "manual",
        );
      }

      return RoutineCheckNowResultSchema.parse({
        outcome: result.outcome,
        durationMs: result.durationMs,
        summary: result.summary,
        ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
        ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
        checkedAt: result.checkedAt,
      });
    }

    const bot = new BotsRepo(this.service.deps.db).get(params.botId);
    if (!bot || bot.archivedAt) throw new RpcError(-32602, "Unknown or archived Bot");
    const result = await executeRoutineCheck(
      this.service.deps.local,
      { botId: params.botId, workplace: params.workplace },
      params.check,
      undefined,
      combined,
      { detectBaselineNoise: false },
    );
    this.service.deps.logger.info(
      JSON.stringify({
        module: "routine-check",
        kind: params.check.kind,
        outcome: result.outcome,
        ...(result.errorCode ? { code: result.errorCode } : {}),
        durationMs: result.durationMs,
      }),
    );
    return RoutineCheckNowResultSchema.parse({
      outcome: result.outcome,
      durationMs: result.durationMs,
      summary: result.summary,
      ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
      checkedAt: result.checkedAt,
    });
  }

  dismissFailureNotice(routineId: string): boolean {
    this.service.require(routineId);
    const dismissed = this.repo.dismissFailureNotice(routineId);
    if (dismissed) this.service.changed(routineId);
    return dismissed;
  }

  resolveNoiseSuggestion(routineId: string, action: "ignore" | "keep"): boolean {
    const routine = this.service.require(routineId);
    const resolved = this.repo.resolveNoiseSuggestion(routine.id, action);
    if (resolved.changed) {
      // Fixed reason codes only; never put page text or line samples in audit logs.
      this.service.audit("routine.check.changed", routine, {
        actor: "user",
        checkKind: routine.check?.kind ?? "web",
        reasonCode: action === "ignore" ? "check_noise_ignored" : "check_noise_kept",
      });
      this.service.changed(routine.id);
    }
    return resolved.changed;
  }

  restoreNoiseRule(routineId: string, ruleId: string): boolean {
    const routine = this.service.require(routineId);
    const restored = this.repo.restoreNoiseRule(routine.id, ruleId);
    if (restored) {
      // Fixed reason code only; never put page text or rule patterns in audit logs.
      this.service.audit("routine.check.changed", routine, {
        actor: "user",
        checkKind: routine.check?.kind ?? "web",
        reasonCode: "check_noise_restored",
      });
      this.service.changed(routine.id);
    }
    return restored;
  }

  targetLabel(check: RoutineCheck): string {
    return checkTargetLabel(check, (text) => this.service.deps.redactor.redact(text));
  }
}
