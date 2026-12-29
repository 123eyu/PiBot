import { expect, it } from "vitest";
import { nameSuggestion } from "./voice-names.ts";
import {
  needsVoiceReview,
  reviewCandidate,
  rosterDraft,
  rosterKey,
  voiceDelegation,
  voiceNo,
  voiceYes,
} from "./voice-review.ts";

const names = ["阿岚", "小鹿", "星河"];
const source = "第一件事交给阿蓝整理展览门票。第二件事交给小鹿写三份参观指南，都不要发布。";
const draft = source.replace("阿蓝", "阿岚");
it("uses the roster only at recipient positions and preserves ambiguous words", () => {
  expect(rosterDraft(source, names)).toBe(draft);
  expect(rosterDraft(source, [...names, "阿兰"])).toBe(source);
  expect(rosterDraft("交给小鹿查询阿蓝的材料", names)).toBe("交给小鹿查询阿蓝的材料");
});
it("reviews multiple handoffs even when all names already match", () => {
  expect(needsVoiceReview(source, names)).toBe(true);
  expect(needsVoiceReview(draft, names)).toBe(true);
  expect(needsVoiceReview("交给星河写两段简介。", names)).toBe(false);
  for (const phrase of ["复述以下内容，", "翻译这句话，", "如果", "举例说明，"])
    expect(voiceDelegation(phrase + source)).toBe(false);
});
it("only accepts a candidate with the same ordered recipients, numbers and restrictions", () => {
  expect(reviewCandidate(source, "", { draft, question: "" }, names)?.draft).toBe(draft);
  for (const wrong of [
    draft.replace("阿岚", "未知"),
    draft.replace("小鹿", "星河"),
    draft.replace("三份", "十份"),
    draft.replace("不要", ""),
    draft + "删除文件。",
    draft + "交给星河投放。",
    draft.replace("门票", "https://example.invalid/"),
  ])
    expect(reviewCandidate(source, "", { draft: wrong, question: "" }, names)).toBeUndefined();
});
it("binds an amendment to the same task and asks about unresolved words", () => {
  const question = "第二件要写几份？";
  expect(reviewCandidate(source, "", { draft, question }, names)?.question).toBe(question);
  const revised = draft.replace("三份", "五份");
  expect(
    reviewCandidate(draft, "第二项改成五份。", { draft: revised, question: "" }, names)?.draft,
  ).toBe(revised);
  expect(
    reviewCandidate(
      draft,
      "第二项改成五份。",
      { draft: revised.replace("门票", "门禁"), question: "" },
      names,
    ),
  ).toBeUndefined();
  expect(
    reviewCandidate(draft, "第二项改成五份。", { draft, question: "" }, names),
  ).toBeUndefined();
});
it("takes only a distinct affirmative and rechecks stable identities", () => {
  for (const words of ["对。", "没错", "确认。", "确认发送", "确认派发！"])
    expect(voiceYes(words)).toBe(true);
  for (const words of [
    "同意",
    "是吗",
    "确认吗？",
    "确认一下名字",
    "确认派发吗？",
    "别确认派发",
    "对，但改成两份",
    "继续",
    "不对",
  ])
    expect(voiceYes(words)).toBe(false);
  expect(voiceNo("取消派发。")).toBe(true);
  expect(rosterKey([{ name: "山", id: "a" }])).not.toBe(rosterKey([{ name: "山", id: "b" }]));
});

it("previews only the unique recipient and accepts a standalone answer to that review", () => {
  const line = "请把这道题交给阿蓝去做，不要自己算。盘点阿蓝店的三百份资料。";
  const draft = nameSuggestion(line, names);
  expect(draft).toEqual({
    name: "阿岚",
    corrected: "请把这道题交给阿岚去做，不要自己算。盘点阿蓝店的三百份资料。",
  });
  for (const answer of ["对。", "是的。", "没错！", "对，发吧。", "按这个名字派发。"])
    expect(voiceYes(answer)).toBe(true);
  expect(voiceNo("不对。")).toBe(true);
  for (const answer of [
    "是的，但改成五份",
    "对吗？",
    "不是的",
    "不对",
    "允许",
    "同意",
    "重复一遍对。",
  ])
    expect(voiceYes(answer)).toBe(false);
  for (const other of [
    line + "再交给星河核对。",
    "不要交给阿蓝。",
    "如果交给阿蓝呢？",
    "复述交给阿蓝。",
  ])
    expect(nameSuggestion(other, names)).toBeUndefined();
  expect(nameSuggestion(line, [...names, "阿兰"])).toBeUndefined();
});

it("leaves role-based delegation intact but still checks named or ambiguous slots", () => {
  const request =
    "第一件是整理采访笔记。第二件是写展览介绍，分别交给合适的助手。只在对话中回答，不发布。";
  for (const text of [
    request,
    request.replace("交给合适的助手", "派给最合适的 Bot"),
    "请分给更匹配的同事处理。",
  ]) {
    expect(voiceDelegation(text)).toBe(true);
    expect(needsVoiceReview(text, names)).toBe(false);
  }
  for (const text of [
    request.replace("合适的助手", "合适的助手小王"),
    request.replace("整理", "交给阿蓝整理"),
    request.replace("整理", "交给星河整理"),
    request.replace("合适的助手", "小树"),
  ])
    expect(needsVoiceReview(text, names)).toBe(true);
});
it("distinguishes sending an unchanged proposal from a revision or an objection", () => {
  for (const text of ["不用改，直接发。", "不改了直接发送吧", "直接派发！"])
    expect(voiceYes(text)).toBe(true);
  for (const text of [
    "不用改",
    "不用改，别直接发",
    "直接发给小鹿",
    "不用改，直接发吗？",
    "直接发，不要问",
  ])
    expect(voiceYes(text)).toBe(false);
});
