import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { CapabilityContext, RegisterRpc } from "@pibot/brain/kit";
import { type MethodParams, type PiDispatchTarget, RpcError } from "@pibot/protocol";
import {
  ApprovalsRepo,
  BackgroundCommandsRepo,
  BotsRepo,
  ConversationsRepo,
  ConversationYoloRepo,
  MessagesRepo,
  RunRecoveryRepo,
  RunsRepo,
  runMigrations,
  ToolCallsRepo,
} from "@pibot/storage";
import { expect, it, vi } from "vitest";
import { PiDispatchesRepo } from "../../store/pi-dispatches.ts";
import { DispatchFollower } from "./dispatch.ts";
import { registerDispatchControl } from "./dispatch-control.ts";

function fixture(db: DatabaseSync) {
  db.exec("PRAGMA foreign_keys=ON");
  runMigrations(db);
  const messages = new MessagesRepo(db);
  const bots = new BotsRepo(db);
  const topics = new ConversationsRepo(db);
  const runs = new RunsRepo(db);
  const repo = new PiDispatchesRepo(db);
  const pi = bots.ensureMainBot();
  const bot = bots.create({
    name: "Writer",
    isMain: false,
    avatarShape: "blob",
    avatarColor: "orange",
    avatarEyes: "marks",
    modelProvider: null,
    modelId: null,
    thinkingLevel: "off",
    systemPrompt: "",
  });
  const topic = { botId: pi.id, conversationId: topics.ensureDm(pi.id).id };
  function start(botId: string, conversationId: string, dispatchId?: string) {
    const runId = randomUUID();
    const user = messages.create({
      conversationId,
      role: "user",
      content: "Work",
      status: "done",
      runId,
      ...(dispatchId ? { usage: { dispatch: { dispatchId, from: "Pi" } } } : {}),
    });
    const message = messages.create({
      conversationId,
      botId,
      role: "assistant",
      content: "",
      status: "streaming",
      runId,
    });
    const run = runs.create({
      id: runId,
      botId,
      conversationId,
      groupId: null,
      kind: "chat",
      messageId: message.id,
      userMessageId: user.id,
      taskId: null,
      cycleId: null,
      automatic: false,
      parentRunId: null,
      afterRunId: null,
      ancestry: [],
      triggerKey: null,
    });
    runs.start(run.id);
    return run;
  }
  const source = start(pi.id, topic.conversationId);
  function assign(title: string, from = source) {
    const id = randomUUID();
    repo.create({
      id,
      piBotId: pi.id,
      piRunId: from.id,
      piMessageId: from.messageId,
      toolCallId: randomUUID(),
      targetKind: "bot",
      targetId: bot.id,
      targetName: bot.name,
      title,
    });
    const run = start(bot.id, topics.create({ botId: bot.id }).id, id);
    repo.started(id, run.conversationId, run.id);
    return { ...topic, dispatchId: id, runId: run.id };
  }
  const first = assign("Read");
  const second = assign("Write");
  const handlers = new Map<string, Parameters<RegisterRpc>[1]>();
  const holds = new Map<string, symbol>();
  const taskHold = vi.fn((_botId: string, runId: string, action?: "pause" | "resume") => {
    if (action === "pause") holds.set(runId, Symbol());
    if (action === "resume") holds.delete(runId);
    return holds.get(runId) ?? null;
  });
  const userStop = vi.fn(async (id: string) => {
    runs.requestUserStop(id);
    runs.finish(id, "aborted", "user_stopped");
    holds.delete(id);
  });
  const append = vi.fn(async (input: MethodParams["chat.append"]) => ({
    runId: input.runId,
    conversationId: input.topicId,
    usage: { chatAddition: { mode: input.mode, state: "queued", requestId: input.requestId } },
  }));
  const withdrawForCorrection = vi.fn();
  const ctx = {
    db,
    local: {
      computerUse: { taskHold },
      approvals: { withdrawForCorrection, audit: { append: vi.fn() } },
    },
    chat: { userStop, append },
    redactor: { redact: (s: string) => s },
    peer: { emit: vi.fn() },
  } as unknown as CapabilityContext;
  const follower = new DispatchFollower(ctx);
  registerDispatchControl(ctx, (name, handler) => handlers.set(name, handler), follower);
  const request = { signal: new AbortController().signal, desktopRenderer: true };
  const query = handlers.get("teams.dispatchBatch");
  const change = handlers.get("teams.controlDispatch");
  if (!query || !change) throw new Error("missing dispatch RPC");
  const batch = () => query(topic, request) as PiDispatchTarget[];
  const control = (input: MethodParams["teams.controlDispatch"]) => change(input, request);
  return {
    topic,
    follower,
    source,
    runs,
    bot,
    repo,
    start,
    assign,
    first,
    second,
    holds,
    append,
    userStop,
    withdrawForCorrection,
    request,
    query,
    change,
    batch,
    control,
  };
}

