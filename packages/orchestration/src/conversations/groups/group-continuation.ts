import type { QueueInput } from "@pibot/brain/orchestration-kit";
import { continuationKey } from "@pibot/brain/orchestration-kit";
import type { Run } from "@pibot/protocol-base";
import { BotsRepo, MessagesRepo } from "@pibot/storage";
import type { GroupService } from "./group-service.ts";

export async function continueGroup(service: GroupService, record: Run, input: QueueInput) {
  if (!service.interactive) return;
  if (record.status !== "done" || !input.replyToRunId || !record.groupId || !record.cycleId) return;
  const source = service.runs.get(input.replyToRunId);
  if (source?.status !== "done") return;
  const group = service.active(record.groupId);
  if (service.cycles.get(group.id).cycleId !== record.cycleId || group.paused) return;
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
      return;
  }
  const task = source.taskId ? service.tasks.get(source.taskId) : undefined;
  if (task && task.status !== "open") return;
  const bot = new BotsRepo(service.deps.db).get(source.botId);
  if (!bot || bot.archivedAt) return;
  const key = continuationKey("reply", source.id, record.id);
  if (service.runs.trigger(key)) return;
  const answer = messages.get(record.messageId);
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
    text: service.deps.redactor.redact(
      `Continue the original authorized request using this member's reply as reference. / 参考成员的回复，接着处理用户原先授权的请求。\n\nMember answer / 成员回答 (${record.botId}):\n${answer?.content ?? ""}`,
    ),
  };
  const result = service.auto(group.id, record.cycleId, () => {
    service.deps.chat.queue.capacity([bot.id]);
    return service.deps.chat.queue.insert(queueInput);
  });
  if (result.value) service.deps.chat.queue.publish(result.value, queueInput);
}
