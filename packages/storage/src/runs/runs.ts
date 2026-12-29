import type { DatabaseSync } from "node:sqlite";
import {
  type Page,
  RUN_INTERRUPTED,
  type Run,
  RunSchema,
  type RunStopCause,
  RunStopCauseSchema,
} from "@pibot/protocol-base";
import { transaction } from "../database/database.ts";
import { readPage } from "../database/paging.ts";
import { markEmptyCancelledWake } from "./empty-wake.ts";
import { RunEventsRepo } from "./run-events.ts";
import { KEPT_QUEUED } from "./run-recovery.ts";

const columns = `id,bot_id AS botId,conversation_id AS conversationId,group_id AS groupId,kind,status,message_id AS messageId,user_message_id AS userMessageId,task_id AS taskId,cycle_id AS cycleId,automatic,parent_run_id AS parentRunId,after_run_id AS afterRunId,ancestry,trigger_key AS triggerKey,session_file AS sessionFile,stop_reason AS stopReason,error_code AS errorCode,created_at AS createdAt,started_at AS startedAt,finished_at AS finishedAt,CASE WHEN origin_channel IS NOT NULL THEN 'channel' ELSE origin END AS origin,origin_channel AS originChannel,origin_device_id AS originDeviceId,origin_label AS originLabel,origin_bot_id AS originBotId,origin_routine_id AS originRoutineId`;
function parse(row: Record<string, unknown>): Run {
  const {
    origin,
    originChannel,
    originDeviceId,
    originLabel,
    originBotId,
    originRoutineId,
    ...rest
  } = row;
  return RunSchema.parse({
    ...rest,
    automatic: row.automatic === 1,
    ancestry: JSON.parse(String(row.ancestry)),
    ...(origin != null ? { origin } : {}),
    ...(originChannel != null ? { originChannel } : {}),
    ...(originDeviceId != null ? { originDeviceId } : {}),
    ...(originLabel != null ? { originLabel } : {}),
    ...(originBotId != null ? { originBotId } : {}),
    ...(originRoutineId != null ? { originRoutineId } : {}),
  });
}
/**
 * Message bubbles only carry streaming/done/error/aborted, while run terminal states are wider
 * (routine bookkeeping also ends runs as cancelled / interrupted / timeout / failed). The reply
 * paths have always written `aborted` for an aborted run and `error` for everything else, so the
 * mapping lives here where the SQL write happens and cannot be skipped by a caller.
 */