it("binds each receipt to its own run, refuses forged IDs, other devices and older batches", async () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  expect(f.batch().map((item) => item.id)).toEqual(
    f.repo.forMessage(f.source.messageId).map((item) => item.id),
  );
  expect(
    f
      .batch()
      .map((item) => item.runId)
      .sort(),
  ).toEqual([f.first.runId, f.second.runId].sort());
  expect(f.query({ ...f.topic, botId: f.bot.id }, f.request)).toEqual([]);
  expect(() =>
    f.change({ ...f.first, action: "stop" }, { ...f.request, desktopRenderer: false, phone: true }),
  ).toThrow();
  expect((await f.control({ ...f.first, runId: f.second.runId, action: "stop" })).state).toBe(
    "stale",
  );
  f.runs.finish(f.source.id, "done", "completed");
  f.assign("Next", f.start(f.topic.botId, f.topic.conversationId));
  expect(f.batch().map((item) => item.title)).toEqual(["Next"]);
  expect((await f.control({ ...f.first, action: "stop" })).state).toBe("stale");
  expect(f.userStop).not.toHaveBeenCalled();
});

it("keeps a single stop below Pi while preserving the global stop and the sibling's work", async () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  expect(f.runs.taskToStop(f.first.runId, true)).toEqual([f.first.runId]);
  expect(f.runs.taskToStop(f.first.runId)).toEqual([f.source.id]);
  expect(f.runs.userStopTree([f.first.runId])).toEqual(new Set([f.first.runId]));
  expect(f.runs.userStopTree([f.source.id])).toEqual(
    new Set([f.source.id, f.first.runId, f.second.runId]),
  );
  expect((await f.control({ ...f.second, action: "pause" })).state).toBe("paused");
  expect(f.batch().find((item) => item.runId === f.second.runId)?.paused).toBe(true);
  expect((await f.control({ ...f.first, action: "stop" })).state).toBe("stopped");
  expect(f.userStop.mock.calls).toEqual([[f.first.runId]]);
  expect(f.runs.get(f.second.runId)?.status).toBe("running");
  expect(f.holds.has(f.second.runId)).toBe(true);
  expect((await f.control({ ...f.first, action: "resume" })).state).toBe("stale");
  expect((await f.control({ ...f.second, action: "resume" })).state).toBe("resumed");
  expect(f.holds.size).toBe(0);
});

it("steers only the named run and never undoes a later pause, failed admission, or auto-approval", async () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  const input = { ...f.second, action: "resume" as const, revision: "Draft only" };
  const topicId = f.runs.get(f.second.runId)?.conversationId;
  if (!topicId) throw new Error("missing target");
  const first = f.control(input);
  await f.control({ ...f.second, action: "pause" });
  expect((await first).state).toBe("stale");
  expect(f.holds.has(f.second.runId)).toBe(true);
  expect(f.append).toHaveBeenCalledWith(
    expect.objectContaining({
      botId: f.bot.id,
      topicId,
      runId: f.second.runId,
      mode: "steer",
      spoken: true,
      text: "Draft only",
    }),
  );
  f.append.mockImplementationOnce(async (p) => ({
    runId: p.runId,
    conversationId: p.topicId,
    usage: { chatAddition: { mode: p.mode, state: "interrupted", requestId: p.requestId } },
  }));
  expect((await f.control(input)).state).toBe("unsupported");
  expect(f.holds.has(f.second.runId)).toBe(true);
  expect((await f.control(input)).state).toBe("resumed");
  expect(f.holds.size).toBe(0);
  new ConversationYoloRepo(db).set(topicId, true);
  expect((await f.control(input)).state).toBe("unsupported");
  expect(f.append).toHaveBeenCalledTimes(3);
  expect(f.holds.has(f.second.runId)).toBe(true);
});

it("keeps the pause if a receipt precedes SDK readiness and waits for an explicit retry", async () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  const input = { ...f.second, action: "resume" as const, revision: "Three sentences only" };
  await f.control({ ...f.second, action: "pause" });
  f.append.mockRejectedValueOnce(new RpcError(-32011, "append_unavailable"));
  expect((await f.control(input)).state).toBe("unsupported");
  expect(f.append).toHaveBeenCalledTimes(1);
  expect([...f.holds.keys()]).toEqual([f.second.runId]);
  expect((await f.control(input)).state).toBe("resumed");
  expect(f.holds.size).toBe(0);
  expect(f.append).toHaveBeenCalledTimes(2);
});

