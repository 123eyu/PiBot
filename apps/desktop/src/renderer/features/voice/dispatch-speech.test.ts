import { createTranslator } from "@pibot/i18n";
import type { PiDispatchTarget } from "@pibot/protocol";
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { assert, expect, it, onTestFinished, vi } from "vitest";
import {
  controlFromSpeech,
  dispatchIntent,
  dispatchSummary,
  spokenFigures,
} from "./dispatch-speech.ts";
import { DispatchReports, useDispatchReports } from "./use-dispatch-reports.ts";
import { useDispatchSpeech } from "./use-dispatch-speech.ts";

const hookPeer = { call: vi.fn(), on: vi.fn() };
vi.mock("@pibot/renderer-kit", () => ({ useRpc: () => ({ peer: hookPeer }), useT: () => t }));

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
  ["第一项也停吧。", "stop", "a"],
  ["第一项也停罢。", "stop", "a"],
  ["第二项先停罢。", "pause", "b"],
  ["第二件先等一下啦。", "pause", "b"],
  ["第二项，稍等一下吧。", "pause", "b"],
  ["第二项先等一等吧", "pause", "b"],
  ["第二项也继续吧", "resume", "b"],
  ["只停第二项", "stop", "b"],
  ["停，第二项。", "stop", "b"],
  ["停一下，第二项。", "pause", "b"],
  ["暂停一下，第二件事。", "pause", "b"],
  ["只停止第二件事。", "stop", "b"],
  ["Pi，停止写介绍，反馈继续查", "stop", "b"],
  ["停写介绍，查最近反馈继续", "stop", "b"],
  ["让小营停", "stop", "b"],
  ["小营先等一下，反馈继续查", "pause", "b"],
  ["第二项先等一下", "pause", "b"],
  ["第二项，先等一下。", "pause", "b"],
  ["第二项，先停。", "pause", "b"],
  ["Pi，第二项。先等一下。", "pause", "b"],
  ["小营，先等一下。", "pause", "b"],
  ["第二项，取消。", "stop", "b"],
  ["第二项，停。", "stop", "b"],
  ["小营，停止。", "stop", "b"],
  ["只停第 2 项。", "stop", "b"],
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
    "取消",
    "Pi，取消。",
    "Pi，如果第二项，先等一下。",
    "第二项，如果改成三句话，继续。",
    "第二项只写三句话，如果可以就继续。",
    "把「第二项，先等一下」这句话念出来。",
    "今天天气怎么样？",
    "如果结果出来了吗",
    "第二项，先等一下？",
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
  for (const text of ["让小营继续", "听那个", "暂停第三项", "停止第二项，继续第二项"])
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

it("holds only matching recipients during a clear stop with an ambiguous target", async () => {
  const both = [{ ...first, targetName: "小营" }, second];
  const batch = [...both, receipt("c", "统计", "小林")];
  for (const text of ["让小营停", "小营，先等一下。", "停那个"]) {
    const intent = dispatchIntent(text, "Pi", batch);
    assert(intent);
    const { peer, call } = mockHost(batch);
    const result = await controlFromSpeech(peer, topic, batch, intent, () => true, t);
    const ids = text === "停那个" ? ["a", "b", "c"] : ["a", "b"];
    expect(call.mock.calls.slice(1).map(([method, args]) => [method, args])).toEqual(
      ids.map((id) => [
        "teams.controlDispatch",
        { ...topic, dispatchId: id, runId: `run-${id}`, action: "pause" },
      ]),
    );
    expect(result).toContain("请说");
    const stale = mockHost([...batch].reverse());
    expect(await controlFromSpeech(stale.peer, topic, batch, intent, () => true, t)).toContain(
      "变化",
    );
    expect(stale.call).toHaveBeenCalledTimes(1);
  }
  const intent = dispatchIntent("停那个", "Pi", both);
  assert(intent);
  const { peer, call } = mockHost([{ ...first, targetName: "小营", paused: true }, second], "lost");
  const report = await controlFromSpeech(peer, topic, both, intent, () => true, t);
  expect(call).toHaveBeenCalledTimes(2);
  expect(report).toContain("还没核实");
  expect(report).toContain("请说");
  for (const text of [
    "让小营继续",
    "小营的任务怎么样了？",
    "听那个",
    "不要停那个",
    "如果我说停那个",
    "复述“停那个”",
    "停那个？",
    "停止第二项，继续第二项",
  ])
    expect(dispatchIntent(text, "Pi", batch)?.action, text).not.toBe("pause");
});

