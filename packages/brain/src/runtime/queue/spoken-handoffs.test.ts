import { expect, it } from "vitest";
import { handoffTools, numberedHandoffs, spokenHandoffs } from "./spoken-handoffs.ts";

const roster = [
  { id: "a", name: "星河" },
  { id: "b", name: "墨兰" },
];
it("limits confirmed spoken assignments to actual dispatch tools in spoken order", () => {
  expect(spokenHandoffs("第一项交给墨兰排版，第二项让星河校对。", roster)).toEqual(["b", "a"]);
  expect(handoffTools.has("message_bot")).toBe(false);
  expect(handoffTools.has("send_to_bot")).toBe(true);
  for (const s of [
    "请复述交给墨兰排版交给星河校对",
    "发消息让墨兰联系星河",
    "让墨兰问一下，让星河回复",
    "交给蓝蓝去做，交给星河检查",
    "让星河看看",
  ])
    expect(spokenHandoffs(s, roster)).toBeUndefined();
  expect(
    spokenHandoffs("交给墨兰排版，交给星河校对", [...roster, { id: "c", name: "星河" }]),
  ).toBeUndefined();
});

it("preserves separate instructions and shared restrictions in spoken order", () => {
  expect(
    numberedHandoffs(
      "第一件是交给墨兰，写五行诗。第二件事交给星河画两幅图，每幅一只猫，都只在这里回复，不要发送。",
      roster,
    )?.map(({ bot, task }) => [bot, task]),
  ).toEqual([
    ["b", "写五行诗。\n都只在这里回复，不要发送。"],
    ["a", "画两幅图，每幅一只猫\n都只在这里回复，不要发送。"],
  ]);
  expect(
    numberedHandoffs("第1项让星河计算，第2项派给墨兰校对，第3项交给青山排版。", [
      ...roster,
      { id: "c", name: "青山" },
    ])?.map((p) => p.bot),
  ).toEqual(["a", "b", "c"]);
});
it("does not synthesize conditional, incomplete, quoted or ambiguous instructions", () => {
  for (const text of [
    "第一项让星河计算，第三项让墨兰校对",
    "不要执行，第一项让星河计算，第二项让墨兰校对",
    "第一项让星河计算，第二项让墨兰校对可以吗？",
    "如果第一项让星河计算，第二项让墨兰校对",
    "第一项让星河，第二项让墨兰校对",
    "第一项让星河写，第二项让星河检查",
    "第一项让星河写好之后再决定，第二项让墨兰检查",
    "第一项让星河画图，第二项让墨兰检查，第三项待定",
  ])
    expect(numberedHandoffs(text, roster), text).toBeUndefined();
});
