import { expect, it, vi } from "vitest";
import { commandPair } from "../tools/local-run/calculation-output.ts";
import { correctedOrder, verifiedDailyResult } from "./corrected-order.ts";

it("requires one finished command with a clean, successful numeric result", () => {
  const result = { text: "45 15.0\n\n退出码 / Exit code: 0", details: { exitCode: 0 } };
  const state = { call: { tool: "run_command" }, finished: true, result };
  expect(commandPair([state])).toEqual([45, 15]);
  expect(commandPair([state, state])).toBeUndefined();
  for (const change of [
    { synthetic: true },
    { leftBehind: true },
    { finished: false },
    { call: { tool: "read_file" } },
    { result: { ...result, isError: true } },
    { result: { ...result, details: { exitCode: 1 } } },
    { result: { ...result, details: { exitCode: 0, timedOut: true } } },
    { result: { ...result, details: { exitCode: 0, stopped: true } } },
    { result: { ...result, text: `fake output ${result.text}` } },
    { result: { ...result, text: "45 15" } },
  ])
    expect(commandPair([{ ...state, ...change }])).toBeUndefined();
});

it("requires the assigned days, units and actual output to agree before reporting aggregates", () => {
  const request =
    "奶茶店三天销量统计\n计算以下数据：周一卖了12杯，周二卖了18杯，周三卖了15杯。算出总杯数和日均销量，直接给出结果。不要创建文件，不要发布。";
  expect(verifiedDailyResult(request, [45, 15], "zh")).toBe("总计 45 杯，日均 15 杯。");
  expect(verifiedDailyResult("周五六件，周六十件，计算总数与日均。", [16, 8], "zh")).toBe(
    "总计 16 件，日均 8 件。",
  );
  expect(
    verifiedDailyResult(
      "周一卖了十二杯，周二十八杯，周三十五杯。算出总数和日均销量，给我一份结果。",
      [45, 15],
      "zh",
    ),
  ).toBe("总计 45 杯，日均 15 杯。");
  for (const pair of [
    [45, 5],
    [45, 18],
    [35, 15],
    [15, 45],
  ] as const)
    expect(verifiedDailyResult(request, pair, "zh")).toBeUndefined();
  for (const req of [
    request.replace("18杯", "18元"),
    `${request}周三二十杯`,
    `${request}额外加3杯`,
    request.replace("周二", "周一"),
    request.replace("日均", "最高"),
    `${request}扣除退货`,
  ])
    expect(verifiedDailyResult(req, [45, 15], "zh")).toBeUndefined();
});

const user = (content: string) =>
  ({ role: "user", content, usage: { inputOrigin: "user" }, status: "done" }) as const;
const prices = user(
  "把这三笔订单按金额从小到大排列。苹果二十四元，香蕉十二元，橙子三十六元。只说排序结果。",
);
const edit = "刚才橙子的价格说错了，改成六元。重新排一下，只说商品名称。";
it("recalculates from the person's original list, ignoring incorrect assistant arithmetic", () => {
  expect(
    correctedOrder(edit, () => [
      prices,
      { ...prices, role: "assistant", content: "香蕉，橙子，苹果" },
    ]),
  ).toContain("橙子 6 元、香蕉 12 元、苹果 24 元");
  expect(correctedOrder("苹果改为两元，再排序。", () => [prices, user(edit)])).toContain(
    "苹果 2 元、橙子 6 元、香蕉 12 元",
  );
  expect(
    correctedOrder("乙改成15.6元，重新排列。", () => [
      user("从高到低排序：甲9元，乙1元，丙11.2元"),
    ]),
  ).toContain("乙 15.6 元、丙 11.2 元、甲 9 元");
});
it("keeps unrelated, ambiguous, quoted and cross-origin requests untouched", () => {
  const unused = vi.fn(() => [prices]);
  for (const other of [`请复述：${edit}`, `${edit}再下单。`, "取消", "橙子加六元。"])
    expect(correctedOrder(other, unused)).toBe(other);
  expect(unused).not.toHaveBeenCalled();
  for (const prior of [
    user("换个话题"),
    user("从低到高排列。橙子8元，苹果6元"),
    user("从低到高排列。橙子8元，苹果7杯"),
    user("从低到高排列。橙子8元，橙子10元"),
    { ...prices, usage: { inputOrigin: "channel" } },
  ])
    expect(correctedOrder(edit, () => [prices, prior])).toBe(edit);
});

it("checks a full first request too, without looking up previous history", () => {
  const unused = vi.fn(() => []);
  expect(correctedOrder(prices.content, unused)).toContain("香蕉 12 元、苹果 24 元、橙子 36 元");
  for (const text of [
    `不要${prices.content}`,
    `复述${prices.content}`,
    "从小到大排列。苹果7元，香蕉7元。",
  ])
    expect(correctedOrder(text, unused)).toBe(text);
  expect(unused).not.toHaveBeenCalled();
});

it("separates spoken weekdays from counts without making a second assignment or assuming conflicts", () => {
  const text = "请把这道题交给小数去做，不要自己算。周一卖了十二杯，周二十八杯，周三十五杯。";
  expect(correctedOrder(text, () => [])).toBe(
    "请把这道题交给小数去做，不要自己算。周一 卖了 12 杯，周二 18 杯，周三 15 杯。",
  );
  for (const line of [
    `原样复述${text}`,
    `${text}周二二十杯。`,
    "让小数算周二十八杯。",
    text.replace("十五杯", "十五元"),
  ])
    expect(correctedOrder(line, () => [])).toBe(line);
});
