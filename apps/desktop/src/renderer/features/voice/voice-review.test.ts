import { expect, it } from "vitest";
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
  for (const words of ["对。", "没错", "确认派发！"]) expect(voiceYes(words)).toBe(true);
  for (const words of [
    "同意",
    "是吗",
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
