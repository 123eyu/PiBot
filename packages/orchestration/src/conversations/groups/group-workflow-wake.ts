import type { Run } from "@pibot/protocol-base";
import {
  ApprovalsRepo,
  BackgroundCommandsRepo,
  BotsRepo,
  type GroupWorkflowRunRecord,
  type GroupWorkflowStepRecord,
  PowerEventsRepo,
  RunEventsRepo,
  ToolJournalRepo,
  transaction,
} from "@pibot/storage";
import type { GroupService } from "./group-service.ts";
import { progressOf } from "./group-workflow-progress.ts";
import type { WorkflowEngine } from "./group-workflow-snapshot.ts";

const WAKE_GRACE_MS = 30_000;
const DRAIN_WAIT_MS = 15_000;
const MAX_DARK_WAKE_WAIT_MS = 10 * 60_000;
const TRANSIENT_AFTER_SLEEP = new Set(["aborted", "network", "compaction_timeout"]);

type WakeResult = "wait" | "retried" | "sleep_interrupted" | "sleep_uncertain" | undefined;

/** A terminal record during sleep is not a full resume (macOS can run timers in DarkWake). */
export function groupWakeRecovery(service: GroupService, run: Run) {
  if (
    !run.startedAt ||
    !run.finishedAt ||
    !run.errorCode ||
    !TRANSIENT_AFTER_SLEEP.has(run.errorCode) ||
    !["aborted", "error"].includes(run.stopReason ?? "")
  )
    return;
  const cause = service.runs.stopCause(run.id);
  if (!cause || !["error", "aborted"].includes(cause.code)) return;
  const db = service.deps.db;
  const power = new PowerEventsRepo(db);
  const finished = Date.parse(run.finishedAt);
  const beforeFinish = power.contextBefore(new Date(finished + 1).toISOString()).event;
  if (!beforeFinish || beforeFinish.kind === "start") return;
  const suspend =
    beforeFinish.kind === "suspend" ? beforeFinish : power.contextBefore(beforeFinish.at).event;
  if (suspend?.kind !== "suspend" || suspend.at < run.startedAt) return;
  if (beforeFinish.kind === "resume" && finished - Date.parse(beforeFinish.at) > WAKE_GRACE_MS)
    return;

  const wake = beforeFinish.kind === "resume" ? beforeFinish : power.nextTransition(suspend.at);
  const now = Date.now();
  if (!wake) return now - finished < MAX_DARK_WAKE_WAIT_MS ? "wait" : "sleep_interrupted";
  if (wake.kind !== "resume" || now < Date.parse(wake.at)) return "sleep_interrupted";
  // A second power transition can invalidate a timed-out recovery candidate.
  if (power.contextBefore(new Date(now + 1).toISOString()).event?.id !== wake.id)
    return "sleep_interrupted";

  if (!new RunEventsRepo(db).isSealed(run.id))
    return now - Math.max(finished, Date.parse(wake.at)) < DRAIN_WAIT_MS
      ? "wait"
      : "sleep_uncertain";
  return "ready";
}

export function reconcileGroupWake(
  engine: WorkflowEngine,
  record: GroupWorkflowRunRecord,
  step: GroupWorkflowStepRecord,
  run: Run,
): WakeResult {
  const { service, repo, progress } = engine;
  const wake = groupWakeRecovery(service, run);
  if (wake !== "ready") return wake;
  const db = service.deps.db;
  if (progressOf(record).wakeRetried?.[step.stepId]) return "sleep_interrupted";
  const taskId = step.taskId;
  if (
    !taskId ||
    run.id !== step.executionRunId ||
    !service.runs.runsLocally(run.id) ||
    new BotsRepo(db).get(run.botId)?.kind === "agent" ||
    service.tasks.get(taskId)?.status !== "open" ||
    service.runs.hasRunAfter(run.id) ||
    service.runs.hasActiveForTask(taskId, run.id) ||
    service.runs.hasActiveChild(run.id) ||
    service.tasks.hasPendingChildren(taskId) ||
    service.deps.local.tasks.continuations.hasPending(run.conversationId) ||
    new ApprovalsRepo(db).hasPendingConversation(run.conversationId) ||
    new BackgroundCommandsRepo(db).conversationBusy(run.conversationId) ||
    new ToolJournalRepo(db).uncertainCount(run.id) > 0
  )
    return "sleep_uncertain";

  if (
    engine.closed ||
    service.signal.aborted ||
    service.pausedFor(record.groupId) ||
    service.cycles.get(record.groupId).cycleId !== record.cycleId ||
    repo.workplaceRevoked(record.id)
  )
    return "sleep_interrupted";

  const changed = transaction(db, () => {
    const plan = repo.get(record.id);
    const current = repo.steps(record.id).find((item) => item.stepId === step.stepId);
    if (
      !plan ||
      !["running", "waiting"].includes(plan.status) ||
      plan.cycleId !== record.cycleId ||
      current?.status !== "running" ||
      current.taskId !== taskId ||
      current.executionRunId !== run.id ||
      current.ownerBotId !== run.botId
    )
      return false;
    const ledger = progressOf(plan);
    if (ledger.wakeRetried?.[step.stepId] || ledger.hold || ledger.requested || ledger.roundHold)
      return false;
    repo.updateStep(record.id, step.stepId, { status: "ready", taskId: null });
    progress.save(plan, {
      ...ledger,
      wakeRetried: { ...ledger.wakeRetried, [step.stepId]: true },
      resumed: {
        ...ledger.resumed,
        [step.stepId]: { runId: run.id, attempt: current.attempt, reason: "wake" },
      },
    });
    service.cycles.claimWake(taskId);
    engine.audit(
      plan,
      "group.workflow.disposition",
      "Group step resumed after system sleep / 系统唤醒后接续群步骤",
      {
        actor: "automatic",
        stepId: step.stepId,
        workflowAction: "retry",
        reasonCode: "sleep_resumed",
      },
    );
    return true;
  });
  if (!changed) return "sleep_interrupted";
  service.handoffs.settled(taskId);
  const task = service.tasks.get(taskId);
  if (task) service.taskChanged(task);
  engine.schedule(record.id);
  service.changed(record.groupId, "updated");
  return "retried";
}
