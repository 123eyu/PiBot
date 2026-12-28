import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { CapabilityContext, RegisterRpc, ToolRunContext } from "@pibot/brain/kit";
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
import { DispatchFollower, dispatchWork, receiptExcerpt } from "./dispatch.ts";
import { registerDispatchControl } from "./dispatch-control.ts";
import { dispatchPolicy } from "./dispatch-policy.ts";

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
  const withdrawDrafts = vi.fn();
  const ctx = {
    db,
    local: {
      deps: { db },
      reviews: { profile: () => undefined },
      computerUse: { taskHold },
      yolo: {
        set: vi.fn(async (id: string, on: boolean) => new ConversationYoloRepo(db).set(id, on)),
      },
      drafts: { withdrawForCorrection: withdrawDrafts },
      approvals: { withdrawForCorrection, audit: { append: vi.fn() } },
    },
    chat: { userStop, append, currentLanguage: () => "zh" },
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
    ctx,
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
    withdrawDrafts,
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

it("revokes task-only auto-approval before a length edit without changing a sibling or reauthorizing", async () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  const repo = new ConversationYoloRepo(db);
  const target = f.runs.get(f.second.runId)?.conversationId;
  const sibling = f.runs.get(f.first.runId)?.conversationId;
  if (!target || !sibling) throw new Error("missing topics");
  repo.set(target, true);
  repo.set(sibling, true);
  const edit = { ...f.second, action: "resume" as const, revision: "只写三句话" };
  expect((await f.control({ ...edit, revision: "只写三句话，然后发送" })).state).toBe(
    "unsupported",
  );
  expect(repo.active(target)).toBe(true);
  expect(f.append).not.toHaveBeenCalled();
  expect(await f.control(edit)).toMatchObject({ state: "resumed", autoApprovalOff: true });
  expect(repo.active(target)).toBe(false);
  expect(repo.active(sibling)).toBe(true);
  expect(f.append).toHaveBeenCalledTimes(1);
  expect(f.append).toHaveBeenCalledWith(
    expect.objectContaining({ runId: f.second.runId, text: "只写三句话" }),
  );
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
  expect(f.withdrawDrafts.mock.calls).toEqual([[run.id]]);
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

it.each(["bot", "group"] as const)(
  "rejects a %s follow-up before approval and at execution, without opening a new topic",
  async (kind) => {
    using db = new DatabaseSync(":memory:");
    const f = fixture(db);
    const { ctx, follower, source, topic } = f;
    const context = {
      ...topic,
      runId: source.id,
      messageId: source.messageId,
      language: "zh",
    } as ToolRunContext;
    const signal = new AbortController().signal;
    const input = { [kind]: f.bot.name, title: "催问", task: "询问进度" };
    const setRequest = (content: string) => {
      if (!source.userMessageId) throw new Error("missing source");
      new MessagesRepo(db).update(source.userMessageId, {
        content,
        usage: { inputOrigin: "phone" },
      });
    };
    setRequest("第二项呢？");
    const prepared = dispatchPolicy(ctx, follower, kind, context, input, signal);
    const result = await prepared.inspect?.();
    expect(result).toMatchObject({ refusal: "dispatch_follow_up" });
    expect(result?.refusalText).toContain("#2=working");
    expect(result?.refusalText).not.toContain(f.bot.name);
    const call = { id: randomUUID(), tool: `send_to_${kind}`, input };
    const execute = () => dispatchWork(ctx, follower, kind, context, call, signal, undefined);
    await expect(execute()).resolves.toMatchObject({ isError: true, text: result?.refusalText });
    await f.control({ ...f.first, action: "stop" });
    await f.control({ ...f.second, action: "pause" });
    const changed = await execute();
    expect(changed.text).toContain("=stopped");
    expect(changed.text).toContain("=paused");
    setRequest("请让小数去问一下，第二项呢？");
    expect(dispatchPolicy(ctx, follower, kind, context, input, signal).inspect).toBeUndefined();
    setRequest("交给小数处理，周二十八杯。");
    input.task = "周二8杯";
    expect(
      await dispatchPolicy(ctx, follower, kind, context, input, signal).inspect?.(),
    ).toMatchObject({ refusal: "dispatch_quantity_mismatch" });
    await expect(execute()).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining("18 杯"),
    });
    expect(f.repo.countForRun(source.id)).toBe(2);
    // An addition changes the request only once it has actually reached the model.
    new MessagesRepo(db).create({
      conversationId: topic.conversationId,
      role: "user",
      content: "结果出来了吗？",
      status: "done",
      runId: source.id,
      usage: {
        appendFingerprint: "owner",
        chatAddition: { state: "received", mode: "steer", requestId: randomUUID() },
      },
    });
    db.prepare("UPDATE pi_dispatches SET target_run_id = NULL WHERE pi_run_id = ?").run(source.id);
    const stale = await execute();
    expect(stale.text).toContain("#1=unverified");
    expect(stale.text).not.toContain("working");
  },
);

