import type { QueueInput } from "@pibot/brain/orchestration-kit";
import { continuationKey } from "@pibot/brain/orchestration-kit";
import { type Group, interruptedRun, RpcError, type Run } from "@pibot/protocol-base";
import { BotsRepo, GroupEventsRepo, MessagesRepo, transaction } from "@pibot/storage";
import { postProgramNotice } from "./group-chat-control.ts";
import type { GroupService } from "./group-service.ts";

/**
 * Stop causes that say the group, its cycle, the asking turn or the app moved on, not that the
 * member gave no answer. Those never wake the coordinator; the next request or resume does.
 */
const NOT_AN_OUTCOME = new Set([
  "user_stopped",
  "restart",
  "shutdown",
  "park",
  "detached",
  "superseded",
  "completed",
  "approval_paused",
  "group_paused",
  "group_cycle_stale",
  "member_request_source_stopped",
]);

function failedReply(record: Run) {
  return record.status === "error" || record.status === "aborted";
}

function stopCode(service: GroupService, record: Run) {
  return (
    service.runs.stopCause(record.id)?.code ?? record.errorCode ?? record.stopReason ?? "error"
  );
}

/** The asking turn ended waiting for replies: by `todo_pause(waiting_tasks)` or the ledger. */
function waitedForReplies(service: GroupService, source: Run) {
  const usage = new MessagesRepo(service.deps.db).get(source.messageId)?.usage;
  const pause =
    usage && typeof usage === "object" && !Array.isArray(usage) ? usage.executionPause : null;
  return (
    !!pause &&
    typeof pause === "object" &&
    !Array.isArray(pause) &&
    pause.reason === "waiting_tasks"
  );
}

/**
 * Owner 2026-12-04 (A109 §2): a member question that failed or was cancelled is a result too.
 * The `group_events_reply` trigger records only finished replies, so the queue's end hook
 * records the others under the same identity (kind `reply`, fact = the member run) when the
 * asking turn was waiting for them; the ordered event scan then wakes the asker with the reason.
 */
export function recordStoppedReply(service: GroupService, record: Run) {
  if (
    record.stopReason === "user_stopped" ||
    !failedReply(record) ||
    interruptedRun(record) ||
    !record.groupId ||
    !record.cycleId ||
    !record.parentRunId ||
    record.parentRunId !== record.afterRunId ||
    !record.triggerKey?.endsWith(":ask_bot")
  )
    return;
  if (record.status === "aborted" && NOT_AN_OUTCOME.has(stopCode(service, record))) return;
  const source = service.runs.get(record.parentRunId);
  // Same identity rule as the trigger: a reminder runs in its task thread and closes elsewhere.
  if (
    !source ||
    source.taskId !== record.taskId ||
    record.userMessageId !== (source.userMessageId ?? source.messageId) ||
    !waitedForReplies(service, source)
  )
    return;
  service.wakes.record(record.groupId, record.cycleId, "reply", record.id);
}

/** Pause automatic group turns when Jev detects participants going in circles without progress. */
export async function pauseIfGroupStalled(
  service: GroupService,
  group: Group,
  conversationId: string,
  signal: AbortSignal,
  current: () => boolean = () => true,
): Promise<boolean> {
  const judgment = service.deps.local.judgment;
  const cycle = service.cycles.get(group.id);
  if (!judgment || group.paused || cycle.limited || cycle.rounds < 2) return false;
  const bots = new BotsRepo(service.deps.db);
  const recentMessages = new MessagesRepo(service.deps.db)
    .list(conversationId, { limit: 8 })
    .flatMap((message) => {
      const content = service.deps.redactor.redact(message.content).trim().slice(0, 600);
      if (!content) return [];
      const speaker =
        message.role === "user"
          ? "user"
          : service.deps.redactor.redact(
              (message.botId ? bots.get(message.botId)?.name : undefined) ?? "bot",
            );
      return [{ speaker, content }];
    });
  if (recentMessages.length < 2) return false;
  let stalled = false;
  try {
    const answers = await judgment.ask(
      "group.stall",
      { content: { rounds: cycle.rounds, recentMessages } },
      {
        stall: {
          type: "noul",
          instructions:
            "Are the participants repeating themselves or going in circles without making concrete new progress?",
        },
      },
      { signal: AbortSignal.any([signal, service.signal, AbortSignal.timeout(10_000)]) },
    );
    const stall = answers.stall;
    stalled = !!stall && stall !== "unknown" && stall.type === "noul" && stall.answer >= 0.75;
  } catch {
    // Optional stall detection failures never block ordinary group turns.
    return false;
  }
  if (!stalled) return false;
  // Stopped meanwhile: the judgment is about a round that is over.
  if (!current()) return false;
  const latest = service.groups.get(group.id);
  if (!latest || latest.paused) return true;
  service.chatPausing.add(group.id);
  try {
    await service.update({ groupId: group.id, paused: true, finishRound: true });
  } catch {
    return false;
  } finally {
    service.chatPausing.delete(group.id);
  }
  postProgramNotice(service, latest, "stall");
  return true;
}

