import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CanonicalTimeSchema,
  IdSchema,
  ROUTINE_CHECK_FAILURE_NOTICE_THRESHOLD,
  ROUTINE_CHECK_NOISE_RULES_MAX,
  ROUTINE_CHECK_SEEN_IDS_MAX,
  ROUTINE_CHECK_SNAPSHOT_MAX_BYTES,
  type RoutineCheck,
  type RoutineCheckDailyStats,
  RoutineCheckDailyStatsSchema,
  type RoutineCheckOutcome,
  RoutineCheckOutcomeSchema,
  type RoutineCheckSummary,
  RoutineCheckSummarySchema,
} from "@pibot/protocol";
import { transaction } from "@pibot/storage";
import {
  applyNoiseOutcomeUpdate,
  applyNoiseRules,
  capKeptIds,
  emptyNoiseState,
  type NoiseOutcomeUpdate,
  parseNoiseState,
  type RoutineCheckNoiseState,
} from "./check-noise.ts";

export interface RoutineCheckStateRecord {
  routineId: string;
  checkHash: string;
  fingerprint: string | null;
  snapshotText: string | null;
  seenIds: string[];
  lastCheckedAt: string | null;
  lastChangedAt: string | null;
  lastOutcome: RoutineCheckOutcome | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  consecutiveFailures: number;
  failureNotifiedAt: string | null;
  failureDismissedAt: string | null;
  backoffUntil: string | null;
  nextCheckAt: string | null;
  noise: RoutineCheckNoiseState;
  updatedAt: string;
}

export interface RecordCheckOutcomeInput {
  routineId: string;
  checkHash: string;
  outcome: RoutineCheckOutcome;
  checkedAt: string;
  durationMs: number;
  woke: boolean;
  nextCheckAt: string | null;
  backoffUntil?: string | null;
  fingerprint?: string | null;
  snapshotText?: string | null;
  seenIds?: readonly string[];
  noiseUpdate?: NoiseOutcomeUpdate;
  errorCode?: string | null;
  errorMessage?: string | null;
  dayKey?: string;
}

const stateColumns = `routine_id AS routineId,check_hash AS checkHash,fingerprint,snapshot_text AS snapshotText,seen_ids_json AS seenIdsJson,last_checked_at AS lastCheckedAt,last_changed_at AS lastChangedAt,last_outcome AS lastOutcome,last_error_code AS lastErrorCode,last_error_message AS lastErrorMessage,consecutive_failures AS consecutiveFailures,failure_notified_at AS failureNotifiedAt,failure_dismissed_at AS failureDismissedAt,backoff_until AS backoffUntil,next_check_at AS nextCheckAt,noise_json AS noiseJson,updated_at AS updatedAt`;

function serializeNoiseState(noise: RoutineCheckNoiseState): string | null {
  if (
    !noise.baselineDone &&
    noise.rules.length === 0 &&
    noise.keptIds.length === 0 &&
    noise.consecutiveSmallChanges === 0 &&
    noise.recentChangeRuleIds.length === 0 &&
    noise.suggestion === null
  ) {
    return null;
  }
  return JSON.stringify(noise);
}