it("selects the final result before clipping a long model preamble or table", () => {
  const reply =
    "The user is asking for totals.\n" +
    " . ".repeat(150) +
    "\n**已知条件**\n| 星期 | 销量 |\n| 周一 | 12 |\n**结果**\n- 三天总销量：**45 杯**\n- 日均销量：**15 杯**";
  expect(receiptExcerpt(reply)).toBe("- 三天总销量：45 杯 - 日均销量：15 杯");
  expect(receiptExcerpt("<think>draft</think>\n\nFinal answer:\nDone")).toBe("Done");
  expect(receiptExcerpt("<think>unfinished")).toBe("");
  expect(receiptExcerpt("The user is asking for totals.")).toBe("");
  expect(
    receiptExcerpt("I'm ready to help. What data or analysis task would you like to work on?"),
  ).toBe("");
  expect(receiptExcerpt("你好，有什么可以帮你的吗？")).toBe("");
  expect(receiptExcerpt("I'm ready to help. Total 120.")).toBe("I'm ready to help. Total 120.");
  expect(receiptExcerpt("收到，我将核对这批数据。")).toBe("");
  expect(receiptExcerpt("我将核对数据。结果为 18。")).toContain("18");
  expect(receiptExcerpt("The user is asking for prose.\n\n【开业公告】\n欢迎光临。")).toBe(
    "欢迎光临。",
  );
  expect(receiptExcerpt("The user wants a reply.\n【正文】\n山风轻柔。\n夜色微凉。")).toBe(
    "山风轻柔。 夜色微凉。",
  );
  expect(receiptExcerpt("今日已完成。")).toBe("今日已完成。");
});

it.each(["user", "phone", "acp", "stopped", "unrelated"] as const)(
  "delivers a verified result to the original Pi DM once: %s",
  (origin) => {
    using db = new DatabaseSync(":memory:");
    const f = fixture(db);
    const store = new MessagesRepo(db);
    const target = f.runs.get(f.first.runId);
    const item = f.repo.open().find((x) => x.id === f.first.dispatchId);
    if (!target || !item || !f.source.userMessageId) throw new Error("missing run");
    store.update(f.source.userMessageId, {
      usage: { inputOrigin: origin === "stopped" ? "user" : origin },
    });
    store.update(f.source.messageId, { status: "done", content: "已派发。" });
    if (origin === "stopped") f.runs.finish(f.source.id, "aborted", "user_stopped");
    else f.runs.finish(f.source.id, "done", "completed");
    store.update(target.messageId, {
      status: "done",
      content: "**结果**\n合计 45 杯，日均 15 杯。",
    });
    f.runs.finish(target.id, "done", "completed");
    const newTopic = new ConversationsRepo(db).create({ botId: f.topic.botId });
    new ConversationsRepo(db).switchTopic(f.topic.botId, newTopic.id);
    f.follower.check(item);
    f.follower.check(item);
    f.follower.check(item);
    expect(store.list(newTopic.id)).toHaveLength(0);
    const delivered = store.list(f.topic.conversationId).filter((m) => m.content.includes("45 杯"));
    const permitted = origin === "user" || origin === "phone";
    expect(delivered).toHaveLength(permitted ? 1 : 0);
    if (permitted) {
      expect(delivered[0]).toMatchObject({
        role: "assistant",
        botId: f.topic.botId,
        runId: f.source.id,
        usage: { piDispatchResult: item.id },
      });
      expect(delivered[0]?.content).toContain("日均 15 杯");
      expect(f.ctx.peer.emit).toHaveBeenCalledWith(
        "chat.message",
        expect.objectContaining({
          conversationId: f.topic.conversationId,
          messageId: delivered[0]?.id,
        }),
      );
    }
    expect(f.repo.countForRun(f.source.id)).toBe(2);
  },
);