it("does not stop surviving jobs after the late-stop window or count a sibling's job", async () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  const jobs = new BackgroundCommandsRepo(db);
  for (const { runId } of [f.first, f.second]) {
    jobs.insert({
      id: randomUUID(),
      botId: f.bot.id,
      conversationId: f.runs.get(runId)?.conversationId ?? null,
      groupId: null,
      runId,
      toolCallId: randomUUID(),
      command: "test",
      logPath: "test.log",
      startedAt: new Date().toISOString(),
    });
  }
  f.runs.finish(f.first.runId, "done", "completed");
  db.prepare("UPDATE runs SET finished_at=? WHERE id=?").run(
    new Date(Date.now() - 3000).toISOString(),
    f.first.runId,
  );
  expect(f.batch().map((item) => item.backgroundCount)).toEqual([1, 1]);
  expect(await f.control({ ...f.first, action: "stop" })).toEqual({
    state: "stale",
    backgroundCount: 1,
  });
  expect(f.userStop).not.toHaveBeenCalled();
  expect(jobs.unsettledFor(f.source.id)).toBe(2);
  // Just ended during a stop: use the existing late-stop path, but don't claim process exit.
  f.runs.finish(f.second.runId, "done", "completed");
  db.prepare("UPDATE runs SET finished_at=? WHERE id=?").run(
    new Date(Date.now() - 1000).toISOString(),
    f.second.runId,
  );
  expect(await f.control({ ...f.second, action: "stop" })).toEqual({
    state: "stale",
    backgroundCount: 1,
  });
  expect(f.userStop.mock.calls).toEqual([[f.second.runId]]);
});

it("keeps the target on hold and withdraws only its live card on correction", async () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  const run = f.runs.get(f.first.runId);
  if (!run) throw new Error("missing target");
  const tool = new ToolCallsRepo(db).create({
    messageId: run.messageId,
    toolCallId: "command",
    tool: "run_command",
    summary: "Approve command",
  });
  new ApprovalsRepo(db).create({
    botId: f.bot.id,
    runId: run.id,
    messageId: run.messageId,
    toolCallId: tool.toolCallId,
    category: "run_command",
    risk: "normal",
    title: tool.summary,
    facts: [],
    canRemember: false,
    isolation: { available: true },
  });
  expect(f.batch().find((item) => item.runId === run.id)?.status).toBe("waiting");
  expect((await f.control({ ...f.first, action: "resume", revision: "Only draft" })).state).toBe(
    "unsupported",
  );
  expect(f.withdrawForCorrection.mock.calls).toEqual([[run.id]]);
  expect(f.holds.has(run.id)).toBe(true);
  expect(f.append).not.toHaveBeenCalled();
  expect(f.userStop).not.toHaveBeenCalled();
});

it("never credits an unrelated successful turn in the dispatched Bot's topic", () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  const original = f.runs.get(f.first.runId);
  const dispatch = f.repo.open().find((item) => item.id === f.first.dispatchId);
  if (!original || !dispatch) throw new Error("missing dispatch");
  f.runs.finish(original.id, "error", "failed");
  const unrelated = f.start(original.botId, original.conversationId);
  const messages = new MessagesRepo(db);
  messages.update(unrelated.messageId, { status: "done", content: "Unrelated success" });
  f.runs.finish(unrelated.id, "done", "completed");
  f.follower.check(dispatch);
  f.follower.check(dispatch);
  expect(f.repo.get(dispatch.id)).toMatchObject({ status: "failed", summary: "", outputs: [] });
  // A card written by an older version must be checked before reading it aloud, too.
  f.repo.settle(dispatch.id, "done", "Unrelated success", ["Unrelated file"]);
  expect(f.batch().find((item) => item.id === dispatch.id)).toMatchObject({
    status: "failed",
    summary: "",
    outputs: [],
  });
  const resumed = f.start(original.botId, original.conversationId);
  new RunRecoveryRepo(db).record(resumed.id, { resumedFrom: original.id, rootRunId: original.id });
  expect(f.follower.observe(dispatch).status).toBe("working");
  messages.update(resumed.messageId, { status: "done", content: "Actual continuation" });
  f.runs.finish(resumed.id, "done", "completed");
  expect(f.follower.observe(dispatch)).toEqual({
    status: "done",
    summary: "Actual continuation",
    outputs: [],
  });
});
