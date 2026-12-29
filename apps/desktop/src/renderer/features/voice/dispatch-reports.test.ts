import type { PiDispatchTarget } from "@pibot/protocol";
import { expect, it, vi } from "vitest";
import { DispatchReports } from "./use-dispatch-reports.ts";
import { confirmName, nameSuggestion, reviewDelegation } from "./voice-names.ts";

const time = (ms: number) => new Date(ms).toISOString();
const done: PiDispatchTarget = {
  id: "one",
  title: "销量",
  targetName: "小数",
  targetId: "bot",
  targetKind: "bot",
  messageId: "batch",
  runId: "run",
  toolCallId: "tool",
  targetConversationId: "target",
  status: "done",
  summary: "总计 45 杯，日均 15 杯。",
  outputs: [],
  createdAt: time(200),
  finishedAt: time(300),
  paused: false,
  backgroundCount: 0,
};
it("reports a fresh completion once, omitting results already requested explicitly", () => {
  using clock = vi.spyOn(Date, "now").mockReturnValue(100);
  const reports = new DispatchReports();
  reports.observe("batch", [{ ...done, status: "working", finishedAt: null }]);
  expect(reports.take("batch")).toEqual([]);
  const other = { ...done, id: "other" };
  reports.observe("batch", [done, other]);
  reports.read(other);
  expect(reports.take("another")).toEqual([]);
  expect(reports.take("batch")).toEqual([done]);
  reports.observe("batch", [done, other]);
  expect(reports.take("batch")).toEqual([]);
  clock.mockReturnValue(500);
  reports.observe("batch", [{ ...done, id: "three" }]);
  reports.reset();
  expect(reports.take("batch")).toEqual([]);
});
it("does not read historical, sensitive, incomplete, withdrawn or muted replies", () => {
  using clock = vi.spyOn(Date, "now").mockReturnValue(100);
  const reports = new DispatchReports();
  reports.listen(true, 0);
  for (const item of [
    { ...done, createdAt: time(20) },
    { ...done, messageId: "other" },
    { ...done, runId: null },
    { ...done, summary: "https://example.org/private" },
    { ...done, finishedAt: null },
  ]) {
    reports.observe("batch", [item]);
    expect(reports.take("batch")).toEqual([]);
  }
  reports.observe("batch", [done]);
  reports.observe("batch", []);
  expect(reports.take("batch")).toEqual([]);
  reports.observe("batch", [done]);
  clock.mockReturnValue(400);
  reports.listen(false, 0);
  reports.listen(true, 0);
  reports.observe("batch", [done]);
  expect(reports.take("batch")).toEqual([]);
});
it("offers one name correction without guessing a quantity, a second recipient or consent", () => {
  const text = "请把这道题交给小树去做。周一十二杯，周二十八杯。";
  expect(nameSuggestion(text, ["小数", "小莹"])).toEqual({
    name: "小数",
    corrected: text.replace("小树", "小数"),
  });
  for (const names of [["小树", "小数"], ["小数", "小叔"], ["小数", "小数"], ["小莹"]])
    expect(nameSuggestion(text, names)).toBeUndefined();
  for (const request of [
    "交给小树，写石板介绍",
    "交给小树，交给小莹。",
    "复述，交给小树。",
    "交给小树，写十本介绍。",
  ])
    expect(nameSuggestion(request, ["小数", "小莹"])).toBeUndefined();
  expect(confirmName("按这个名字派发。")).toBe(true);
  for (const answer of [
    "同意",
    "不行",
    "是的",
    "按这个名字派发吗？",
    "“按这个名字派发”",
    "别按这个名字派发",
  ])
    expect(confirmName(answer)).toBe(false);
});

it("stages ambiguous dictation for manual review without silently changing a name or count", () => {
  const names = ["小数", "小莹"];
  for (const line of [
    "请把这道题交给小叔去做。",
    "第一件事交给小树，第二件事交给小莹。",
    "交给小莹，写《石板奶茶店开业介绍》。",
    "让小英写十版介绍。",
  ])
    expect(reviewDelegation(line, names), line).toBe(true);
  for (const line of [
    "请把这道题交给小数去做。",
    "交给小莹，写十版奶茶店开业介绍。",
    "复述，交给小树。",
    "刚才交给小叔的事进度如何？",
  ])
    expect(reviewDelegation(line, names), line).toBe(false);
  expect(reviewDelegation("交给小树做。", [...names, "小树"])).toBe(false);
});
