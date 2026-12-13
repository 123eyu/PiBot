import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "@pibot/observability";
import type { KernelEventPayloads } from "@pibot/protocol-base";
import { pendingQuestionsForRuns } from "@pibot/storage";

export interface StallWatchOptions {
  /** Scan interval; defaults to 5 s. */
  intervalMs?: number;
  /** Idle threshold for a running/waiting run with nothing pending; defaults to 60 s. */
  runThresholdMs?: number;
  /** Threshold for a running workflow step whose execution run is terminal/missing; defaults to 45 s. */
  workflowStepThresholdMs?: number;
}

export type BrainStallEvent =
  | {
      module: "stall-watchdog";
      event: "stall_detected";
      kind: "run_idle_no_pending";
      runId: string;
      botId: string;
      groupId?: string;
      taskId?: string;
      runKind: string;
      status: string;
      stalledMs: number;
      pending: {
        approval: false;
        question: false;
        background: false;
        foreground: false;
        childRun: false;
        subTask: false;
        activeTool: false;
        unattendedWait: false;
      };
    }
  | {
      module: "stall-watchdog";
      event: "stall_detected";
      kind: "workflow_step_stalled";
      workflowRunId: string;
      stepId: string;
      groupId: string;
      botId: string;
      taskId?: string;
      runId?: string;
      executionRunStatus: string;
      stalledMs: number;
      pending: {
        question: false;
        background: false;
        activeTaskRun: false;
        childRun: false;
        approval: false;
        continuation: false;
        workspaceMerge: false;
      };
    };

export interface StallWatchHandle {
  noteEvent(method: string, payload: unknown): void;
  noteActivity(runId: string): void;
  scan(): void;
  stop(): void;
}

interface ActiveRunRow {
  id: string;
  botId: string;
  groupId: string | null;
  taskId: string | null;
  kind: string;
  status: string;
  createdAt: string;
  startedAt: string | null;
}

interface RunningWorkflowStepRow {
  workflowRunId: string;
  stepId: string;
  taskId: string | null;
  executionRunId: string | null;
  ownerBotId: string;
  updatedAt: string;
  groupId: string;
}

const DEFAULT_INTERVAL_MS = 5_000;
const DEFAULT_RUN_THRESHOLD_MS = 60_000;
const DEFAULT_WORKFLOW_STEP_THRESHOLD_MS = 45_000;
const MAX_SCAN_ROWS = 100;
const ACTIVE_RUN_STATUSES = new Set(["queued", "running", "waiting", "stopping"]);

function parseIsoMs(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function payloadRunId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  return typeof record.runId === "string" && record.runId ? record.runId : undefined;
}

/**
 * Dev/test watchdog that flags runs and workflow steps stuck in an active state with no pending
 * approval, user question, background/foreground work, child task or recent progress. Logs only
 * structured identifiers, durations and boolean flags — never message content, prompts or secrets.
 */