/** Local calendar date key (YYYY-MM-DD) used for per-day check counters. */
export function localDayKey(nowMs = Date.now()): string {
  const date = new Date(nowMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Deterministic SHA-256 of a check configuration so edits reset stale snapshots automatically. */
export function checkConfigHash(check: RoutineCheck): string {
  const sorted = Object.fromEntries(
    Object.entries(check)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

/** Bounds a stored snapshot strictly to 64 KB UTF-8 without splitting surrogate pairs. */
export function capSnapshotText(text: string | null | undefined): string | null {
  if (text == null) return null;
  if (Buffer.byteLength(text, "utf8") <= ROUTINE_CHECK_SNAPSHOT_MAX_BYTES) return text;
  const buf = Buffer.from(text, "utf8").subarray(0, ROUTINE_CHECK_SNAPSHOT_MAX_BYTES);
  // Trim trailing incomplete UTF-8 continuation bytes so decoding never adds replacement chars.
  let end = buf.length;
  while (end > 0 && ((buf[end - 1] ?? 0) & 0xc0) === 0x80) end--;
  if (end > 0) {
    const lead = buf[end - 1] ?? 0;
    const expected = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    if (end - 1 + expected > buf.length) end--;
  }
  return buf.subarray(0, end).toString("utf8");
}

/** Deduplicates seen feed item IDs and keeps the most recent 500 entries (FIFO eviction). */
export function capSeenIds(ids: readonly string[]): string[] {
  const ordered = new Set<string>();
  for (const raw of ids) {
    const trimmed = raw.trim().slice(0, 512);
    if (!trimmed) continue;
    ordered.delete(trimmed);
    ordered.add(trimmed);
  }
  const list = [...ordered];
  return list.length > ROUTINE_CHECK_SEEN_IDS_MAX ? list.slice(-ROUTINE_CHECK_SEEN_IDS_MAX) : list;
}

function parseState(row: Record<string, unknown>): RoutineCheckStateRecord {
  let seenIds: string[] = [];
  try {
    const raw = JSON.parse(String(row.seenIdsJson ?? "[]"));
    if (Array.isArray(raw))
      seenIds = capSeenIds(raw.filter((v): v is string => typeof v === "string"));
  } catch {
    // Corrupted JSON falls back to an empty seen set rather than breaking scheduling.
    seenIds = [];
  }
  const outcome =
    row.lastOutcome == null ? null : RoutineCheckOutcomeSchema.parse(String(row.lastOutcome));
  return {
    routineId: IdSchema.parse(row.routineId),
    checkHash: String(row.checkHash),
    fingerprint: row.fingerprint == null ? null : String(row.fingerprint),
    snapshotText: row.snapshotText == null ? null : String(row.snapshotText),
    seenIds,
    lastCheckedAt: row.lastCheckedAt == null ? null : CanonicalTimeSchema.parse(row.lastCheckedAt),
    lastChangedAt: row.lastChangedAt == null ? null : CanonicalTimeSchema.parse(row.lastChangedAt),
    lastOutcome: outcome,
    lastErrorCode: row.lastErrorCode == null ? null : String(row.lastErrorCode).slice(0, 100),
    lastErrorMessage:
      row.lastErrorMessage == null ? null : String(row.lastErrorMessage).slice(0, 300),
    consecutiveFailures: Math.max(0, Number(row.consecutiveFailures ?? 0)),
    failureNotifiedAt:
      row.failureNotifiedAt == null ? null : CanonicalTimeSchema.parse(row.failureNotifiedAt),
    failureDismissedAt:
      row.failureDismissedAt == null ? null : CanonicalTimeSchema.parse(row.failureDismissedAt),
    backoffUntil: row.backoffUntil == null ? null : CanonicalTimeSchema.parse(row.backoffUntil),
    nextCheckAt: row.nextCheckAt == null ? null : CanonicalTimeSchema.parse(row.nextCheckAt),
    noise: parseNoiseState(row.noiseJson),
    updatedAt: CanonicalTimeSchema.parse(row.updatedAt),
  };
}

function emptyDaily(dayKey: string): RoutineCheckDailyStats {
  return RoutineCheckDailyStatsSchema.parse({
    dayKey,
    checks: 0,
    changes: 0,
    wakes: 0,
    failures: 0,
    totalDurationMs: 0,
  });
}

interface CheckTotals {
  checks: number;
  wakes: number;
}

function buildSummary(
  state: RoutineCheckStateRecord | undefined,
  daily: RoutineCheckDailyStats,
  total: CheckTotals = { checks: 0, wakes: 0 },
  week: CheckTotals = { checks: 0, wakes: 0 },
): RoutineCheckSummary {
  return RoutineCheckSummarySchema.parse({
    total,
    week,
    today: daily,
    lastCheckedAt: state?.lastCheckedAt ?? null,
    lastChangedAt: state?.lastChangedAt ?? null,
    lastOutcome: state?.lastOutcome ?? null,
    lastErrorCode: state?.lastErrorCode ?? null,
    lastErrorMessage: state?.lastErrorMessage ?? null,
    consecutiveFailures: state?.consecutiveFailures ?? 0,
    failureNoticeActive: Boolean(state?.failureNotifiedAt && !state.failureDismissedAt),
    nextCheckAt: state?.nextCheckAt ?? null,
    ...(state?.noise.suggestion ? { noiseSuggestion: state.noise.suggestion } : {}),
    ...(state?.noise.rules.length ? { noiseRules: state.noise.rules } : {}),
  });
}

export class RoutineCheckStateRepo {
  constructor(private readonly db: DatabaseSync) {}

  get(routineId: string): RoutineCheckStateRecord | undefined {
    const row = this.db
      .prepare(`SELECT ${stateColumns} FROM routine_check_state WHERE routine_id=?`)
      .get(IdSchema.parse(routineId));
    return row ? parseState(row) : undefined;
  }

  forRoutines(routineIds: readonly string[]): Map<string, RoutineCheckStateRecord> {
    const byRoutine = new Map<string, RoutineCheckStateRecord>();
    if (!routineIds.length) return byRoutine;
    const rows = this.db
      .prepare(
        `SELECT ${stateColumns} FROM routine_check_state WHERE routine_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(routineIds.map((id) => IdSchema.parse(id))));
    for (const row of rows) {
      const parsed = parseState(row);
      byRoutine.set(parsed.routineId, parsed);
    }
    return byRoutine;
  }

  dailyForRoutines(
    routineIds: readonly string[],
    dayKey = localDayKey(),
  ): Map<string, RoutineCheckDailyStats> {
    const byRoutine = new Map<string, RoutineCheckDailyStats>();
    if (!routineIds.length) return byRoutine;
    const rows = this.db
      .prepare(
        `SELECT routine_id AS routineId, day_key AS dayKey, checks, changes, wakes, failures, total_duration_ms AS totalDurationMs
         FROM routine_check_daily
         WHERE day_key=? AND routine_id IN (SELECT value FROM json_each(?))`,
      )
      .all(dayKey, JSON.stringify(routineIds.map((id) => IdSchema.parse(id))));
    for (const row of rows) {
      byRoutine.set(
        IdSchema.parse(row.routineId),
        RoutineCheckDailyStatsSchema.parse({
          dayKey: String(row.dayKey),
          checks: Number(row.checks ?? 0),
          changes: Number(row.changes ?? 0),
          wakes: Number(row.wakes ?? 0),
          failures: Number(row.failures ?? 0),
          totalDurationMs: Number(row.totalDurationMs ?? 0),
        }),
      );
    }
    return byRoutine;
  }

  /**
   * All-time check and wake counts per routine. The (routine_id, day_key) primary key serves the
   * lookup, so each routine reads only its own day rows (one per day it was checked).
   */
  totalsForRoutines(routineIds: readonly string[]): Map<string, CheckTotals> {
    const byRoutine = new Map<string, CheckTotals>();
    if (!routineIds.length) return byRoutine;
    const rows = this.db
      .prepare(
        `SELECT routine_id AS routineId, SUM(checks) AS checks, SUM(wakes) AS wakes
         FROM routine_check_daily
         WHERE routine_id IN (SELECT value FROM json_each(?))
         GROUP BY routine_id`,
      )
      .all(JSON.stringify(routineIds.map((id) => IdSchema.parse(id))));
    for (const row of rows)
      byRoutine.set(IdSchema.parse(row.routineId), {
        checks: Number(row.checks ?? 0),
        wakes: Number(row.wakes ?? 0),
      });
    return byRoutine;
  }

  /** Rolling 7-day check and wake counts per routine (today and the preceding 6 local days). */
  weekForRoutines(routineIds: readonly string[], dayKey = localDayKey()): Map<string, CheckTotals> {
    const byRoutine = new Map<string, CheckTotals>();
    if (!routineIds.length) return byRoutine;
    const anchor = new Date(`${dayKey}T12:00:00`);
    const sinceDate = Number.isNaN(anchor.getTime())
      ? new Date(Date.now() - 6 * 86_400_000)
      : new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - 6, 12);
    const sinceKey = localDayKey(sinceDate.getTime());
    const rows = this.db
      .prepare(
        `SELECT routine_id AS routineId, SUM(checks) AS checks, SUM(wakes) AS wakes
         FROM routine_check_daily
         WHERE day_key>=? AND day_key<=? AND routine_id IN (SELECT value FROM json_each(?))
         GROUP BY routine_id`,
      )
      .all(sinceKey, dayKey, JSON.stringify(routineIds.map((id) => IdSchema.parse(id))));
    for (const row of rows)
      byRoutine.set(IdSchema.parse(row.routineId), {
        checks: Number(row.checks ?? 0),
        wakes: Number(row.wakes ?? 0),
      });
    return byRoutine;
  }

  summariesForRoutines(
    routineIds: readonly string[],
    dayKey = localDayKey(),
  ): Map<string, RoutineCheckSummary> {
    const states = this.forRoutines(routineIds);
    const daily = this.dailyForRoutines(routineIds, dayKey);
    const totals = this.totalsForRoutines(routineIds);
    const weekly = this.weekForRoutines(routineIds, dayKey);
    const out = new Map<string, RoutineCheckSummary>();
    for (const routineId of routineIds) {
      const id = IdSchema.parse(routineId);
      out.set(
        id,
        buildSummary(
          states.get(id),
          daily.get(id) ?? emptyDaily(dayKey),
          totals.get(id),
          weekly.get(id),
        ),
      );
    }
    return out;
  }

  summary(routineId: string, dayKey = localDayKey()): RoutineCheckSummary {
    const id = IdSchema.parse(routineId);
    return (
      this.summariesForRoutines([id], dayKey).get(id) ?? buildSummary(undefined, emptyDaily(dayKey))
    );
  }

  reset(routineId: string): void {
    this.db
      .prepare("DELETE FROM routine_check_state WHERE routine_id=?")
      .run(IdSchema.parse(routineId));
  }

  /** Resets scheduled check times so enabled check routines run once promptly after waking from sleep. */
  schedulePromptCheckAfterWake(nowIso: string): number {
    CanonicalTimeSchema.parse(nowIso);
    return Number(
      this.db
        .prepare(
          `UPDATE routine_check_state
         SET next_check_at=?, updated_at=?
         WHERE routine_id IN (
           SELECT r.id FROM routines r JOIN bots b ON b.id=r.bot_id
           WHERE r.deleted_at IS NULL AND r.enabled=1 AND r.paused_reason IS NULL
             AND b.archived_at IS NULL AND r.check_json IS NOT NULL
         ) AND (backoff_until IS NULL OR backoff_until <= ?)`,
        )
        .run(nowIso, nowIso, nowIso).changes,
    );
  }

  setNextCheckAt(routineId: string, checkHash: string, nextCheckAt: string, nowIso: string): void {
    IdSchema.parse(routineId);
    CanonicalTimeSchema.parse(nextCheckAt);
    CanonicalTimeSchema.parse(nowIso);
    this.db
      .prepare(
        `INSERT INTO routine_check_state (routine_id, check_hash, next_check_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(routine_id) DO UPDATE SET next_check_at=excluded.next_check_at, updated_at=excluded.updated_at`,
      )
      .run(routineId, checkHash, nextCheckAt, nowIso);
  }

  dismissFailureNotice(routineId: string, nowIso = new Date().toISOString()): boolean {
    IdSchema.parse(routineId);
    CanonicalTimeSchema.parse(nowIso);
    return (
      this.db
        .prepare(
          `UPDATE routine_check_state
           SET failure_dismissed_at=?, updated_at=?
           WHERE routine_id=? AND failure_notified_at IS NOT NULL AND failure_dismissed_at IS NULL`,
        )
        .run(nowIso, nowIso, routineId).changes > 0
    );
  }

  /**
   * Resolves the active 3-in-a-row noise suggestion: either adds its line rule(s) as user-ignored
   * and re-fingerprints the stored snapshot so the next check stays quiet, or marks them kept so
   * Pi Bot continues watching them without suggesting again.
   */
  resolveNoiseSuggestion(
    routineId: string,
    action: "ignore" | "keep",
    nowIso = new Date().toISOString(),
  ): { changed: boolean; ruleCount: number } {
    const id = IdSchema.parse(routineId);
    CanonicalTimeSchema.parse(nowIso);
    return transaction(this.db, () => {
      const state = this.get(id);
      const suggestion = state?.noise.suggestion;
      if (!state || !suggestion) return { changed: false, ruleCount: 0 };

      if (action === "ignore") {
        const addedIds = new Set(suggestion.rules.map((rule) => rule.id));
        const nextRules = state.noise.rules.filter((rule) => !addedIds.has(rule.id));
        for (const candidate of suggestion.rules) {
          if (nextRules.length >= ROUTINE_CHECK_NOISE_RULES_MAX) {
            const autoIndex = nextRules.findIndex((rule) => rule.source === "auto");
            nextRules.splice(autoIndex >= 0 ? autoIndex : 0, 1);
          }
          nextRules.push({
            ...candidate,
            source: "user",
            createdAt: nowIso,
          });
        }
        const nextNoise: RoutineCheckNoiseState = {
          ...state.noise,
          rules: nextRules,
          keptIds: state.noise.keptIds.filter((keptId) => !addedIds.has(keptId)),
          consecutiveSmallChanges: 0,
          recentChangeRuleIds: [],
          suggestion: null,
        };
        const nextSnapshot =
          state.snapshotText !== null
            ? capSnapshotText(applyNoiseRules(state.snapshotText, nextRules))
            : null;
        const nextFingerprint =
          nextSnapshot !== null
            ? createHash("sha256").update(nextSnapshot).digest("hex")
            : state.fingerprint;

        this.db
          .prepare(
            `UPDATE routine_check_state
             SET fingerprint=?, snapshot_text=?, noise_json=?, updated_at=?
             WHERE routine_id=?`,
          )
          .run(nextFingerprint, nextSnapshot, serializeNoiseState(nextNoise), nowIso, id);
        return { changed: true, ruleCount: suggestion.rules.length };
      }

      const nextNoise: RoutineCheckNoiseState = {
        ...state.noise,
        keptIds: capKeptIds([...state.noise.keptIds, ...suggestion.rules.map((rule) => rule.id)]),
        consecutiveSmallChanges: 0,
        recentChangeRuleIds: [],
        suggestion: null,
      };
      this.db
        .prepare(
          `UPDATE routine_check_state
           SET noise_json=?, updated_at=?
           WHERE routine_id=?`,
        )
        .run(serializeNoiseState(nextNoise), nowIso, id);
      return { changed: true, ruleCount: suggestion.rules.length };
    });
  }

  /**
   * Stops ignoring one noise rule and clears the stored snapshot/fingerprint (while preserving
   * `baselineDone`) so the next check takes a clean single-fetch baseline including that line
   * without firing a spurious wake.
   */
  restoreNoiseRule(routineId: string, ruleId: string, nowIso = new Date().toISOString()): boolean {
    const id = IdSchema.parse(routineId);
    CanonicalTimeSchema.parse(nowIso);
    const trimmedRuleId = ruleId.trim().slice(0, 64);
    if (!trimmedRuleId) return false;
    return transaction(this.db, () => {
      const state = this.get(id);
      if (!state) return false;
      const nextRules = state.noise.rules.filter((rule) => rule.id !== trimmedRuleId);
      if (nextRules.length === state.noise.rules.length) return false;

      const suggestionMatches = state.noise.suggestion?.rules.some(
        (rule) => rule.id === trimmedRuleId,
      );
      const nextNoise: RoutineCheckNoiseState = {
        ...state.noise,
        rules: nextRules,
        keptIds: capKeptIds([...state.noise.keptIds, trimmedRuleId]),
        consecutiveSmallChanges: 0,
        recentChangeRuleIds: [],
        suggestion: suggestionMatches ? null : state.noise.suggestion,
      };
      this.db
        .prepare(
          `UPDATE routine_check_state
           SET fingerprint=NULL, snapshot_text=NULL, noise_json=?, updated_at=?
           WHERE routine_id=?`,
        )
        .run(serializeNoiseState(nextNoise), nowIso, id);
      return true;
    });
  }

  recordOutcome(input: RecordCheckOutcomeInput): {
    state: RoutineCheckStateRecord;
    newlyNotifiedFailure: boolean;
  } {
    const id = IdSchema.parse(input.routineId);
    CanonicalTimeSchema.parse(input.checkedAt);
    if (input.nextCheckAt) CanonicalTimeSchema.parse(input.nextCheckAt);
    if (input.backoffUntil) CanonicalTimeSchema.parse(input.backoffUntil);
    const outcome = RoutineCheckOutcomeSchema.parse(input.outcome);
    const durationMs = Math.max(0, Math.round(input.durationMs));
    const dayKey = input.dayKey ?? localDayKey(Date.parse(input.checkedAt));

    return transaction(this.db, () => {
      const prev = this.get(id);
      const sameConfig = prev?.checkHash === input.checkHash;
      const base = sameConfig ? prev : undefined;
      const failed = outcome === "failed";
      const changed = outcome === "changed";

      const consecutiveFailures = failed ? (base?.consecutiveFailures ?? 0) + 1 : 0;
      const previouslyNotified = Boolean(base?.failureNotifiedAt);
      const newlyNotifiedFailure =
        failed &&
        !previouslyNotified &&
        consecutiveFailures >= ROUTINE_CHECK_FAILURE_NOTICE_THRESHOLD;
      const failureNotifiedAt = failed
        ? (base?.failureNotifiedAt ?? (newlyNotifiedFailure ? input.checkedAt : null))
        : null;
      const failureDismissedAt = failed ? (base?.failureDismissedAt ?? null) : null;

      const fingerprint =
        input.fingerprint !== undefined ? input.fingerprint : (base?.fingerprint ?? null);
      const snapshotText =
        input.snapshotText !== undefined
          ? capSnapshotText(input.snapshotText)
          : (base?.snapshotText ?? null);
      const seenIds =
        input.seenIds !== undefined ? capSeenIds(input.seenIds) : (base?.seenIds ?? []);
      const lastChangedAt = changed ? input.checkedAt : (base?.lastChangedAt ?? null);
      const lastErrorCode = failed ? (input.errorCode?.slice(0, 100) ?? "check_failed") : null;
      const lastErrorMessage = failed ? (input.errorMessage?.slice(0, 300) ?? null) : null;
      const backoffUntil = failed ? (input.backoffUntil ?? null) : null;
      const baseNoise = base?.noise ?? emptyNoiseState();
      const nextNoise = input.noiseUpdate
        ? applyNoiseOutcomeUpdate(baseNoise, input.noiseUpdate)
        : baseNoise;
      const noiseJson = serializeNoiseState(nextNoise);

      this.db
        .prepare(
          `INSERT INTO routine_check_state (
             routine_id, check_hash, fingerprint, snapshot_text, seen_ids_json,
             last_checked_at, last_changed_at, last_outcome, last_error_code, last_error_message,
             consecutive_failures, failure_notified_at, failure_dismissed_at,
             backoff_until, next_check_at, noise_json, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(routine_id) DO UPDATE SET
             check_hash=excluded.check_hash,
             fingerprint=excluded.fingerprint,
             snapshot_text=excluded.snapshot_text,
             seen_ids_json=excluded.seen_ids_json,
             last_checked_at=excluded.last_checked_at,
             last_changed_at=excluded.last_changed_at,
             last_outcome=excluded.last_outcome,
             last_error_code=excluded.last_error_code,
             last_error_message=excluded.last_error_message,
             consecutive_failures=excluded.consecutive_failures,
             failure_notified_at=excluded.failure_notified_at,
             failure_dismissed_at=excluded.failure_dismissed_at,
             backoff_until=excluded.backoff_until,
             next_check_at=excluded.next_check_at,
             noise_json=excluded.noise_json,
             updated_at=excluded.updated_at`,
        )
        .run(
          id,
          input.checkHash,
          fingerprint,
          snapshotText,
          JSON.stringify(seenIds),
          input.checkedAt,
          lastChangedAt,
          outcome,
          lastErrorCode,
          lastErrorMessage,
          consecutiveFailures,
          failureNotifiedAt,
          failureDismissedAt,
          backoffUntil,
          input.nextCheckAt,
          noiseJson,
          input.checkedAt,
        );

      this.db
        .prepare(
          `INSERT INTO routine_check_daily (
             routine_id, day_key, checks, changes, wakes, failures, total_duration_ms
           ) VALUES (?, ?, 1, ?, ?, ?, ?)
           ON CONFLICT(routine_id, day_key) DO UPDATE SET
             checks=checks + 1,
             changes=changes + excluded.changes,
             wakes=wakes + excluded.wakes,
             failures=failures + excluded.failures,
             total_duration_ms=total_duration_ms + excluded.total_duration_ms`,
        )
        .run(id, dayKey, changed ? 1 : 0, input.woke ? 1 : 0, failed ? 1 : 0, durationMs);

      return { state: this.get(id) as RoutineCheckStateRecord, newlyNotifiedFailure };
    });
  }

  /** Earliest next_check_at across enabled, unpaused routines with checks (for standby wake plans). */
  earliestNextCheck(): {
    routineId: string;
    name: string;
    at: string;
    conversationId: string;
  } | null {
    const row = this.db
      .prepare(
        `SELECT r.id, r.name, r.topic_conversation_id AS conversationId,
                COALESCE(s.next_check_at, r.created_at) AS at
         FROM routines r
         JOIN bots b ON b.id=r.bot_id
         LEFT JOIN routine_check_state s ON s.routine_id=r.id
         WHERE r.deleted_at IS NULL AND r.enabled=1 AND r.paused_reason IS NULL
           AND b.archived_at IS NULL AND r.check_json IS NOT NULL
         ORDER BY at ASC, r.id ASC
         LIMIT 1`,
      )
      .get();
    if (!row) return null;
    return {
      routineId: IdSchema.parse(row.id),
      name: String(row.name),
      at: CanonicalTimeSchema.parse(row.at),
      conversationId: IdSchema.parse(row.conversationId),
    };
  }
}
