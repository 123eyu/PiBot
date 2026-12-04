import type { QueueInput } from "@pibot/brain/orchestration-kit";
import { continuationKey } from "@pibot/brain/orchestration-kit";
import { RpcError, type Run } from "@pibot/protocol-base";
import { BotsRepo, MessagesRepo, transaction } from "@pibot/storage";
import type { GroupService } from "./group-service.ts";

export function continueGroup(service: GroupService, record: Run, seq: number) {
  if (record.status !== "done" || !record.parentRunId || !record.groupId || !record.cycleId)
    return { reason: "not_completed" };
  const source = service.runs.get(record.parentRunId);
  if (source?.status === "queued" || source?.status === "running" || source?.status === "waiting")
    return { reason: "source_pending" };
  if (source?.status !== "done") return { reason: "source_stopped" };
  const group = service.active(record.groupId);
  const cycle = service.cycles.get(group.id);
  if (cycle.cycleId !== record.cycleId) return { reason: "stale" };
  if (cycle.limited) return { reason: "limit" };
  if (group.paused) return { reason: "paused" };
  const messages = new MessagesRepo(service.deps.db);
  const request = source.userMessageId ? messages.get(source.userMessageId) : undefined;
  if (
    request?.role === "user" &&
    (request.mentions?.length ?? 0) > 1 &&
    request.mentions?.includes(source.botId)
  ) {
    // Independent replies to a multi-mention should not wake each other by default.
    // An explicit wait is different: the source Bot asked a member the user did not mention.
    const usage = messages.get(source.messageId)?.usage;
    const pause =
      usage && typeof usage === "object" && !Array.isArray(usage) ? usage.executionPause : null;
    if (
      !pause ||
      typeof pause !== "object" ||
      Array.isArray(pause) ||
      pause.reason !== "waiting_tasks"
    )
      return { reason: "already_answering" };
  }
  const task = source.taskId ? service.tasks.get(source.taskId) : undefined;
  if (task && task.status !== "open") return { reason: "source_stopped" };
  const bot = new BotsRepo(service.deps.db).get(source.botId);
  if (!bot || bot.archivedAt) return { reason: "coordinator_unavailable" };
  const key = continuationKey("reply", source.id, record.id);
  const existing = service.runs.trigger(key);
  if (existing) return { runId: existing.id };
  const memberName = new BotsRepo(service.deps.db).get(record.botId)?.name;
  const queueInput: QueueInput = {
    bot,
    conversationId: source.conversationId,
    groupId: group.id,
    ...(source.conversationId !== group.conversationId ? { threadId: source.conversationId } : {}),
    taskId: source.taskId ?? undefined,
    userMessageId: source.userMessageId ?? undefined,
    cycleId: record.cycleId,
    automatic: true,
    kind: "wake",
    origin: {
      origin: "bot",
      originBotId: record.botId,
      ...(memberName ? { originLabel: memberName } : {}),
    },
    parentRunId: record.id,
    triggerKey: key,
    ancestry: source.ancestry,
    text: replyText(service, record),
  };
  try {
    service.deps.chat.queue.capacity([bot.id]);
  } catch (error) {
    if (error instanceof RpcError && error.code === -32011) return { reason: "queue_full" };
    throw error;
  }
  const result = transaction(service.deps.db, () =>
    service.auto(group.id, record.cycleId as string, () =>
      service.wakes.insert(seq, queueInput, { replyRunId: record.id }),
    ),
  );
  if (!result.value) return { reason: result.reason };
  service.deps.chat.queue.publish(result.value, queueInput);
  return { runId: result.value.id };
}

export function replyText(service: GroupService, record: Run) {
  const answer = new MessagesRepo(service.deps.db).get(record.messageId);
  return service.deps.redactor.redact(
    `Continue the original authorized request using this member's reply as reference. / 参考成员的回复，接着处理用户原先授权的请求。\n\nMember answer / 成员回答 (${record.botId}):\n${answer?.content ?? ""}`,
  );
}
