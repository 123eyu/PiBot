import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { LocalToolCall } from "@pibot/agent";
import { ACP_CREATE_CONFIRM, type PolicyResult } from "@pibot/policy";
import { createRedactor } from "@pibot/secrets";
import {
  ApprovalPausesRepo,
  BotsRepo,
  ConversationsRepo,
  MessagesRepo,
  RunsRepo,
  runMigrations,
  ToolCallsRepo,
} from "@pibot/storage";
import { expect, it, vi } from "vitest";
import { approvalCallHash, approvalFactsHash } from "./approval-pause.ts";
import { ApprovalService } from "./approvals.ts";
import type { LocalDependencies, ToolRunContext } from "./local-types.ts";

function setup(db: DatabaseSync) {
  db.exec("PRAGMA foreign_keys=ON");
  runMigrations(db);
  const botId = new BotsRepo(db).ensureMainBot().id;
  const conversationId = new ConversationsRepo(db).ensureDm(botId).id;
  const messages = new MessagesRepo(db);
  const userMessageId = messages.create({
    conversationId,
    role: "user",
    content: "Request creation from ACP",
    status: "done",
    usage: { inputOrigin: "acp" },
  }).id;
  const context = (): ToolRunContext => {
    const runId = randomUUID();
    const messageId = messages.create({
      conversationId,
      botId,
      role: "assistant",
      content: "",
      status: "streaming",
      runId,
    }).id;
    new RunsRepo(db).create({
      id: runId,
      botId,
      conversationId,
      messageId,
      userMessageId,
      groupId: null,
      kind: "chat",
      taskId: null,
      cycleId: null,
      automatic: false,
      parentRunId: null,
      afterRunId: null,
      ancestry: [],
      triggerKey: null,
    });
    return {
      botId,
      conversationId,
      runId,
      messageId,
      language: "en",
      signal: new AbortController().signal,
    } as ToolRunContext;
  };
  const deps = {
    db,
    redactor: createRedactor(),
    host: {},
    peer: { emit: vi.fn() },
    logger: { error: vi.fn() },
  } as unknown as LocalDependencies;
  return { botId, context, deps };
}

it("reuses only an exact ACP creation approval and only once after the approval service restarts", async () => {
  using db = new DatabaseSync(":memory:");
  const { botId, context, deps } = setup(db);
  const first = new ApprovalService(deps);
  const pauses = new ApprovalPausesRepo(db);
  const isolation = { available: true };
  for (const [tool, category, answer] of [
    ["bot_manage", "bot_management", "allowed"],
    ["group_manage", "bot_management", "allowed"],
    ["group_manage", "bot_management", "denied"],
  ] as const) {
    const original = context();
    const call: LocalToolCall = {
      id: "before",
      tool,
      input: { action: "create", name: "Fixture" },
    };
    const result: PolicyResult = {
      category,
      decision: "ask",
      reason: ACP_CREATE_CONFIRM,
      canRemember: false,
      risk: "normal",
      facts: [],
      explanation: [],
    };
    new ToolCallsRepo(db).create({
      messageId: original.messageId,
      toolCallId: call.id,
      tool,
      summary: "Request ACP creation",
    });
    const approval = first.repo.create({
      botId,
      runId: original.runId,
      messageId: original.messageId,
      toolCallId: call.id,
      title: "Approve ACP creation",
      pibotConfirmation: true,
      category,
      risk: "normal",
      facts: [],
      canRemember: false,
      isolation,
    });
    const hash = approvalCallHash(call);
    const facts = approvalFactsHash(original, call, result, isolation);
    pauses.pause(approval.id, hash, facts);
    const resumed = context();
    expect(pauses.consume(resumed.runId, hash, facts)).toBeUndefined();
    pauses.resumed(approval.id, resumed.runId);
    expect(first.repo.resolve(approval.id, answer)?.status).toBe(answer);

    const service = new ApprovalService(deps);
    const replay = { ...call, id: "after" };
    expect(pauses.consume(context().runId, hash, facts)).toBeUndefined();
    expect(
      pauses.consume(resumed.runId, approvalCallHash({ ...call, input: {} }), facts),
    ).toBeUndefined();
    if (answer === "denied") {
      expect(service.deniedOnResume(resumed, replay)).toBe(true);
      expect(pauses.consume(resumed.runId, hash, facts)).toBeUndefined();
      continue;
    }

    expect(pauses.consume(resumed.runId, hash, "changed facts")).toBeUndefined();
    expect(service.deniedOnResume(resumed, replay)).toBe(false);
    const lifecycle = { requested: vi.fn(), resolved: vi.fn(), resumedApproval: vi.fn() };
    await expect(
      service.request(resumed, replay, result, isolation, async () => result, undefined, lifecycle),
    ).resolves.toBe("allowed");
    expect(lifecycle.requested).not.toHaveBeenCalled();
    expect(lifecycle.resumedApproval).toHaveBeenCalledExactlyOnceWith(approval.id);
    expect(pauses.consume(resumed.runId, hash, facts)).toBeUndefined();
  }
}, 30_000);

it.each(["allow", "deny", "cancel", "timeout", "correction"] as const)(
  "ACP creation confirmation: %s",
  async (action) => {
    using db = new DatabaseSync(":memory:");
    const { context, deps } = setup(db);
    const service = new ApprovalService(deps);
    const abort = new AbortController();
    const pauseForApproval = vi.fn();
    const run = { ...context(), signal: abort.signal, pauseForApproval };
    const call: LocalToolCall = {
      id: "create",
      tool: "bot_manage",
      input: { action: "create", name: "Fixture" },
    };
    const result: PolicyResult = {
      category: "bot_management",
      decision: "ask",
      reason: ACP_CREATE_CONFIRM,
      canRemember: false,
      risk: "normal",
      facts: [],
      explanation: [],
    };
    new ToolCallsRepo(db).create({
      messageId: run.messageId,
      toolCallId: call.id,
      tool: call.tool,
      summary: "Request ACP creation",
    });
    const lifecycle = { requested: vi.fn(), resolved: vi.fn() };
    const allowed = vi.fn();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const pending = service.request(
        run,
        call,
        result,
        { available: true },
        async () => result,
        allowed,
        lifecycle,
        undefined,
        { waitMs: 1000 },
      );
      const approval = lifecycle.requested.mock.calls[0]?.[0];
      expect(approval).toMatchObject({ pibotConfirmation: true, canRemember: false });
      await expect(service.resolve(approval.id, "allow", false, false, "acp")).rejects.toThrow(
        "acp_create_requires_pibot_confirmation",
      );
      if (action === "cancel") abort.abort();
      else if (action === "correction") {
        service.withdrawForCorrection(randomUUID());
        expect(service.repo.get(approval.id)?.status).toBe("pending");
        service.withdrawForCorrection(run.runId);
      } else if (action === "timeout") await vi.advanceTimersByTimeAsync(1000);
      else await service.resolve(approval.id, action, false);
      const status = {
        allow: "allowed",
        deny: "denied",
        cancel: "cancelled",
        correction: "cancelled",
        timeout: "expired",
      }[action];
      await expect(pending).resolves.toBe(status);
      expect(service.repo.get(approval.id)?.status).toBe(status);
      expect(allowed).toHaveBeenCalledTimes(action === "allow" ? 1 : 0);
      expect(pauseForApproval).not.toHaveBeenCalled();
      expect(new ApprovalPausesRepo(db).get(approval.id)).toBeUndefined();
      await expect(service.resolve(approval.id, "allow", false)).rejects.toThrow();
    } finally {
      abort.abort();
      vi.useRealTimers();
    }
  },
  30_000,
);