it("warns that ambiguous and stale commands leave tasks running without controlling any run", async () => {
  for (const [language, warning] of [
    ["zh", "手动停止"],
    ["en", "manually"],
  ] as const) {
    const translate = createTranslator(language);
    const { peer, call } = mockHost([second, first]);
    const ask = await controlFromSpeech(
      peer,
      topic,
      tasks,
      { action: "clarify" },
      () => true,
      translate,
    );
    expect(ask).toContain(warning);
    expect(call).not.toHaveBeenCalled();
    const stop = { action: "stop" as const, ids: [second.id] };
    const stale = await controlFromSpeech(peer, topic, tasks, stop, () => true, translate);
    expect(stale).toContain(warning);
    expect(call.mock.calls.map(([method]) => method)).toEqual(["teams.dispatchBatch"]);
  }
});

it("rechecks receipt order and run identity, including a session closed during lookup", async () => {
  const intent = { action: "stop" as const, ids: ["b"] };
  for (const batch of [
    [second, first],
    [first],
    [first, { ...second, runId: "replacement" }],
    [first, { ...second, targetId: "changed" }],
    [first, { ...second, targetConversationId: "changed" }],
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

const numbers = receipt("n", "统计销量", "小数");
const completed: PiDispatchTarget = {
  ...numbers,
  status: "done",
  finishedAt: new Date(1000).toISOString(),
  summary: "**总计 45 杯**，日均 15 杯。",
  outputs: ["private-sales.xlsx"],
};

it.each([
  "第二项呢？",
  "第2项现在进行到哪里了？",
  "小数的任务怎么样了？",
  "小数的进度呢？",
  "小数的结果是什么？",
  "把小数的结果直接告诉我。",
  "刚才交给小数的事，现在做到哪一步了？如果没完成，就告诉我还在等什么。",
  "刚才交给小叔的事，现在做到哪一步了？如果没完成，就告诉我，还在等什么。",
])("checks only the requested fresh receipt without sending another message: %s", async (text) => {
  const snapshot = [first, numbers];
  const intent = dispatchIntent(text, "Pi", snapshot);
  expect(intent).toEqual({ action: "progress", ids: ["n"] });
  if (!intent) throw new Error(text);
  const { peer, call } = mockHost([first, completed]);
  const onRead = vi.fn();
  const reply = await controlFromSpeech(peer, topic, snapshot, intent, () => true, t, onRead);
  expect(onRead.mock.calls).toEqual([[completed]]);
  expect(reply).toContain("第 2 项，小数，已完成");
  expect(reply).toContain("总计 45 杯，日均 15 杯");
  expect(reply).not.toMatch(/小查|private-sales/);
  expect(call.mock.calls).toEqual([["teams.dispatchBatch", topic]]);
});

it.each(["结果出来了吗？", "两件事现在怎么样？", "任务进度如何？", "做到哪一步了？"])(
  "keeps progress questions local, even while the first receipt is loading: %s",
  (text) => {
    expect(dispatchIntent(text, "Pi", [])).toEqual({ action: "progress" });
  },
);

it("does not guess ambiguous or missing targets and never treats a negation as consent to resume", () => {
  for (const text of [
    "第三项呢？",
    "小数的任务怎么样了？",
    "小数只写三句话，继续。",
    "第二项只写三句话，不要继续。",
    "第二项只写三句话，等我说继续。",
    "第二项只写三句话，第一项继续。",
    "第二项，先等一下，第一项也停止。",
  ]) {
    expect(dispatchIntent(text, "Pi", [numbers, { ...second, targetName: "小数" }]), text).toEqual({
      action: "clarify",
    });
  }
});

it("requires explicit continuation, then revises only the chosen original run", async () => {
  const { peer, call } = mockHost([first, { ...second, paused: true }], "resumed");
  expect(dispatchIntent("第二项之写三句话，继续。", "Pi", tasks)).toEqual({
    action: "resume",
    ids: ["b"],
    revision: "只写三句话",
  });
  for (const text of ["知庭第二项。", "只听第二件事。", "指停第二项。"])
    expect(dispatchIntent(text, "Pi", tasks)).toEqual({ action: "clarify" });
  expect(dispatchIntent("让小营写三句话。", "Pi", tasks)).toEqual({
    action: "revisionHint",
    ids: ["b"],
  });
  expect(dispatchIntent("让小营写三句话，继续。", "Pi", tasks)).toEqual({
    action: "resume",
    ids: ["b"],
    revision: "写三句话",
  });
  expect(dispatchIntent("只写三句话。", "Pi", tasks)).toEqual({ action: "clarify" });
  const hint = dispatchIntent("第二项只写三句话。", "Pi", tasks);
  expect(hint).toEqual({ action: "revisionHint", ids: ["b"] });
  if (!hint) throw new Error("missing revision hint");
  const report = await controlFromSpeech(peer, topic, tasks, hint, () => true, t);
  expect(report).toContain("还没修改");
  expect(report).toContain("继续");
  expect(call.mock.calls).toEqual([["teams.dispatchBatch", topic]]);
  const intent = dispatchIntent("第二项，只写三句话，继续。", "Pi", tasks);
  expect(dispatchIntent("第二项。只写三句话。继续。", "Pi", tasks)).toEqual(intent);
  expect(intent).toEqual({ action: "resume", ids: ["b"], revision: "只写三句话" });
  if (!intent) throw new Error("missing resume");
  await controlFromSpeech(peer, topic, tasks, intent, () => true, t);
  expect(call.mock.calls.slice(1)).toEqual([
    ["teams.dispatchBatch", topic],
    [
      "teams.controlDispatch",
      { ...topic, dispatchId: "b", runId: "run-b", action: "resume", revision: "只写三句话" },
    ],
  ]);
});

it("only speaks sanitized summaries for verified successful runs", () => {
  expect(dispatchSummary(completed)).toBe("总计 45 杯，日均 15 杯。");
  for (const status of ["waiting", "working", "failed", "stopped"] as const)
    expect(dispatchSummary({ ...completed, status })).toBe("");
  expect(dispatchSummary({ ...completed, runId: null })).toBe("");
  expect(dispatchSummary({ ...completed, finishedAt: null })).toBe("");
  for (const summary of [
    "验证码是 123456。",
    "The user wants me to write some prose.",
    "sales@example.com",
    "看 /Users/private/orders.csv",
    "https://example.com/private",
    "<think>内部推理</think>",
    "内容被 [redacted] 处理",
    `${"第一条。".repeat(50)}password: secret`,
  ])
    expect(dispatchSummary({ ...completed, summary })).toBe("");
});

it("limits name confusions to unambiguous read-only lookups", () => {
  for (const text of ["小叔，停。", "小叔继续。", "小叔只写一句，继续。"]) {
    expect(dispatchIntent(text, "Pi", [numbers]), text).toEqual({ action: "clarify" });
  }
  expect(
    dispatchIntent("小叔的任务怎么样了？", "Pi", [numbers, { ...second, targetName: "小树" }]),
  ).toEqual({ action: "clarify" });
  expect(
    dispatchIntent("小叔的任务怎么样了？", "Pi", [numbers, { ...second, targetName: "小叔" }]),
  ).toEqual({ action: "progress", ids: ["b"] });
});

it("does not mark a pending, hidden, or unfetched result as read", async () => {
  const hidden = { ...completed, summary: "验证码 123456" };
  const { peer } = mockHost([first, hidden]);
  const onRead = vi.fn();
  const reply = await controlFromSpeech(
    peer,
    topic,
    [first, hidden],
    { action: "progress" },
    () => true,
    t,
    onRead,
  );
  expect(reply).toContain("已完成");
  expect(reply).not.toContain("123456");
  expect(onRead).not.toHaveBeenCalled();
});

it("only reports current, matching snapshots after out-of-order refreshes and topic changes", async () => {
  const { window, document } = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  const pending: ((batch: PiDispatchTarget[]) => void)[] = [];
  hookPeer.call.mockImplementation(
    () => new Promise<PiDispatchTarget[]>((resolve) => pending.push(resolve)),
  );
  let changed!: (event: { messageId: string }) => void;
  const unsubscribe = vi.fn();
  hookPeer.on.mockImplementation((_event, listener) => {
    changed = listener;
    return unsubscribe;
  });
  const report = vi.fn();
  function Capture({ message }: { message: string }) {
    useDispatchSpeech("pi", "topic", message, "Pi", report);
    return null;
  }
  const host = document.querySelector("main");
  assert(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
  const show = (message: string) =>
    act(async () => root.render(createElement(Capture, { message })));
  await show("message");
  changed({ messageId: "other" });
  expect(pending).toHaveLength(1);
  changed({ messageId: "message" });
  await act(async () => pending[1]?.([completed]));
  await act(async () => pending[0]?.([numbers]));
  changed({ messageId: "message" });
  await act(async () => pending[2]?.([{ ...completed, messageId: "other" }]));
  changed({ messageId: "message" });
  await show("later");
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  await act(async () => pending[3]?.([completed]));
  const current = { ...numbers, messageId: "later" };
  await act(async () => pending[4]?.([current]));
  expect(report.mock.calls).toEqual([[[completed]], [[]], [[current]]]);
});

it("keeps spoken totals when the host flattened a Markdown table", () => {
  const summary =
    "根据数据，总计 45 杯，日均 15 杯。 --- 详细数据： | 日期 | 销量 | | 周二 | 18杯 |";
  expect(dispatchSummary({ ...completed, summary })).toContain("日均 15 杯");
  expect(
    dispatchSummary({
      ...completed,
      summary: "数据如下： | 日期 | 销量 | | 合计 | 45杯 | | 日均 | 15杯 |",
    }),
  ).toBe("合计 45杯，日均 15杯");
});

const tableFirst =
  "本周前三天销量统计（数据截至周三，共 3 天）： | 星期 | 销量 | |------|------| | 周一 | 12 杯 | | 周二 | 18 杯 | | 周三 | 15 杯 | - 总销量：45 杯 - 日均销量：15 杯（45 ÷ 3） 趋势上看，周二是峰值，日均正好落在 15 杯。";

it("speaks explicit results after a daily table without reading rows or guessing", () => {
  expect(dispatchSummary({ ...completed, summary: tableFirst })).toBe(
    "总销量 45 杯，日均销量 15 杯。",
  );
  for (const summary of [
    tableFirst.replace("15 杯（", "15 元（"),
    tableFirst.replace("15 杯（", "15 杯至 17 杯（"),
    tableFirst.replace("总销量：", "预计总销量："),
    `${tableFirst}数据有误。`,
    `${tableFirst} https://example.org/private`,
  ])
    expect(dispatchSummary({ ...completed, summary })).not.toContain("45");
});

it("queues speech only until Pi is idle and drops a muted or superseded completion", async () => {
  const { window, document } = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
  const host = document.querySelector("main");
  assert(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const reports = new DispatchReports();
  const speak = vi.fn(async (_s: string) => {});
  function Capture({
    message,
    busy,
    enabled,
    id,
  }: {
    message: string;
    busy: boolean;
    enabled: boolean;
    id: string;
  }) {
    useDispatchReports(
      reports,
      [{ ...completed, id, summary: tableFirst }],
      message,
      enabled,
      busy,
      0,
      speak,
    );
    return null;
  }
  const show = (busy: boolean, enabled = true, id = "first", message = "message") =>
    act(async () => root.render(createElement(Capture, { message, busy, enabled, id })));
  await show(true);
  vi.advanceTimersByTime(1200);
  expect(speak).not.toHaveBeenCalled();
  await show(false);
  vi.advanceTimersByTime(700);
  expect(speak).toHaveBeenCalledTimes(1);
  expect(speak.mock.calls[0]?.[0]).toBe("小数 已完成。总销量 45 杯，日均销量 15 杯。");
  await show(false);
  vi.advanceTimersByTime(700);
  await show(false, true, "second");
  await show(false, true, "second", "other");
  vi.advanceTimersByTime(700);
  await show(false, true, "third");
  await show(false, false, "third");
  await show(false, true, "third");
  vi.advanceTimersByTime(700);
  expect(speak).toHaveBeenCalledTimes(1);
});

it("reads a rate after a legacy flattened table without voicing the formula", () => {
  const summary =
    "本周出货 | 日期 | 件数 | | ------ | ------ | | 周三 | 9 件 | 三天总数： 42 件 日均： 14.0 件/天 --- 算法说明： 日均 = 42 ÷ 3";
  expect(dispatchSummary({ ...completed, summary })).toBe("三天总数 42 件，日均 14.0 件/天。");
});

it("reads labelled whole and fractional amounts without splitting the number at punctuation", () => {
  expect(spokenFigures("合计：98 份，日均：49.0 份/天")).toBe("合计98份，日均49份");
  expect(spokenFigures("日均金额：12.05 元/日")).toBe("日均金额12点零五元");
  expect(spokenFigures("总计：9.00 元，平均每天：4.50 元")).toBe("总计9元，平均每天4点五零元");
  expect(spokenFigures("版本 1.0，日均：3 至 5 元")).toBe("版本 1.0，日均：3 至 5 元");
});

it("binds a spoken edit to its resume without relying on ASR punctuation", () => {
  for (const text of ["让小营继续只写摘要。", "第二项继续，只写摘要", "继续第二项改成一段"]) {
    expect(dispatchIntent(text, "Pi", tasks)).toEqual({
      action: "resume",
      ids: ["b"],
      revision: text.includes("改成") ? "改成一段" : "只写摘要",
    });
  }
  for (const text of [
    "第二项继续只写摘要不要继续",
    "让小营继续，只写摘要，停止第一项",
    "让小营继续只写摘要再停掉第一项",
    "让小营继续，只写摘要别发",
    "让小营继续只写摘要不要发布",
  ]) {
    expect(dispatchIntent(text, "Pi", tasks), text).toEqual({ action: "clarify" });
  }
});

it("requires corroboration from the other branch before accepting a shortened title", () => {
  const reports = [first, receipt("b", "整理季度报表", "小林")];
  const command = "停止整理报表，反馈继续查";
  expect(dispatchIntent(command, "Pi", reports)).toEqual({ action: "stop", ids: ["b"] });
  expect(dispatchIntent("停止整理报表", "Pi", reports)).toEqual({ action: "clarify" });
  expect(dispatchIntent(command, "Pi", [...reports, receipt("c", "整理年度报表", "小吴")])).toEqual(
    { action: "clarify" },
  );
  expect(
    dispatchIntent(command, "Pi", [first, receipt("b", "不要整理季度报表", "小林")])?.action,
  ).not.toBe("stop");
  expect(dispatchIntent("听那个。", "Pi", tasks)).toEqual({ action: "clarify" });
  expect(dispatchIntent("听那个。", "Pi", [])).toBeUndefined();
});
