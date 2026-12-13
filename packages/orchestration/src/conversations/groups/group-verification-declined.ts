/*
 * The person's own words decide whether the program adds its automatic check plan. Read from the
 * user's message, never from the coordinator's plan, so a model cannot talk the check away; a user
 * who wrote "不需要审查步骤" / "no review step" no longer gets a "Change verification" plan anyway.
 *
 * Double negatives ("不要跳过审查", "don't skip review") keep the check. The gap between the
 * negation and the check word only admits a few filler words, so "不要改动已验证的代码" or
 * "不需要验证码" are not read as declining.
 */

const ZH_DECLINED = new RegExp(
  [
    "(?:不需要|不需|不要|无需|不用|不必|别|不设|不加|(?<!不要|别|不能|不得|不可|不许|不准|勿)(?:跳过|省略|去掉|免去))",
    "(?:任何|额外|单独|独立|另外|的|再|做|加|设|安排|进行|测试|和|与|或|及|、|\\s)*",
    "(?:审查|核对|复核|评审|验证(?!码)|review)",
  ].join(""),
  "iu",
);

const EN_DECLINED =
  /(?<!(?:don'?t|do not|never|not)\s+)\b(?:no|without|skip(?:ping)?|no need (?:for|to)|(?:don'?t|do not) (?:need|want|add|run|do))\s+(?:(?:an?|any|the|separate|extra|additional|independent|tests?|testing|qa|and|or)\s+|,\s*)*(?:review|verification|verify|code review|check(?:ing)? step|qa step)s?\b/iu;

/** True when the user's request explicitly declines a review / verification step. */
export function reviewDeclined(request: string): boolean {
  const text = request.slice(0, 4000);
  return ZH_DECLINED.test(text) || EN_DECLINED.test(text);
}