export async function continueGroup(
  service: GroupService,
  record: Run,
  seq: number,
  signal: AbortSignal,
) {
  if (
    record.stopReason === "user_stopped" ||
    stopCode(service, record) === "user_stopped" ||
    (record.status !== "done" && !failedReply(record)) ||
    !record.parentRunId ||
    !record.groupId ||
    !record.cycleId
  )
    return { reason: "not_completed" };
  const source = service.runs.get(record.parentRunId);
  if (source?.status === "queued" || source?.status === "running" || source?.status === "waiting")
    return { reason: "source_pending" };
  if (source?.status !== "done") return { reason: "source_stopped" };
  const waited = waitedForReplies(service, source);
  // A failed answer only continues a turn that was waiting for it (recordStoppedReply).
  if (failedReply(record) && !waited) return { reason: "not_waiting" };
  let group = service.active(record.groupId);
  let cycle = service.cycles.get(group.id);
  if (cycle.cycleId !== record.cycleId) return { reason: "stale" };
  if (cycle.limited) return { reason: "limit" };
  if (group.paused) return { reason: "paused" };
  // Group Stop can withdraw this reply while the stall check is awaiting judgment.
  const current = () => new GroupEventsRepo(service.deps.db).get("reply", record.id)?.seq === seq;
  if (await pauseIfGroupStalled(service, group, source.conversationId, signal, current))
    return { reason: "paused" };
  if (!current()) return { reason: "source_stopped" };
  group = service.active(record.groupId);
  cycle = service.cycles.get(group.id);
  if (cycle.cycleId !== record.cycleId) return { reason: "stale" };
  if (cycle.limited) return { reason: "limit" };
  if (group.paused) return { reason: "paused" };
  const messages = new MessagesRepo(service.deps.db);
  const request = source.userMessageId ? messages.get(source.userMessageId) : undefined;
  // Independent replies to a multi-mention should not wake each other by default. A wait is
  // different: the source Bot asked a member the user did not mention and is owed the reply.
  if (
    request?.role === "user" &&
    (request.mentions?.length ?? 0) > 1 &&
    request.mentions?.includes(source.botId) &&
    !waited
  )
    return { reason: "already_answering" };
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
    startedBy: [record.id],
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
  // Only the stop code reaches the model; a partial reply of a failed run is not an answer.
  if (failedReply(record))
    return service.deps.redactor.redact(
      `The member's run ended without an answer (reason: ${stopCode(service, record)}). Continue the original authorized request with what you have: retry once, ask another member, or tell the user what is missing. If the user stopped it, do not start it again without asking. / 成员的运行没有给出回答（原因：${stopCode(service, record)}）。请用现有信息接着处理用户原先授权的请求：重试一次、换一位成员，或告诉用户还缺什么。如果是用户停下的，不要未经询问再次启动。\n\nMember / 成员: ${record.botId}`,
    );
  const answer = new MessagesRepo(service.deps.db).get(record.messageId);
  return service.deps.redactor.redact(
    `Continue the original authorized request using this member's reply as reference. / 参考成员的回复，接着处理用户原先授权的请求。\n\nMember answer / 成员回答 (${record.botId}):\n${answer?.content ?? ""}`,
  );
}
