import type { GroupTask, Run } from "@pibot/protocol-base";
import type { GroupWorkflowRunRecord, GroupWorkflowStepRecord } from "@pibot/storage";
import { BackgroundContinuationsRepo } from "@pibot/storage";
import type { GroupService } from "./group-service.ts";

export function taskWithBackgroundState(
  service: GroupService,
  task: GroupTask,
  includeBackgroundStatus?: true,
): GroupTask {
  if (task.status !== "open" || task.activity?.state !== "open" || task.activity.stop) return task;
  const step = service.workflows.repo.byTask(task.id);
  if (step?.status !== "running") return task;
  const record = service.workflows.repo.get(step.workflowRunId);
  if (
    !record ||
    record.groupId !== task.groupId ||
    !stepWaitingForBackground(service, record, step)
  )
    return task;
  return {
    ...task,
    activity: includeBackgroundStatus
      ? { state: "waiting", waitingForBackground: true }
      : { state: "waiting" },
  };
}

export function stepWaitingForBackground(
  service: GroupService,
  record: GroupWorkflowRunRecord,
  step: GroupWorkflowStepRecord,
) {
  return (
    step.status === "running" &&
    (record.status === "running" || record.status === "waiting") &&
    !service.pausedFor(record.groupId) &&
    stepExecution(service, record, step)?.waiting === true
  );
}

/** Dispatch binds the run before it acquires a slot. The persisted step is already `running`. */
export function stepQueued(
  service: GroupService,
  record: GroupWorkflowRunRecord,
  step: GroupWorkflowStepRecord,
) {
  return (
    step.status === "running" &&
    (record.status === "running" || record.status === "waiting") &&
    ((!!step.taskId && service.memberWorktrees.waitingTurn(step.taskId)) ||
      stepExecution(service, record, step)?.run?.status === "queued")
  );
}

/** The bound run remains the anchor until settlement; a trigger prefix alone proves no lineage. */
export function stepExecution(
  service: GroupService,
  record: GroupWorkflowRunRecord,
  step: GroupWorkflowStepRecord,
) {
  const origin = step.executionRunId ? service.runs.get(step.executionRunId) : undefined;
  const belongs = (run: Run | undefined): run is Run =>
    !!run &&
    !!step.taskId &&
    run.taskId === step.taskId &&
    run.groupId === record.groupId &&
    run.cycleId === record.cycleId &&
    run.botId === step.ownerBotId &&
    run.kind === "group_task";
  if (!belongs(origin)) return;
  const followed = service.deps.local.background.followedRun(origin.id);
  let child = followed.run;
  for (let depth = 0; depth < 32; depth++) {
    if (!belongs(child) || child.conversationId !== origin.conversationId) return;
    if (child.id === origin.id) return followed;
    const prefix = "background_finished:";
    if (!child.parentRunId || !child.triggerKey?.startsWith(prefix)) return;
    const ids = new BackgroundContinuationsRepo(service.deps.db).jobs(child.id);
    if (
      ids.length &&
      new BackgroundContinuationsRepo(service.deps.db).trigger(ids) !== child.triggerKey
    )
      return;
    const command = (ids.length ? ids : [child.triggerKey.slice(prefix.length)])
      .map((id) => service.deps.local.background.repo.get(id))
      .find((row) => row?.runId === child?.parentRunId);
    if (
      !command ||
      command.runId !== child.parentRunId ||
      command.botId !== child.botId ||
      command.groupId !== child.groupId ||
      command.conversationId !== child.conversationId ||
      command.status === "running"
    )
      return;
    child = service.runs.get(child.parentRunId);
  }
}
