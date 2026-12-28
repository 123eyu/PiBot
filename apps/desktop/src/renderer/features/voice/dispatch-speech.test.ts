import { createTranslator } from "@pibot/i18n";
import type { PiDispatchTarget } from "@pibot/protocol";
import { expect, it, vi } from "vitest";
import { controlFromSpeech, dispatchIntent } from "./dispatch-speech.ts";

const topic = { botId: "pi", conversationId: "here" };
const t = createTranslator("zh");
function receipt(id: string, title: string, targetName: string): PiDispatchTarget {
  return {
    id,
    title,
    targetName,
    targetId: `bot-${id}`,
    targetKind: "bot",
    messageId: "message",
    runId: `run-${id}`,
    toolCallId: `tool-${id}`,
    targetConversationId: `topic-${id}`,
    status: "working",
    summary: "",
    outputs: [],
    createdAt: new Date(0).toISOString(),
    finishedAt: null,
    paused: false,
    backgroundCount: 0,
  };
}
const first = receipt("a", "查最近反馈", "小查");
const second = receipt("b", "写介绍", "小营");
const tasks = [first, second];

it.each([
  ["只停第二项", "stop", "b"],
  ["Pi，停止写介绍，反馈继续查", "stop", "b"],
  ["停写介绍，查最近反馈继续", "stop", "b"],
  ["让小营停", "stop", "b"],
  ["小营先等一下，反馈继续查", "pause", "b"],
  ["第二项先等一下", "pause", "b"],
  ["继续第一项", "resume", "a"],
  ["Pi, pause the second task.", "pause", "b"],
  ["Stop task 1", "stop", "a"],
])("targets a named or numbered receipt: %s", (text, action, id) => {
  expect(dispatchIntent(text, "Pi", tasks)).toEqual({ action, ids: [id] });
});

it("keeps edits and resume together and does not interpret questions, approval or dictation as control", () => {
  expect(dispatchIntent("第二项只写三句话，继续", "Pi", tasks)).toEqual({
    action: "resume",
    ids: ["b"],
    revision: "只写三句话",
  });
  expect(dispatchIntent("让小营继续，只写草稿", "Pi", tasks)).toEqual({
    action: "resume",
    ids: ["b"],
    revision: "只写草稿",
  });
  for (const text of [
    "继续第二项？",
    "把“只停第二项”写进文档",
    "不要停止第二项",
    "如果让小营停",
    "停",
    "同意",
    "关闭麦克风",
    "停止播报",
    "退下",
    "stop reading",
    "只停第二项以外的任务",
  ])
    expect(
      dispatchIntent(text, "Pi", [...tasks, receipt("c", "播报", "Reading")]),
      text,
    ).toBeUndefined();
  expect(dispatchIntent("两件事现在怎么样？", "Pi", tasks)).toEqual({ action: "progress" });
  expect(dispatchIntent("全部停下", "Pi", tasks)).toEqual({ action: "stop", ids: ["a", "b"] });
});

it("does not pick the first of duplicate names, missing ordinals or unclear references", () => {
  for (const text of ["让小营停", "停那个", "暂停第三项", "停止第二项，继续第二项"])
    expect(dispatchIntent(text, "Pi", [{ ...first, targetName: "小营" }, second]), text).toEqual({
      action: "clarify",
    });
});

function mockHost(batch: PiDispatchTarget[], result = "paused") {
  const call = vi.fn(async (method: string, _args: unknown) => {
    if (method === "teams.dispatchBatch") return batch;
    if (result === "lost") throw new Error("disconnected");
    return { state: result, backgroundCount: 1 };
  });
  return { peer: { call } as unknown as Parameters<typeof controlFromSpeech>[0], call };
}

it("rechecks receipt order and run identity, including a session closed during lookup", async () => {
  const intent = { action: "stop" as const, ids: ["b"] };
  for (const batch of [
    [second, first],
    [first],
    [first, { ...second, runId: "replacement" }],
    [],
  ]) {
    const { peer, call } = mockHost(batch);
    expect(await controlFromSpeech(peer, topic, tasks, intent, () => true, t)).toContain("变化");
    expect(call).toHaveBeenCalledTimes(1);
  }
  const { peer, call } = mockHost(tasks);
  await controlFromSpeech(peer, topic, tasks, intent, () => call.mock.calls.length === 0, t);
  expect(call).toHaveBeenCalledTimes(1);
});

it("queries status without sending work, speaks no outputs and never treats missing evidence as done", async () => {
  const batch = [
    { ...first, status: "waiting" as const, summary: "private" },
    { ...second, status: "done" as const, runId: null },
  ];
  const { peer, call } = mockHost(batch);
  const report = await controlFromSpeech(peer, topic, batch, { action: "progress" }, () => true, t);
  expect(report).toContain("等你确认");
  expect(report).toContain("还没核实");
  expect(report).not.toMatch(/private|已完成/);
  expect(call).toHaveBeenCalledTimes(1);
});

it("issues one scoped RPC, confirms against its result, never retries or starts another run", async () => {
  for (const result of ["paused", "lost", "unsupported"]) {
    const { peer, call } = mockHost(tasks, result);
    const report = await controlFromSpeech(
      peer,
      topic,
      tasks,
      { action: "pause", ids: ["b"] },
      () => true,
      t,
    );
    expect(call.mock.calls).toEqual([
      ["teams.dispatchBatch", topic],
      ["teams.controlDispatch", { ...topic, dispatchId: "b", runId: "run-b", action: "pause" }],
    ]);
    expect(report).toContain(
      result === "lost" ? "还没核实" : result === "paused" ? "后续操作已暂停" : "打开原话题",
    );
    if (result !== "lost") expect(report).toContain("尚未确认退出");
  }
});

it("cannot resume a terminal receipt", async () => {
  const { peer, call } = mockHost([first, { ...second, status: "stopped" }]);
  const report = await controlFromSpeech(
    peer,
    topic,
    tasks,
    { action: "resume", ids: ["b"] },
    () => true,
    t,
  );
  expect(report).toContain("已停止");
  expect(call).toHaveBeenCalledTimes(1);
});