export function createStallWatchdog(deps: {
  db: DatabaseSync;
  logger: Pick<Logger, "warn">;
  hasActiveForeground(runId: string): boolean;
  onStall?(event: BrainStallEvent): void;
  options?: StallWatchOptions;
  now?: () => number;
}): StallWatchHandle {
  const intervalMs = Math.max(250, deps.options?.intervalMs ?? DEFAULT_INTERVAL_MS);
  const runThresholdMs = Math.max(1_000, deps.options?.runThresholdMs ?? DEFAULT_RUN_THRESHOLD_MS);
  const workflowStepThresholdMs = Math.max(
    1_000,
    deps.options?.workflowStepThresholdMs ?? DEFAULT_WORKFLOW_STEP_THRESHOLD_MS,
  );
  const now = deps.now ?? (() => Date.now());

  const lastActivityAt = new Map<string, number>();
  const activeTools = new Map<string, Set<string>>();
  const reportedRuns = new Set<string>();
  const reportedSteps = new Set<string>();
  let stopped = false;

  const markActivity = (runId: string) => {
    if (stopped || !runId) return;
    lastActivityAt.set(runId, now());
    reportedRuns.delete(runId);
  };

  const clearRun = (runId: string) => {
    lastActivityAt.delete(runId);
    activeTools.delete(runId);
    reportedRuns.delete(runId);
  };

  const latestRunEventMs = (runId: string): number => {
    const row = deps.db
      .prepare("SELECT at FROM run_events WHERE run_id = ? ORDER BY seq DESC LIMIT 1")
      .get(runId) as { at?: string } | undefined;
    return parseIsoMs(row?.at);
  };

  const hasPendingApproval = (runId: string): boolean =>
    !!deps.db
      .prepare("SELECT 1 FROM approvals WHERE run_id = ? AND status = 'pending' LIMIT 1")
      .get(runId);

  const hasPendingQuestion = (runId: string): boolean => {
    if (pendingQuestionsForRuns(deps.db, [runId]).length > 0) return true;
    return !!deps.db
      .prepare(
        `SELECT 1 FROM messages
         WHERE run_id = ? AND role = 'assistant'
           AND json_extract(usage, '$.executionPause.reason') = 'needs_user'
           AND json_extract(usage, '$.executionPause.answer') IS NULL
         LIMIT 1`,
      )
      .get(runId);
  };

  const hasRunningBackground = (runId: string): boolean =>
    !!deps.db
      .prepare("SELECT 1 FROM background_commands WHERE run_id = ? AND status = 'running' LIMIT 1")
      .get(runId);

  const hasActiveChildRun = (runId: string): boolean =>
    !!deps.db
      .prepare(
        `SELECT 1 FROM runs
         WHERE parent_run_id = ? AND status IN ('queued','running','waiting','stopping')
         LIMIT 1`,
      )
      .get(runId);

  const hasActiveSubTask = (run: ActiveRunRow): boolean => {
    if (
      deps.db
        .prepare(
          `SELECT 1 FROM task_instances
           WHERE parent_run_id = ? AND status IN ('queued','running','stopping')
           LIMIT 1`,
        )
        .get(run.id)
    )
      return true;
    if (!run.taskId) return false;
    return !!deps.db
      .prepare(
        `SELECT 1 FROM runs
         WHERE task_id = ? AND id != ? AND status IN ('queued','running','waiting','stopping')
         LIMIT 1`,
      )
      .get(run.taskId, run.id);
  };

  const hasUnattendedWait = (runId: string): boolean =>
    !!deps.db
      .prepare(
        `SELECT 1 FROM unattended_runs
         WHERE run_id = ? AND status IN ('waiting','scheduled')
         LIMIT 1`,
      )
      .get(runId);

  const emitStall = (event: BrainStallEvent) => {
    deps.logger.warn(JSON.stringify(event));
    deps.onStall?.(event);
  };

  const scanRuns = (currentNow: number) => {
    // Repeat the runs_unfinished partial-index predicate verbatim so SQLite uses the index.
    const rows = deps.db
      .prepare(
        `SELECT id, bot_id AS botId, group_id AS groupId, task_id AS taskId,
                kind, status, created_at AS createdAt, started_at AS startedAt
         FROM runs
         WHERE status IN ('queued','running','waiting') AND status != 'queued'
         LIMIT ?`,
      )
      .all(MAX_SCAN_ROWS) as unknown as ActiveRunRow[];

    const activeIds = new Set(rows.map((row) => row.id));
    for (const id of reportedRuns) if (!activeIds.has(id)) reportedRuns.delete(id);
    for (const id of lastActivityAt.keys()) if (!activeIds.has(id)) lastActivityAt.delete(id);
    for (const id of activeTools.keys()) if (!activeIds.has(id)) activeTools.delete(id);

    for (const run of rows) {
      const lastAt = Math.max(
        lastActivityAt.get(run.id) ?? 0,
        latestRunEventMs(run.id),
        parseIsoMs(run.startedAt),
        parseIsoMs(run.createdAt),
      );
      if (lastAt <= 0) continue;
      const stalledMs = currentNow - lastAt;
      if (stalledMs < runThresholdMs) {
        reportedRuns.delete(run.id);
        continue;
      }
      const pendingApproval = hasPendingApproval(run.id);
      const pendingQuestion = hasPendingQuestion(run.id);
      const runningBackground = hasRunningBackground(run.id);
      const activeForeground = deps.hasActiveForeground(run.id);
      const activeChild = hasActiveChildRun(run.id);
      const activeSubTask = hasActiveSubTask(run);
      const activeTool = (activeTools.get(run.id)?.size ?? 0) > 0;
      const unattendedWait = hasUnattendedWait(run.id);
      if (
        pendingApproval ||
        pendingQuestion ||
        runningBackground ||
        activeForeground ||
        activeChild ||
        activeSubTask ||
        activeTool ||
        unattendedWait
      ) {
        reportedRuns.delete(run.id);
        continue;
      }
      if (reportedRuns.has(run.id)) continue;
      reportedRuns.add(run.id);
      emitStall({
        module: "stall-watchdog",
        event: "stall_detected",
        kind: "run_idle_no_pending",
        runId: run.id,
        botId: run.botId,
        ...(run.groupId ? { groupId: run.groupId } : {}),
        ...(run.taskId ? { taskId: run.taskId } : {}),
        runKind: run.kind,
        status: run.status,
        stalledMs: Math.round(stalledMs),
        pending: {
          approval: false,
          question: false,
          background: false,
          foreground: false,
          childRun: false,
          subTask: false,
          activeTool: false,
          unattendedWait: false,
        },
      });
    }
  };

  const scanWorkflowSteps = (currentNow: number) => {
    const steps = deps.db
      .prepare(
        `SELECT s.workflow_run_id AS workflowRunId, s.step_id AS stepId, s.task_id AS taskId,
                s.execution_run_id AS executionRunId, s.owner_bot_id AS ownerBotId,
                s.updated_at AS updatedAt, w.group_id AS groupId
         FROM group_workflow_steps s
         JOIN group_workflow_runs w ON w.id = s.workflow_run_id
         WHERE s.status = 'running' AND w.status IN ('running', 'waiting')
         LIMIT ?`,
      )
      .all(MAX_SCAN_ROWS) as unknown as RunningWorkflowStepRow[];

    const activeStepKeys = new Set(steps.map((step) => `${step.workflowRunId}:${step.stepId}`));
    for (const key of reportedSteps) if (!activeStepKeys.has(key)) reportedSteps.delete(key);

    for (const step of steps) {
      const stepKey = `${step.workflowRunId}:${step.stepId}`;
      const execRun = step.executionRunId
        ? (deps.db
            .prepare("SELECT id, status, finished_at AS finishedAt FROM runs WHERE id = ?")
            .get(step.executionRunId) as
            | { id: string; status: string; finishedAt: string | null }
            | undefined)
        : undefined;
      if (execRun && ACTIVE_RUN_STATUSES.has(execRun.status)) {
        reportedSteps.delete(stepKey);
        continue;
      }
      const lastAt = Math.max(
        parseIsoMs(step.updatedAt),
        parseIsoMs(execRun?.finishedAt),
        execRun ? (lastActivityAt.get(execRun.id) ?? 0) : 0,
      );
      if (lastAt <= 0) continue;
      const stalledMs = currentNow - lastAt;
      if (stalledMs < workflowStepThresholdMs) {
        reportedSteps.delete(stepKey);
        continue;
      }
      const pendingQuestion = execRun ? hasPendingQuestion(execRun.id) : false;
      const runningBackground =
        (execRun ? hasRunningBackground(execRun.id) : false) ||
        (step.taskId
          ? !!deps.db
              .prepare(
                `SELECT 1 FROM background_commands b
                 JOIN runs r ON r.id = b.run_id
                 WHERE r.task_id = ? AND b.status = 'running'
                 LIMIT 1`,
              )
              .get(step.taskId)
          : false);
      const activeTaskRun = step.taskId
        ? !!deps.db
            .prepare(
              `SELECT 1 FROM runs
               WHERE task_id = ? AND status IN ('queued','running','waiting','stopping')
               LIMIT 1`,
            )
            .get(step.taskId)
        : false;
      const activeChild = execRun ? hasActiveChildRun(execRun.id) : false;
      const pendingApproval =
        (execRun ? hasPendingApproval(execRun.id) : false) ||
        (step.taskId
          ? !!deps.db
              .prepare(
                `SELECT 1 FROM approvals a
                 JOIN runs r ON r.id = a.run_id
                 WHERE r.task_id = ? AND a.status = 'pending'
                 LIMIT 1`,
              )
              .get(step.taskId)
          : false);
      const pendingContinuation =
        (step.taskId
          ? !!deps.db
              .prepare("SELECT 1 FROM continuation_intents WHERE task_id = ? LIMIT 1")
              .get(step.taskId)
          : false) ||
        (execRun
          ? !!deps.db
              .prepare("SELECT 1 FROM continuation_intents WHERE run_id = ? LIMIT 1")
              .get(execRun.id)
          : false);
      const workspaceMerge = step.taskId
        ? !!deps.db
            .prepare(
              `SELECT 1 FROM group_member_workspaces
               WHERE task_id = ? AND state IN ('preparing','working','awaiting_integration','integrating')
               LIMIT 1`,
            )
            .get(step.taskId)
        : false;
      if (
        pendingQuestion ||
        runningBackground ||
        activeTaskRun ||
        activeChild ||
        pendingApproval ||
        pendingContinuation ||
        workspaceMerge
      ) {
        reportedSteps.delete(stepKey);
        continue;
      }
      if (reportedSteps.has(stepKey)) continue;
      reportedSteps.add(stepKey);
      emitStall({
        module: "stall-watchdog",
        event: "stall_detected",
        kind: "workflow_step_stalled",
        workflowRunId: step.workflowRunId,
        stepId: step.stepId,
        groupId: step.groupId,
        botId: step.ownerBotId,
        ...(step.taskId ? { taskId: step.taskId } : {}),
        ...(step.executionRunId ? { runId: step.executionRunId } : {}),
        executionRunStatus: execRun?.status ?? "missing",
        stalledMs: Math.round(stalledMs),
        pending: {
          question: false,
          background: false,
          activeTaskRun: false,
          childRun: false,
          approval: false,
          continuation: false,
          workspaceMerge: false,
        },
      });
    }
  };

  const scan = () => {
    if (stopped) return;
    try {
      const currentNow = now();
      scanRuns(currentNow);
      scanWorkflowSteps(currentNow);
    } catch {
      // Shutdown can close SQLite between timer ticks; keep the watchdog silent on teardown.
    }
  };

  const timer = setInterval(scan, intervalMs);
  timer.unref();

  return {
    noteActivity: markActivity,
    noteEvent(method, payload) {
      if (stopped) return;
      if (method === "chat.tool") {
        const event = payload as KernelEventPayloads["chat.tool"];
        if (event.runId) {
          markActivity(event.runId);
          if (event.phase === "start" && event.status === "running") {
            let set = activeTools.get(event.runId);
            if (!set) {
              set = new Set();
              activeTools.set(event.runId, set);
            }
            set.add(event.toolCallId);
          } else if (event.phase === "end") {
            activeTools.get(event.runId)?.delete(event.toolCallId);
          }
        }
        return;
      }
      if (method === "chat.done" || method === "chat.error") {
        const runId = payloadRunId(payload);
        if (runId) clearRun(runId);
        return;
      }
      if (method === "chat.status") {
        const event = payload as KernelEventPayloads["chat.status"];
        if (event.runId) {
          if (event.state === "idle") clearRun(event.runId);
          else markActivity(event.runId);
        }
        return;
      }
      const runId = payloadRunId(payload);
      if (runId) markActivity(runId);
    },
    scan,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      lastActivityAt.clear();
      activeTools.clear();
      reportedRuns.clear();
      reportedSteps.clear();
    },
  };
}
