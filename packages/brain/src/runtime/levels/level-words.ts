/*
 * What the person's words say about the volume. Pure text, no devices: which spoken words are one
 * fixed command, whether a request is about it at all, and which numbers were named.
 */

import { matchIntent } from "../computer/intent-grammar.ts";
import { INTENT_PACKS } from "../computer/intent-packs.ts";

/** `up` and `down` are one step each; `{ set }` is only returned for integers 0..80. */
export type LevelCommand = "up" | "down" | "mute" | "unmute" | { set: number };

/** The volume command the whole utterance is; undefined leaves it to the model. */
export function levelCommand(said: string, botNames?: readonly string[]): LevelCommand | undefined {
  const match = matchIntent(said, botNames, INTENT_PACKS);
  if (!match || match.kind !== "volume") return undefined;
  return match.action === "set" ? { set: match.level } : match.action;
}

const ABOUT =
  /音量|静音|(?:有|没)声音|声音.{0,6}(?:大|小|高|低|响|轻|关|开|调)|(?:大|小)声|\b(?:volume|(?:un)?muted?|louder|quieter|sound (?:on|off|up|down))\b/i;

/** Whether the request may need the tool: it is then there from the start, without a search. */
export function mentionsLevels(request: string | undefined, botNames?: readonly string[]): boolean {
  return !!request && (ABOUT.test(request.slice(0, 500)) || !!levelCommand(request, botNames));
}

const DIGITS = "零一二三四五六七八九";
const TENS = ["ten", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const HAN = "零〇一二两三四五六七八九";
/** A level as spoken or written. */
const LEVEL =
  `(?<level>\\d{1,3}|[${HAN}]?十[${HAN}]?|一?百|[${HAN}]|最大|最高|最响|满` +
  `|(?:one |a )?hundred|max(?:imum)?|full|zero|(?:${TENS.join("|")})(?:[\\s-]+(?:${UNITS.join("|")}))?|${UNITS.join("|")})(?:\\s*(?:%|percent\\b))?`;
// No word in these lists is made of others in it: that would make a long text slow to refuse.
const FIRST =
  "(?:(?:请|麻烦|[你帮给]我?|我要|可以|可不可以|能不能|能|那|就|还是|好的?|嗯|对|直接|再|hey|yes|okay|ok|please|just|now|actually|can you|could you|would you|will you)\\s*)*";
const LAST =
  "(?:\\s*(?:吧|就行|就好|就可以|谢谢|啊|please|then|now|instead|thanks|thank you|for me))*";
const HERE =
  "(?:(?:这台|我的|的|电脑|系统|output|the|my|this|computer(?:'s)?|laptop(?:'s)?|pc(?:'s)?|mac(?:'s)?|system)\\s*)*";
/** "提高到 90" is a level, "提高 90" is by how much. */
const RAISE =
  "(?:(?:调[节整]?|开|放|拉|加|提|升|弄)[大高响]?[到成至]|(?:调[节整]?|设置?|开|放|改|换|弄)?(?:[到成为至]|要|用)?)";
/** Orders that name the volume. Each is the whole clause: nothing in it may be left unread. */
const VOLUME_ORDERS = [
  `(?:[把将]\\s*)?${HERE}的?(?:音量|声音|volume)\\s*(?:[给帮]我|都|再|直接|往上)*${RAISE}\\s*${LEVEL}声?`,
  `(?:把|将)?${RAISE}\\s*${LEVEL}的?${HERE}(?:音量|声音?)`,
  `(?:(?:turn|set|put|crank|raise|increase|bring|change|adjust|make) (?:up )?)?${HERE}(?:volume|sound|音量)(?: level)?(?: all the way)?(?: up| down)? to ${LEVEL}`,
  `(?:turn|set|put|crank|change|adjust|make) (?:up )?${HERE}(?:volume|sound|音量)(?: level)?(?: up| down)? at ${LEVEL}`,
  `(?:(?:set|make) )?${HERE}(?:volume|sound|音量)(?: level)? ${LEVEL}`,
  `(?:at |to |i want |i need )?${LEVEL} volume`,
].map(whole);
/** The number alone answers the question how loud it may be. */
const ANSWER = whole(
  `(?:${RAISE}|(?:(?:turn|set|put|make) )?(?:it |that )?(?:up )?(?:(?:to|at) )?)\\s*${LEVEL}`,
);
function whole(form: string): RegExp {
  return new RegExp(`^${FIRST}${form}${LAST}$`);
}
/** Asked as a favour, from the first word on: then a question mark doesn't make it a question. */
const FAVOUR = /^(?:能|可以|可不可以|请|麻烦|帮|can you|could you|would you|will you|please)/;
const NOTHING_SAID = /^(?:好的?|嗯|哦|啊|行|对|可以|谢谢|yes|ok|okay|please|thanks|thank you)$/;

function value(level: string): number {
  if (/^\d/.test(level)) return Number(level);
  const han = (digit: string) => DIGITS.indexOf(digit.replace("〇", "零").replace("两", "二"));
  if (level.includes("十")) {
    const [tens = "", units = ""] = level.split("十");
    return (tens ? han(tens) : 1) * 10 + (units ? han(units) : 0);
  }
  if (level.length === 1 && han(level) >= 0) return han(level);
  if (level === "zero") return 0;
  const [first = "", second = ""] = level.split(/[\s-]+/);
  if (UNITS.includes(first) && !second) return UNITS.indexOf(first) + 1;
  // What is neither is a hundred, or the greatest there is.
  if (!TENS.includes(first)) return 100;
  return (TENS.indexOf(first) + 1) * 10 + UNITS.indexOf(second) + 1;
}

/**
 * The level the person ordered: "音量85", "把音量调到百分之八十五", "turn the volume up to
 * eighty-five", or the greatest there is ("音量最大", "max volume"). Only it lets the volume go
 * above the limit, so it is strict: each message has to be such an order as a whole, or the number
 * alone when that is all they said. Anything more in it ("95 on my phone", "95, no, 90", "once I
 * nod") names none. Then they are asked, which is better than a sudden noise.
 */
export function namedLevels(words: string): ReadonlySet<number> {
  const messages = words
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("百分之", "")
    .split("\n")
    .map((message) => message.replace(/[,\s]+(?=(?:谢谢|please|thanks|thank you)[.!。\s]*$)/, " "))
    .map((message) => message.replace(/[.!。\s]+$/, "").trim())
    .filter((message) => message && !NOTHING_SAID.test(message));
  let named: number | undefined;
  for (const message of messages) {
    const order = message.replace(/\s*吗?\s*\?$|吗$/, "");
    if (order.length > 80 || (order !== message && !FAVOUR.test(order))) return new Set();
    const level = [...VOLUME_ORDERS, ...(messages.length === 1 ? [ANSWER] : [])]
      .map((form) => form.exec(order)?.groups?.level)
      .find((found) => found);
    if (!level) return new Set();
    named = value(level);
  }
  return new Set(named === undefined || named > 100 ? [] : [named]);
}