function messageStatus(status: string): "done" | "error" | "aborted" {
  if (status === "done") return "done";
  return status === "aborted" || status === "cancelled" || status === "interrupted"
    ? "aborted"
    : "error";
}
export class RunsRepo {
  constructor(private readonly db: DatabaseSync) {}
  /**
   * When each Bot last started a run (chat, group, routine or dispatched work), for Pi's team list.
   * Reads only the runs_bot_queue covering index (bot_id, status, created_at).
   */
  lastRunByBot(): Map<string, string> {
    const rows = this.db
      .prepare("SELECT bot_id AS botId, MAX(created_at) AS at FROM runs GROUP BY bot_id")
      .all() as { botId: string; at: string | null }[];
    return new Map(rows.flatMap((row) => (row.at ? [[row.botId, row.at] as const] : [])));
  }
  /** When each group last had a member run, from the runs_group_queue index. */
  lastRunByGroup(): Map<string, string> {
    const rows = this.db
      .prepare(
        "SELECT group_id AS groupId, MAX(created_at) AS at FROM runs WHERE group_id IS NOT NULL GROUP BY group_id",
      )
      .all() as { groupId: string; at: string | null }[];
    return new Map(rows.flatMap((row) => (row.at ? [[row.groupId, row.at] as const] : [])));
  }
  /**
   * Parked chat approvals outlive their SDK run; multiple cards still represent one task.
   * The IN list repeats the runs_unfinished partial-index predicate verbatim so SQLite uses it
   * (a narrower list scans every historical run on each tray refresh).
   */
  activeCount(): number {
    return Number(
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM (
        SELECT id FROM runs WHERE status IN ('queued','running','waiting') AND status != 'queued'
        UNION
        SELECT run_id FROM approvals WHERE status='pending'
      )`)
        .get()?.n ?? 0,
    );
  }
  /** Keep the host awake for work happening on it. A parked approval or queued run needs no lease. */
  hasLocalGroupWork(): boolean {
    return !!this.db
      .prepare(`
      SELECT 1 FROM runs r WHERE r.status IN ('queued','running','waiting') AND r.status='running'
        AND r.group_id IS NOT NULL AND r.runner_device_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.run_id=r.id AND a.status='pending')
      UNION ALL
      SELECT 1 FROM background_commands b JOIN runs r ON r.id=b.run_id
        JOIN group_workflow_steps s ON s.task_id=r.task_id AND s.status='running'
      WHERE b.status='running' AND b.group_id IS NOT NULL AND r.runner_device_id IS NULL
      LIMIT 1`)
      .get();
  }
  get(id: string): Run | undefined {
    const row = this.db.prepare(`SELECT ${columns} FROM runs WHERE id=?`).get(id);
    return row ? parse(row) : undefined;
  }
  externalRequest(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM runs WHERE id=? AND external_request=1").get(id);
  }
  markExternalRequest(id: string) {
    this.db.prepare("UPDATE runs SET external_request=1 WHERE id=?").run(id);
  }
  runsLocally(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM runs WHERE id=? AND runner_device_id IS NULL").get(id);
  }
  stopCause(id: string): RunStopCause | undefined {
    const row = this.db
      .prepare("SELECT payload FROM run_events WHERE run_id=? AND kind='run.stopped' LIMIT 1")
      .get(id);
    return row
      ? RunStopCauseSchema.safeParse(JSON.parse(String(row.payload)).cause).data
      : undefined;
  }
  trigger(key: string): Run | undefined {
    const row = this.db.prepare(`SELECT ${columns} FROM runs WHERE trigger_key=?`).get(key);
    return row ? parse(row) : undefined;
  }
  hasRunAfter(id: string): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM runs next JOIN runs source ON source.id=?
      WHERE next.bot_id=source.bot_id AND next.conversation_id=source.conversation_id
      AND next.rowid>source.rowid LIMIT 1`)
      .get(id);
  }
  hasNewUserRunAfter(id: string): boolean {
    // rowid preserves insertion order even when two turns share a millisecond.
    return !!this.db
      .prepare(`SELECT 1 FROM runs next JOIN runs source ON source.id=?
      WHERE next.bot_id=source.bot_id AND next.conversation_id=source.conversation_id
      AND next.rowid>source.rowid AND next.automatic=0 LIMIT 1`)
      .get(id);
  }
  /** Whether work started by this run (child tasks or an automatic continuation) is still live. */
  hasActiveChild(id: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM runs WHERE parent_run_id=? AND status IN ('queued','running','stopping') LIMIT 1`,
      )
      .get(id);
  }
  /** Whether the program is running members of this group on its own (plan steps, hand-offs). */
  hasActiveAutomatic(groupId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM runs WHERE group_id=? AND automatic=1 AND status IN ('queued','running','waiting','stopping') LIMIT 1`,
      )
      .get(groupId);
  }
  /** A solo decision lasts through queued continuations and live background processes. */
  hasActiveForCycle(groupId: string, cycleId: string): boolean {
    return !!this.db
      .prepare(`WITH RECURSIVE cycle_runs(id) AS (
      SELECT id FROM runs WHERE group_id=? AND cycle_id=?
      UNION SELECT child.id FROM runs child JOIN cycle_runs parent ON child.parent_run_id=parent.id
    ) SELECT 1 FROM runs r JOIN cycle_runs c ON c.id=r.id WHERE
      (r.status IN ('queued','running','waiting','stopping') OR EXISTS (
        SELECT 1 FROM background_commands b WHERE b.run_id=r.id AND b.status='running'
      )) LIMIT 1`)
      .get(groupId, cycleId);
  }
  /** Whether another admitted run of this group task (e.g. its continuation) is still live. */
  hasActiveForTask(taskId: string, exceptId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM runs WHERE task_id=? AND id<>? AND status IN ('queued','running','waiting','stopping') LIMIT 1`,
      )
      .get(taskId, exceptId);
  }
  /** Runs started by this run (execution children, continuations, member replies), bounded. */
  childIds(id: string, limit = 50): string[] {
    return this.db
      .prepare("SELECT id FROM runs WHERE parent_run_id=? ORDER BY rowid LIMIT ?")
      .all(id, Math.min(Math.max(limit, 1), 200))
      .map((row) => String(row.id));
  }
  backgroundChild(id: string): Run | undefined {
    const row = this.db
      .prepare(`SELECT ${columns} FROM runs WHERE (parent_run_id=? OR id IN (
        SELECT c.run_id FROM background_completion_runs c JOIN background_commands b ON b.id=c.job_id WHERE b.run_id=?))
      AND trigger_key LIKE 'background_finished:%' ORDER BY rowid DESC LIMIT 1`)
      .get(id, id);
    return row ? parse(row) : undefined;
  }
  /** Latest run of a member on a group task, preferring any live run ahead of settled runs. */
  latestForTask(taskId: string, groupId: string, botId: string): Run | undefined {
    const row = this.db
      .prepare(
        `SELECT ${columns} FROM runs WHERE task_id=? AND group_id=? AND bot_id=?
         ORDER BY (status='running') DESC,(status='queued') DESC,(status='waiting') DESC,(status='stopping') DESC,
         created_at DESC,rowid DESC LIMIT 1`,
      )
      .get(taskId, groupId, botId);
    return row ? parse(row) : undefined;
  }
  /** Every run admitted for one group task (its turns, wakes and continuations), bounded. */
  taskRunIds(taskId: string, limit = 50): string[] {
    return this.db
      .prepare("SELECT id FROM runs WHERE task_id=? ORDER BY created_at,id LIMIT ?")
      .all(taskId, Math.min(Math.max(limit, 1), 200))
      .map((row) => String(row.id));
  }
  userReply(groupId: string, messageId: string, botId: string) {
    const row = this.db
      .prepare(
        `SELECT ${columns} FROM runs WHERE group_id=? AND user_message_id=? AND bot_id=? AND kind='chat' AND automatic=0 ORDER BY created_at,id LIMIT 1`,
      )
      .get(groupId, messageId, botId);
    return row ? parse(row) : undefined;
  }
  create(
    input: Omit<
      Run,
      | "status"
      | "createdAt"
      | "startedAt"
      | "finishedAt"
      | "sessionFile"
      | "stopReason"
      | "errorCode"
    >,
  ): Run {
    const v = RunSchema.parse({
      ...input,
      status: "queued",
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      sessionFile: null,
      stopReason: null,
      errorCode: null,
    });
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO runs(id,bot_id,conversation_id,group_id,kind,status,message_id,user_message_id,task_id,cycle_id,automatic,parent_run_id,after_run_id,ancestry,trigger_key,created_at,origin,origin_device_id,origin_label,origin_bot_id,origin_routine_id,origin_channel) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          v.id,
          v.botId,
          v.conversationId,
          v.groupId,
          v.kind,
          v.status,
          v.messageId,
          v.userMessageId,
          v.taskId,
          v.cycleId,
          Number(v.automatic),
          v.parentRunId,
          v.afterRunId,
          JSON.stringify(v.ancestry),
          v.triggerKey,
          v.createdAt,
          v.origin === "channel" ? "webhook" : (v.origin ?? null),
          v.origin === "channel" ? null : (v.originDeviceId ?? null),
          v.originLabel ?? null,
          v.origin === "channel" ? null : (v.originBotId ?? null),
          v.origin === "channel" ? null : (v.originRoutineId ?? null),
          v.origin === "channel" ? (v.originChannel ?? "unknown") : null,
        );
      new RunEventsRepo(this.db).append({
        runId: v.id,
        conversationId: v.conversationId,
        kind: "run.created",
        at: v.createdAt,
        payload: { status: v.status, runKind: v.kind, automatic: v.automatic },
      });
    });
    return v;
  }
  // A new user turn can carry a result as reference or reuse a budget on resume.
  // An automatic batch, however, belongs to every source even with just one parent. A run that
  // went on after a pause is the same task as the part before it, with what that part started.
  // Work handed to another Bot or a group goes with the run that handed it over.
  userStopTree(roots: readonly string[]) {
    const rows = this.db
      .prepare(`WITH RECURSIVE tree(id) AS (
        SELECT value FROM json_each(?)
        UNION SELECT x.resumed_from FROM tree t JOIN run_recovery x ON x.run_id=t.id
          WHERE x.resumed_from IS NOT NULL
        UNION SELECT p.resumed_run_id FROM tree t JOIN runs r ON r.id=t.id
          JOIN approvals a ON a.bot_id=r.bot_id AND a.created_at>=r.created_at AND a.run_id=r.id
          JOIN chat_approval_pauses p ON p.approval_id=a.id WHERE p.resumed_run_id IS NOT NULL
        UNION SELECT r.id FROM tree t JOIN runs r ON r.parent_run_id=t.id
          WHERE r.automatic=1
        UNION SELECT r.id FROM tree t JOIN run_recovery x ON x.root_run_id=t.id
          JOIN runs r ON r.id=x.run_id WHERE x.resumed_from IS NULL AND r.automatic=1
        UNION SELECT r.id FROM tree t JOIN background_commands b ON b.run_id=t.id
          JOIN background_completion_runs c ON c.job_id=b.id JOIN runs r ON r.id=c.run_id
          WHERE r.automatic=1 AND r.trigger_key GLOB 'background_finished:*'
        UNION SELECT c.to_run_id FROM tree t JOIN bot_messages c ON c.from_run_id=t.id
          WHERE c.to_run_id IS NOT NULL
        UNION SELECT d.target_run_id FROM tree t JOIN pi_dispatches d ON d.pi_run_id=t.id
          WHERE d.target_run_id IS NOT NULL
      ) SELECT id FROM tree`)
      .all(JSON.stringify(roots));
    return new Set(rows.map((row) => String(row.id)));
  }

  /** Sub-tasks of a topic that the person stopped, newest first: they no longer report by themselves. */
  stoppedSubTasks(botId: string, conversationId: string) {
    return this.db
      .prepare(`SELECT r.id AS runId,t.title,r.finished_at AS finishedAt FROM task_instances t
        JOIN runs r ON r.id=t.run_id
        WHERE t.bot_id=? AND t.source_conversation_id=? AND t.deleted_at IS NULL
          AND r.status='aborted' AND r.stop_reason='user_stopped'
        ORDER BY t.created_at DESC,t.id DESC LIMIT 5`)
      .all(botId, conversationId)
      .map((row) => ({
        runId: String(row.runId),
        title: String(row.title),
        finishedAt: row.finishedAt === null ? null : String(row.finishedAt),
      }));
  }

  /**
   * What a group's stop reaches: its open runs and sub-tasks, runs paused at an approval that is
   * still open, and finished runs whose command has ended and is about to wake them (`pending`).
   * A command still running for a finished run stays.
   */
  groupStopRoots(groupId: string, conversationId: string, pending: readonly string[]) {
    return this.db
      .prepare(`WITH topics AS (
        SELECT id FROM conversations WHERE group_id=? AND (id=? OR thread_of=?)
      )
      SELECT id FROM runs WHERE group_id=? AND conversation_id IN topics
        AND status IN ('queued','running','waiting')
      UNION SELECT run_id FROM task_instances
        WHERE source_conversation_id IN topics AND run_id IS NOT NULL
        AND status IN ('queued','running','stopping')
      UNION SELECT r.id FROM approvals a JOIN chat_approval_pauses p ON p.approval_id=a.id
        JOIN runs r ON r.id=a.run_id
        LEFT JOIN task_instances t ON t.internal_conversation_id=r.conversation_id
        WHERE a.status='pending' AND p.consumed=0 AND p.resumed_run_id IS NULL AND r.group_id=?
          AND COALESCE(t.source_conversation_id,r.conversation_id) IN topics
      UNION SELECT b.run_id FROM background_commands b
        LEFT JOIN task_instances t ON t.internal_conversation_id=b.conversation_id
        WHERE b.group_id=? AND b.id IN (SELECT value FROM json_each(?))
          AND COALESCE(t.source_conversation_id,b.conversation_id) IN topics`)
      .all(
        groupId,
        conversationId,
        conversationId,
        groupId,
        groupId,
        groupId,
        JSON.stringify(pending),
      )
      .map((row) => String(row.id));
  }

  start(id: string): boolean {
    return transaction(this.db, () => {
      const at = new Date().toISOString();
      const changed =
        this.db
          .prepare(
            "UPDATE runs SET status='running',started_at=COALESCE(started_at,?) WHERE id=? AND status='queued' AND stop_reason IS NOT 'user_stopped'",
          )
          .run(at, id).changes > 0;
      const run = changed ? this.get(id) : undefined;
      if (run)
        new RunEventsRepo(this.db).append({
          runId: run.id,
          conversationId: run.conversationId,
          kind: "run.started",
          at,
          payload: { status: "running" },
        });
      return changed;
    });
  }
  setRunnerDevice(id: string, deviceId: string | null): boolean {
    return (
      this.db
        .prepare(
          "UPDATE runs SET runner_device_id=? WHERE id=? AND status='running' AND runner_device_id IS NOT ?",
        )
        .run(deviceId, id, deviceId).changes > 0
    );
  }
  session(id: string, file: string) {
    this.db.prepare("UPDATE runs SET session_file=? WHERE id=? AND status='running'").run(file, id);
  }
  reply(id: string, messageId: string): boolean {
    return (
      this.db
        .prepare(`UPDATE runs SET message_id=? WHERE id=? AND status='running'
      AND EXISTS (SELECT 1 FROM messages m WHERE m.id=? AND m.run_id=runs.id
        AND m.bot_id=runs.bot_id AND m.conversation_id=runs.conversation_id
        AND m.role='assistant' AND m.status='streaming')`)
        .run(messageId, id, messageId).changes > 0
    );
  }
  /** Those not ended yet, read without parsing: one damaged row must not keep a stop from the rest. */
  openAmong(ids: readonly string[]) {
    return this.db
      .prepare(
        "SELECT id FROM runs WHERE id IN (SELECT value FROM json_each(?)) AND finished_at IS NULL",
      )
      .all(JSON.stringify(ids))
      .map((row) => String(row.id));
  }
  /**
   * Ended within the last moments and not gone on with since: a stop naming it was meant for work
   * the person still saw going.
   */
  justEnded(id: string, withinMs = 2000) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM runs WHERE id=? AND finished_at>=?
          AND NOT EXISTS (SELECT 1 FROM run_recovery WHERE resumed_from=runs.id)`,
      )
      .get(id, new Date(Date.now() - withinMs).toISOString());
  }
  /**
   * Of `ids`, those that belong to what the person began after `root` had ended: a run that goes
   * on with it, or one of `asked`, and whatever these started. An answered card is still the
   * same task.
   */
  begunAfter(root: string, ids: readonly string[], asked: readonly string[] = []) {
    return this.db
      .prepare(
        `WITH RECURSIVE same(id) AS (
          SELECT ? UNION SELECT x.resumed_from FROM same s JOIN run_recovery x ON x.run_id=s.id
            WHERE x.resumed_from IS NOT NULL
        ), up(id,at) AS (
          SELECT value,value FROM json_each(?)
          UNION SELECT up.id,r.parent_run_id FROM up JOIN runs r ON r.id=up.at
            WHERE r.parent_run_id IS NOT NULL AND up.at NOT IN (SELECT id FROM same)
        ) SELECT DISTINCT up.id FROM up LEFT JOIN run_recovery x ON x.run_id=up.at
          WHERE up.at NOT IN (SELECT id FROM same) AND (up.at IN (SELECT value FROM json_each(?))
            OR (x.resumed_from IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM chat_approval_pauses WHERE resumed_run_id=up.at)))`,
      )
      .all(root, JSON.stringify(ids), JSON.stringify(asked))
      .map((row) => String(row.id));
  }
  /**
   * Upwards what `userStopTree` follows downwards: whom to stop so that the whole task of this run
   * ends, also what it does for another Bot or as an external agent. First the topmost run, over
   * already if it only waits for its sub-tasks, then the topmost one still going on. What the
   * person began anew (a retry, or going on with it after its end) works for nobody above it.
   */
  taskToStop(runId: string, stopAtDispatch = false): string[] {
    const above = this.db.prepare(`SELECT r.finished_at AS finishedAt, CASE
        WHEN ? AND EXISTS (SELECT 1 FROM pi_dispatches WHERE target_run_id=r.id) THEN NULL
        WHEN coalesce(r.trigger_key,'') GLOB 'chat-model-recovery:*'
          OR coalesce(r.trigger_key,'') GLOB 'group-task-retry:*' THEN NULL
        WHEN x.resumed_from IS NOT NULL THEN
          (SELECT x.resumed_from FROM chat_approval_pauses WHERE resumed_run_id=r.id)
        ELSE coalesce(CASE WHEN r.automatic=1 THEN r.parent_run_id END,
          (SELECT from_run_id FROM bot_messages WHERE id=json_extract(m.usage,'$.botContact.contactId')),
          json_extract(m.usage,'$.delegatedBy'),
          (SELECT pi_run_id FROM pi_dispatches WHERE target_run_id=r.id),
          CASE WHEN r.automatic=1 THEN x.root_run_id END) END AS above
      FROM runs r LEFT JOIN run_recovery x ON x.run_id=r.id
      LEFT JOIN messages m ON m.id=r.user_message_id AND m.role='user' AND json_valid(m.usage)
      WHERE r.id=?`);
    let top = runId;
    let goingOn = runId;
    const seen = new Set<string>();
    for (let id: unknown = runId; typeof id === "string" && !seen.has(id) && seen.size < 64; ) {
      seen.add(id);
      const row = above.get(Number(stopAtDispatch), id);
      if (row) top = id;
      if (row && !row.finishedAt) goingOn = id;
      id = row?.above;
    }
    return [...new Set([top, goingOn])];
  }
  /** The person went on with it after it had ended. */
  continued(id: string) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM run_recovery WHERE resumed_from=?
          AND NOT EXISTS (SELECT 1 FROM chat_approval_pauses WHERE resumed_run_id=run_id)`,
      )
      .get(id);
  }
  /** Those that began a chain of their own, whose summary may still be waiting for its turn. */
  chainsAmong(ids: readonly string[]) {
    return this.db
      .prepare(
        "SELECT id FROM runs WHERE id IN (SELECT value FROM json_each(?)) AND parent_run_id IS NULL",
      )
      .all(JSON.stringify(ids))
      .map((row) => String(row.id));
  }
  /** Only the explicit user RPC records intent; shutdown/budget cancellation stays distinct. */
  requestUserStop(id: string): boolean {
    return (
      Number(
        this.db
          .prepare(
            "UPDATE runs SET stop_reason='user_stopped' WHERE id=? AND status IN ('queued','running','waiting') AND COALESCE(stop_reason,'')<>'user_stopped'",
          )
          .run(id).changes,
      ) > 0
    );
  }
  /** The first stop owns the receipt even if a drain or restart later tries to stop it again. */
  recordStop(id: string, cause: RunStopCause) {
    return transaction(this.db, () => {
      if (
        this.db
          .prepare("SELECT 1 FROM run_events WHERE run_id=? AND kind='run.stopped' LIMIT 1")
          .get(id)
      )
        return false;
      const run = this.get(id);
      if (!run) return false;
      new RunEventsRepo(this.db).append({
        runId: id,
        conversationId: run.conversationId,
        kind: "run.stopped",
        payload: { cause },
      });
      return true;
    });
  }
  finish(
    id: string,
    status: "done" | "error" | "aborted",
    stopReason: string,
    errorCode: string | null = null,
  ) {
    transaction(this.db, () => {
      // Whatever a stopped run still runs into, it ended because the person stopped it.
      if (this.get(id)?.stopReason === "user_stopped") {
        status = "aborted";
        stopReason = "user_stopped";
        errorCode = "aborted";
      }
      const at = new Date().toISOString();
      const changed = this.db
        .prepare(
          "UPDATE runs SET status=?,stop_reason=?,error_code=?,finished_at=? WHERE id=? AND status IN ('queued','running','waiting')",
        )
        .run(status, stopReason, errorCode, at, id).changes;
      // The run and its assistant bubble end in the same write. Paths with a reply
      // object have already ended their messages, so this hits only cancellations and bookkeeping
      // failures that end a run without one; `done` never leaves a streaming bubble behind.
      let messageChanged = 0;
      if (status !== "done") {
        const message = messageStatus(status);
        messageChanged = Number(
          this.db
            .prepare(
              `UPDATE messages SET status=?,error_code=?,usage=json_set(COALESCE(usage,'{}'),'$.stopReason',?)
          WHERE id=(SELECT message_id FROM runs WHERE id=?) AND status='streaming'`,
            )
            .run(message, errorCode ?? message, stopReason, id).changes,
        );
      }
      const run = changed ? this.get(id) : undefined;
      if (run)
        new RunEventsRepo(this.db).append({
          runId: run.id,
          conversationId: run.conversationId,
          kind: "run.finished",
          at,
          payload: { status, stopReason, errorCode },
        });
      if (run && status === "aborted") messageChanged += markEmptyCancelledWake(this.db, id);
      if (run && messageChanged) this.appendMessageFinalized(run, at);
    });
  }
  /**
   * Reclaims a row that is still queued but never reached the in-memory queue. The caller owns the
   * transaction, because the same step may also settle the message the run was created with.
   */
  abandonQueued(id: string, reason: string): boolean {
    return transaction(this.db, () => {
      const at = new Date().toISOString();
      const changed =
        this.db
          .prepare(
            "UPDATE runs SET status='aborted',stop_reason=?,error_code='aborted',finished_at=? WHERE id=? AND status='queued'",
          )
          .run(reason, at, id).changes > 0;
      if (!changed) return false;
      const messageChanged = this.db
        .prepare(
          "UPDATE messages SET status='aborted',error_code='aborted',usage=json_set(COALESCE(usage,'{}'),'$.stopReason','aborted') WHERE run_id=? AND status='streaming'",
        )
        .run(id).changes;
      const run = this.get(id);
      if (run) {
        const cause = RunStopCauseSchema.safeParse({ code: reason });
        this.recordStop(run.id, cause.success ? cause.data : { code: "cancelled" });
        new RunEventsRepo(this.db).append({
          runId: run.id,
          conversationId: run.conversationId,
          kind: "run.finished",
          at,
          payload: { status: "aborted", stopReason: reason, errorCode: "aborted" },
        });
      }
      if (run && messageChanged) this.appendMessageFinalized(run, at);
      if (run) new RunEventsRepo(this.db).sealTerminal(run.id);
      return true;
    });
  }
  list(scope: { botId?: string; groupId?: string; conversationId?: string }, page: Page = {}) {
    const filters: [string, string][] = [];
    if (scope.botId) filters.push(["bot_id", scope.botId]);
    if (scope.groupId) filters.push(["group_id", scope.groupId]);
    if (scope.conversationId) filters.push(["conversation_id", scope.conversationId]);
    return readPage(this.db, "runs", columns, "created_at", page, filters).map(parse);
  }
  /**
   * Startup: settles what an earlier process left. A started run is `aborted` with stop reason
   * `interrupted`: it may have had side effects before its last checkpoint, so it is
   * never replayed, only resumed when the user asks (`runs.resume`). A queued run never started;
   * a queued private-chat workflow or a group event with a durable launch can be republished
   * under its original run ID. Other queued runs end with `restart`. Returns interrupted runs.
   */
  recover(): { id: string; botId: string; conversationId: string }[] {
    return transaction(this.db, () => {
      // Stop may have committed just before the previous process ended. Such a run is over: it
      // neither starts nor is offered to be continued as if something had interrupted it.
      for (const row of this.db
        .prepare(
          "SELECT id,status FROM runs WHERE status IN ('queued','running','waiting') AND kind<>'routine' AND stop_reason='user_stopped'",
        )
        .all()) {
        const id = String(row.id);
        this.recordStop(id, { code: "user_stopped" });
        if (row.status === "queued") this.abandonQueued(id, "user_stopped");
        else this.finish(id, "aborted", "user_stopped", "aborted");
      }
      const now = new Date().toISOString();
      const started = "status IN ('running','waiting') AND kind<>'routine'";
      const queued = `status='queued' AND kind<>'routine'
        AND NOT EXISTS (SELECT 1 FROM group_events e WHERE e.run_id=runs.id AND e.launch_json IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM run_recovery x
        JOIN runs r ON r.id=x.run_id WHERE x.run_id=runs.id AND ${KEPT_QUEUED})`;
      const interrupted = this.db
        .prepare(
          `SELECT id,bot_id AS botId,conversation_id AS conversationId FROM runs WHERE ${started}`,
        )
        .all()
        .map((row) => ({
          id: String(row.id),
          botId: String(row.botId),
          conversationId: String(row.conversationId),
        }));
      const restarted = this.db
        .prepare(
          `SELECT id,bot_id AS botId,conversation_id AS conversationId FROM runs WHERE ${queued}`,
        )
        .all()
        .map((row) => ({
          id: String(row.id),
          botId: String(row.botId),
          conversationId: String(row.conversationId),
        }));
      // The bubble keeps the plain stopped look; `usage.stopReason` tells the UI it can resume.
      this.db
        .prepare(
          `UPDATE messages SET status='aborted',error_code='aborted',usage=json_set(COALESCE(usage,'{}'),'$.stopReason','${RUN_INTERRUPTED}') WHERE id IN (SELECT message_id FROM runs WHERE ${started})`,
        )
        .run();
      this.db
        .prepare(
          "UPDATE messages SET status='aborted',error_code='aborted',usage=json_set(COALESCE(usage,'{}'),'$.stopReason','aborted') WHERE id IN (SELECT message_id FROM runs WHERE " +
            queued +
            ")",
        )
        .run();
      // Losing one run does not cancel the task; the user can resume or retry its thread.
      this.db
        .prepare(
          `UPDATE runs SET status='aborted',stop_reason='${RUN_INTERRUPTED}',error_code='aborted',finished_at=? WHERE ${started}`,
        )
        .run(now);
      const events = new RunEventsRepo(this.db);
      for (const run of interrupted) {
        this.recordStop(run.id, { code: "restart" });
        events.append({
          runId: run.id,
          conversationId: run.conversationId,
          kind: "run.finished",
          at: now,
          payload: { status: "aborted", stopReason: RUN_INTERRUPTED, errorCode: "aborted" },
        });
      }
      this.db
        .prepare(
          `UPDATE runs SET status='aborted',stop_reason='restart',error_code='aborted',finished_at=? WHERE ${queued}`,
        )
        .run(now);
      for (const run of restarted) {
        this.recordStop(run.id, { code: "restart" });
        events.append({
          runId: run.id,
          conversationId: run.conversationId,
          kind: "run.finished",
          at: now,
          payload: { status: "aborted", stopReason: "restart", errorCode: "aborted" },
        });
        this.appendMessageFinalized(this.get(run.id) as Run, now);
      }
      for (const run of interrupted) this.appendMessageFinalized(this.get(run.id) as Run, now);
      return interrupted;
    });
  }
  /**
   * Shutdown (quit, update, system stop): runs this process was executing end `aborted` through
   * the normal stop path; they were not stopped by the user, so they get the same `interrupted`
   * mark a crash leaves and can be continued with `runs.resume`. Routine runs keep their
   * own resume path. Returns the runs it marked.
   */
  markInterrupted(ids: readonly string[]): { id: string; botId: string; conversationId: string }[] {
    if (!ids.length) return [];
    return transaction(this.db, () => {
      const marked: { id: string; botId: string; conversationId: string }[] = [];
      const select = this.db.prepare(
        "SELECT id,bot_id AS botId,conversation_id AS conversationId,message_id AS messageId FROM runs WHERE id=? AND status='aborted' AND stop_reason IS NOT 'user_stopped' AND kind<>'routine'",
      );
      const run = this.db.prepare(`UPDATE runs SET stop_reason='${RUN_INTERRUPTED}' WHERE id=?`);
      const message = this.db.prepare(
        `UPDATE messages SET usage=json_set(COALESCE(usage,'{}'),'$.stopReason','${RUN_INTERRUPTED}') WHERE id=? AND status='aborted'`,
      );
      for (const id of ids) {
        const row = select.get(id);
        if (!row) continue;
        run.run(id);
        message.run(String(row.messageId));
        new RunEventsRepo(this.db).append({
          runId: id,
          conversationId: String(row.conversationId),
          kind: "run.interrupted",
          payload: { status: "aborted", stopReason: RUN_INTERRUPTED },
        });
        marked.push({ id, botId: String(row.botId), conversationId: String(row.conversationId) });
      }
      return marked;
    });
  }

  private appendMessageFinalized(run: Run, at: string) {
    // Recovery settles the run's reply, even when attachment pages were inserted after it.
    const message = this.db
      .prepare(`SELECT id,role,content,status,error_code AS errorCode,
        length(CAST(content AS BLOB)) AS contentLength FROM messages
        WHERE run_id=? AND status<>'streaming'
        AND json_extract(usage,'$.attachmentContinuationOf') IS NULL
        ORDER BY id=? DESC, rowid DESC LIMIT 1`)
      .get(run.id, run.messageId);
    if (!message) return;
    new RunEventsRepo(this.db).append({
      runId: run.id,
      conversationId: run.conversationId,
      kind: "message.finalized",
      at,
      payload: {
        messageId: String(message.id),
        role: String(message.role),
        status: String(message.status),
        content: String(message.content),
        contentLength: Number(message.contentLength),
        errorCode: message.errorCode === null ? null : String(message.errorCode),
      },
    });
  }
}
