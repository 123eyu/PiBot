import { expect, it } from "vitest";
import { asksForCard, demonstrationCard, requestAfterStop } from "./card-request.ts";

it("bounds explicit questions to the choice itself", () => {
  for (const input of [
    "请展示一张确认卡",
    "来个允许还是拒绝的选择",
    "发我一个审批。",
    "请用选择卡问我要哪个颜色",
    "Show a yes or no dialog",
  ])
    expect(asksForCard(input), input).toBe(true);
  for (const input of [
    "给我写一份审批流程说明",
    "查一下审批进度",
    "翻译这句话，给我一个选择卡",
    "不要给我发选择卡",
    "继续上个任务",
    "请分析第一季度的订单",
  ])
    expect(asksForCard(input), input).toBe(false);
});
it("uses an ordinary card only for a standalone example", () => {
  expect(demonstrationCard("展示一张允许或拒绝的审批卡。")?.options.map((o) => o.label)).toEqual([
    "允许",
    "拒绝",
  ]);
  expect(demonstrationCard("给我一个同意或不同意的审批。")?.options.map((o) => o.label)).toEqual([
    "同意",
    "不同意",
  ]);
  expect(demonstrationCard("给我一个审批卡，确认是否删除文件")).toBeUndefined();
});

it("isolates the next request after an explicit stop, keeping explicit resumes", () => {
  expect(requestAfterStop("继续吧。", "user_stopped")).toBe(false);
  expect(requestAfterStop("订单呢？", "stop")).toBe(false);
  expect(requestAfterStop("继续讨论其他事情", "user_stopped")).toBe(true);
});