it("puts a Bot's numeric conclusions before the intermediate table on the card and in Pi's reply", () => {
  expect(
    receiptExcerpt(
      "**销量结果**\n|日期|销量|\n|周二|18杯|\n- **总销量**: 45 杯\n- **日均销量**: 15 杯",
    ),
  ).toBe("总销量: 45 杯，日均销量: 15 杯");
});

it("keeps an explicit result when a file verification closes the same run", () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  const target = f.runs.get(f.first.runId);
  if (!target) throw new Error("missing target");
  const store = new MessagesRepo(db);
  store.update(target.messageId, {
    status: "done",
    content: "**结果：总销量 45 杯，日均 15 杯。**",
  });
  const last = store.create({
    botId: f.bot.id,
    conversationId: target.conversationId,
    runId: target.id,
    role: "assistant",
    content: "文件已经检查完成。",
    status: "done",
  });
  db.prepare("UPDATE runs SET message_id=? WHERE id=?").run(last.id, target.id);
  f.runs.finish(target.id, "done", "completed");
  expect(f.repo.botEvidence(f.first.dispatchId)?.summary).toContain("日均 15 杯");
  store.update(last.id, { status: "done", content: "前一次结果有误，文件已更正。" });
  expect(f.repo.botEvidence(f.first.dispatchId)?.summary).not.toContain("日均 15 杯");
});

it("does not count a printed function envelope as a completed handoff", () => {
  using db = new DatabaseSync(":memory:");
  const f = fixture(db);
  const store = new MessagesRepo(db);
  const target = f.runs.get(f.first.runId);
  const item = f.repo.open().find((x) => x.id === f.first.dispatchId);
  if (!target || !item) throw new Error("missing receiver");
  store.update(target.messageId, {
    status: "done",
    content:
      "I will look into that.\n<tool_call>\n<function=read_file>\n<parameter=path>private</parameter>\n</function></tool_call>",
  });
  f.runs.finish(target.id, "done", "completed");
  expect(f.follower.observe(item)).toEqual({ status: "failed", summary: "", outputs: [] });
});

it("keeps totals and rates with compound units instead of flattening the table and formula", () => {
  const result =
    "## 统计\n| 日期 | 单量 |\n|---|---|\n| 周一 | 30 单 |\n\n**两天总数：** 72 单  \n**日均：** 36.0 单/天\n---\n算法说明：72 ÷ 2";
  expect(receiptExcerpt(result)).toBe("两天总数： 72 单，日均： 36.0 单/天");
  expect(receiptExcerpt("| 类别 | 件数 |\n|---|---|\n| A | 6 |")).toBe("类别，件数； A，6；");
});

it("extracts only explicit right-hand values from labelled arithmetic after a table", () => {
  const answer =
    "I'll present the results.\n|日期|金额|\n|---|---|\n|周一|7元|\n- **总金额：** 7 + 11 = 18 元\n- **日均金额：** 18 ÷ 2 = 9.0 元/天";
  expect(receiptExcerpt(answer)).toBe("总金额：18 元，日均金额：9.0 元/天");
  expect(receiptExcerpt(answer.replace("= 9.0", ""))).not.toContain("日均金额：9.0");
  expect(receiptExcerpt(answer.replace("18 ÷ 2 = 9.0", "18 ÷ 2 = 8 至 10"))).not.toBe(
    "总金额：18 元，日均金额：8 元/天",
  );
});
