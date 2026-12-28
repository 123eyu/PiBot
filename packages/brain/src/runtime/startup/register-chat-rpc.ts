import { RpcError, RpcErrorCodes, slashHelpRequest } from "@pibot/protocol-base";
import { revealAttachment } from "../../conversations/attachments/attachment-reveal.ts";
import { revealOverflow } from "../../conversations/attachments/overflow-reveal.ts";
import type { ChatService, SendTicket } from "../../conversations/chat/chat.ts";
import { abortable } from "../../core/abort.ts";
import type { KernelRegisterRpc } from "../../core/business-rpc.ts";
import type { GroupOrchestrationPort } from "../../core/orchestration.ts";
import type { LocalService } from "../../local-service.ts";

interface StartupContext {
  handle: KernelRegisterRpc;
  groups: GroupOrchestrationPort;
  chat: ChatService;
  local: LocalService | undefined;
}
export function registerChatRpc(ctx: StartupContext) {
  // Stop can overtake a send in the GUI queue or while the keyring is locked.
  const sends = new Map<string, SendTicket>();
  let fullUntil = 0;
  function reserve(id: string, deadline: number, stopping: boolean): SendTicket {
    const now = Date.now();
    if (deadline > now + 30_000) throw new RpcError(-32602, "Invalid send deadline");
    const existing = sends.get(id);
    if (existing) {
      if (!stopping || existing.deadline !== deadline)
        throw new RpcError(RpcErrorCodes.busy, "send_unavailable");
      return existing;
    }
    if (deadline < now) throw new RpcError(RpcErrorCodes.timeout, "send_expired");
    // Never evict a live stop. If even a stop cannot fit, refuse new admissions until
    // the overtaken send can no longer commit. Already reserved sends keep their slots.
    if (sends.size >= 2048 || (!stopping && deadline <= fullUntil)) {
      if (stopping) fullUntil = Math.max(fullUntil, deadline);
      throw new RpcError(RpcErrorCodes.busy, "send_capacity");
    }
    const ticket = { deadline, controller: new AbortController() };
    sends.set(id, ticket);
    // Cover the RPC timeout, history recovery and late recognition without keeping chat data.
    setTimeout(() => sends.delete(id), 120_000).unref();
    return ticket;
  }
  ctx.handle("chat.topicModel.set", ({ conversationId, override }, { signal }) =>
    ctx.chat.setTopicModel(conversationId, override, signal),
  );
  ctx.handle(
    "chat.history",
    async ({ botId, topicId, groupId, threadId, before, limit }, { phone }) => {
      if (groupId) {
        if (threadId && topicId && threadId !== topicId)
          throw new RpcError(-32602, "Wrong group topic");
        const rows =
          topicId && !threadId
            ? ctx.groups.topics.history({ groupId, topicId, before, limit })
            : ctx.groups.history(groupId, threadId, { before, limit });
        return phone ? ctx.chat.withLiveReplies(rows) : rows;
      }
      if (!botId) throw new RpcError(-32602, "Invalid chat target");
      const rows = ctx.chat.history(botId, topicId, { before, limit });
      return phone ? ctx.chat.withLiveReplies(rows) : rows;
    },
  );
  ctx.handle("chat.revealAttachment", async (params) => {
    if (!ctx.local) throw new RpcError(RpcErrorCodes.unsupported, "attachment_reveal_unsupported");
    const signal = AbortSignal.any([ctx.local.shutdown.signal, AbortSignal.timeout(10_000)]);
    return abortable(revealAttachment(ctx.local.deps, params, signal), signal);
  });
  ctx.handle("chat.revealOverflow", async ({ messageId }) => {
    if (!ctx.local) throw new RpcError(RpcErrorCodes.unsupported, "attachment_reveal_unsupported");
    const signal = AbortSignal.any([ctx.local.shutdown.signal, AbortSignal.timeout(10_000)]);
    return abortable(revealOverflow(ctx.local.deps, messageId, signal), signal);
  });
  ctx.handle("chat.attachment", async ({ id }) => ctx.chat.attachments.image(id));
  ctx.handle("chat.attachmentPreview", async ({ id }) => ctx.chat.attachments.preview(id));
  ctx.handle("chat.openAttachment", async ({ id }) => {
    await ctx.chat.attachments.open(id);
    return { ok: true };
  });
  ctx.handle("chat.send", async (params, { source, phone, phoneDeviceId, signal }) => {
    const {
      botId,
      topicId,
      newTopic,
      initialMode,
      replyToMessageId,
      groupId,
      threadId,
      text,
      attachments,
      attachmentIds,
      workplace,
      draftOptions,
      mentions,
      imageGeneration,
      spoken,
      acceptBefore,
      afterStop,
      phoneAdditionRunId,
    } = params;
    if (phoneAdditionRunId && (!phone || !botId || !topicId || groupId || newTopic))
      throw new RpcError(RpcErrorCodes.invalidParams, "append_identity");
    const ticket =
      botId && params.clientMessageId && acceptBefore && !phone && source !== "acp"
        ? reserve(params.clientMessageId, acceptBefore, false)
        : undefined;
    const display = {
      inputOrigin: source === "acp" ? "acp" : phone ? "phone" : "user",
      phoneDeviceId,
      ...(phoneAdditionRunId ? { phoneAdditionRunId } : {}),
      ...(spoken && source !== "acp" && !phone ? { spoken: true as const } : {}),
    } as const;
    const help = source === "acp" || phoneAdditionRunId ? undefined : slashHelpRequest(text);
    const result =
      !help &&
      source !== "acp" &&
      botId &&
      !groupId &&
      !newTopic &&
      !threadId &&
      !phoneAdditionRunId &&
      !afterStop &&
      !replyToMessageId &&
      !attachments?.length &&
      !attachmentIds?.length &&
      !imageGeneration &&
      !mentions?.length &&
      !draftOptions &&
      !workplace
        ? ctx.local?.dispatchReply?.(botId, topicId, text)
        : undefined;
    const localRequest = help ?? result;
    if (localRequest) {
      const reply = await ctx.chat.sendLocalReply(
        params,
        localRequest,
        display,
        ticket ? AbortSignal.any([signal, ticket.controller.signal]) : signal,
      );
      if (reply) return reply;
    }
    if (groupId)
      return ctx.groups.send(
        {
          groupId,
          topicId,
          threadId,
          text,
          attachments,
          attachmentIds,
          mentions,
          replyToMessageId,
        },
        undefined,
        undefined,
        display,
      );
    if (!botId) throw new RpcError(-32602, "Invalid chat target");
    return ctx.chat.send(
      botId,
      text,
      attachments,
      attachmentIds,
      topicId,
      newTopic,
      workplace,
      initialMode,
      replyToMessageId,
      display,
      imageGeneration,
      undefined,
      draftOptions,
      source !== "acp" && !phone ? spoken : undefined,
      acceptBefore,
      afterStop,
      ticket,
    );
  });
  ctx.handle("groups.runs.stop", async ({ groupId, conversationId }) => {
    const group = ctx.groups.groups.get(groupId);
    if (
      !group ||
      group.archivedAt ||
      group.topicArchivedAt ||
      group.conversationId !== conversationId
    )
      throw new RpcError(-32602, "Wrong group topic");
    await ctx.chat.userStopGroup(groupId, conversationId);
    return { ok: true };
  });
  ctx.handle("chat.abort", async (params, { source, phone }) => {
    if ("clientMessageId" in params) {
      if (phone || source === "acp") throw new RpcError(-32602, "Invalid stop target");
      const ticket = reserve(params.clientMessageId, params.acceptBefore, true);
      ticket.controller.abort(new RpcError(RpcErrorCodes.busy, "send_stopped"));
      if (ticket.runId) {
        await ctx.chat.stopSend(ticket.runId);
        return { ok: true, runId: ticket.runId };
      }
      return { ok: true };
    }
    await ctx.chat.userStop(params.runId);
    return { ok: true };
  });
  ctx.handle("chat.append", async ({ spoken, ...params }, { source, phone }) =>
    ctx.chat.append({
      ...params,
      ...(spoken && source !== "acp" && !phone ? { spoken } : {}),
      ...(phone ? { fromPhone: true as const } : {}),
    }),
  );
  ctx.handle("chat.appendStatus", async (params) => ctx.chat.appendStatus(params));
  ctx.handle("chat.appendMode", (params) => ctx.chat.appendMode(params));
  ctx.handle("chat.appendCancel", (params) => ctx.chat.appendCancel(params));
  ctx.handle("groups.appendMode", (params) => ctx.chat.appendGroupMode(params));
  ctx.handle("groups.appendCancel", (params) => ctx.chat.appendGroupCancel(params));
  ctx.handle("groups.append", async (params) => ctx.chat.appendGroup(params));
  ctx.handle("groups.appendStatus", async (params) => ctx.chat.appendGroupStatus(params));
}
