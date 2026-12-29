import { expect, it } from "vitest";
import { handoffTools, numberedHandoffs, roleHandoff, spokenHandoffs } from "./spoken-handoffs.ts";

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

it("recognizes an explicit assistant-selection request independently of the first ordinal", () => {
  for (const intro of ["第一件事，", "第一项是", "第一页是", ""]) {
    const result = roleHandoff(
      `${intro}整理访谈记录。第二件是撰写周报，分别交给合适的助手。只在对话中回答，不发布。`,
    );
    expect(result).toEqual({ limit: 2, shared: "只在对话中回答，不发布。" });
  }
  expect(
    roleHandoff("第一项查资料，第二项写提纲，第三项做审校。分别派给最适合的 Bot，都不要发布。"),
  ).toEqual({ limit: 3, shared: "都不要发布。" });
  expect(roleHandoff("两件事交给合适的助手。")?.limit).toBe(2);
  expect(roleHandoff("请把文案派给合适的助手，只在 Project A 内答复。")?.shared).toBe(
    "只在 Project A 内答复。",
  );
  for (const clause of [
    "复述一下",
    "先不要",
    "别",
    "能否",
    "假如",
    "不是让你",
    "我没说要",
    "等我确认后",
    "第一件交给小林，第二件",
  ]) {
    expect(roleHandoff(`${clause}分别交给合适的助手。`)).toBeUndefined();
  }
  for (const text of [
    "交给合适的助手小李。",
    "刚才交给合适的助手的事怎么样了？",
    "你会分别交给合适的助手吗",
    "仅举例，交给合适的助手。",
    "“交给合适的助手”。",
    "交给合适的助手。不要派发。",
    "只在对话中回答，不发布。",
  ])
    expect(roleHandoff(text)).toBeUndefined();
});
