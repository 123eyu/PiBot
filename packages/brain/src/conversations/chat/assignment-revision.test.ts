import { expect, it } from "vitest";
import { replyInChatOnly, revisionScope, sentenceCorrection } from "./assignment-revision.ts";

it("treats a standalone revision as one total without guessing per-item instructions", () => {
  for (const [s, n] of [
    ["只写五行。", "五行"],
    ["改为 120 字", "120 字"],
    ["一共只要两段", "两段"],
  ] as const)
    expect(revisionScope(s)).toContain(`合计${n}`);
  for (const s of [
    "每篇只写五行",
    "只写两篇",
    "只写五行，分三组",
    "改成两句到三句",
    "不要只写五行",
    "只写“七行”",
    "只写三句话的翻译",
  ])
    expect(revisionScope(s)).toBeUndefined();
});
it("checks the requested total against the final body only", () => {
  expect(sentenceCorrection("改为四句话", "一。二。")).toContain("4 行");
  expect(sentenceCorrection("只写两句", "【正文】\n晚安！\n明天见。")).toBeUndefined();
  expect(sentenceCorrection("每份写四句", "一。二。")).toBeUndefined();
  expect(sentenceCorrection("只写十二句", "一。二。")).toBeUndefined();
  expect(sentenceCorrection("只写两句", "请提供必要的信息。")).toBeUndefined();
});
it("limits explicit in-chat assignments without mistaking a negation or quote for a restriction", () => {
  for (const text of [
    "写一份建议，均仅在聊天里回复。",
    "列出要点。\n都只在对话中回答，不要操作。",
    "只在当前对话里直接输出",
  ])
    expect(replyInChatOnly(text), text).toBe(true);
  for (const text of [
    "不只在对话中回答，还要发邮件",
    "保存聊天记录",
    "解释“只在对话中回答”是什么意思",
  ])
    expect(replyInChatOnly(text), text).toBe(false);
});

it("does not count prose about following a brief as a sentence of the deliverable", () => {
  expect(
    sentenceCorrection("只写两句", "已按照新的要求调整。\n\n活动通知：\n周五开场。"),
  ).toContain("2 行");
  expect(
    sentenceCorrection("只写两句", "说明文字。\n【正文】\n周五开场。\n欢迎参加！"),
  ).toBeUndefined();
});
