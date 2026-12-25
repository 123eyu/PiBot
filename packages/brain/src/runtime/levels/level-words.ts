/*
 * What the person's words say about the volume. Pure text, no devices: which spoken words are one
 * fixed command, whether a request is about it at all, and which numbers were named.
 */

/** `up` and `down` are one step each; a number is never a fixed command. */
export type LevelCommand = "up" | "down" | "mute" | "unmute";

/**
 * Only whole utterances that can't be meant any other way. "声音小" is a complaint and wants the
 * opposite, "声音关了" and "有声音" say how things are: those are the model's to understand.
 */
const COMMANDS: readonly [LevelCommand, RegExp][] = [
  [
    "up",
    /^(?:(?:音量|声音)调大(?:一?点儿?)?|大声一?点儿?|turn (?:up the (?:volume|sound)|the (?:volume|sound) up)(?: a (?:bit|little))?|volume up|louder)$/,
  ],
  [
    "down",
    /^(?:(?:音量|声音)调小(?:一?点儿?)?|小声一?点儿?|turn (?:down the (?:volume|sound)|the (?:volume|sound) down)(?: a (?:bit|little))?|volume down|quieter)$/,
  ],
  ["mute", /^(?:静音|把声音关掉|mute|turn (?:off the sound|the sound off))$/],
  ["unmute", /^(?:取消静音|unmute)$/],
];

/** The command the whole utterance is; undefined leaves it to the model. */
export function levelCommand(said: string): LevelCommand | undefined {
  if (said.length > 40) return undefined;
  const words = said
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/\s*[.。!]$/, "");
  return COMMANDS.find(([, phrase]) => phrase.test(words))?.[0];
}

const ABOUT =
  /音量|静音|(?:有|没)声音|声音.{0,6}(?:大|小|高|低|响|轻|关|开|调)|(?:大|小)声|\b(?:volume|(?:un)?muted?|louder|quieter|sound (?:on|off|up|down))\b/i;

/** Whether the request may need the tool: it is then there from the start, without a search. */
export function mentionsLevels(request: string | undefined): boolean {
  return !!request && (ABOUT.test(request.slice(0, 500)) || !!levelCommand(request));
}

const DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const ENGLISH: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};

function chinese(word: string): number | undefined {
  if (/^一?百$/.test(word)) return 100;
  const [, tens, units] = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(word) ?? [];
  if (word.includes("十") && /^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(word))
    return (tens ? (DIGIT[tens] ?? 1) : 1) * 10 + (units ? (DIGIT[units] ?? 0) : 0);
  return word.length === 1 ? DIGIT[word] : undefined;
}

/**
 * The levels the person named: "85", "85%", "百分之八十五", "eighty-five", and the greatest there
 * is ("最大", "max"). Only these let the volume go above the limit.
 */
export function namedLevels(words: string): ReadonlySet<number> {
  const text = words.normalize("NFKC").toLowerCase().replaceAll("百分之", " ");
  const named = new Set<number>();
  for (const [digits] of text.matchAll(/(?<![\d.])\d{1,3}(?![\d]|\.\d)/g))
    named.add(Number(digits));
  for (const [word] of text.matchAll(/[零〇一二两三四五六七八九十百]+/g)) {
    const value = chinese(word);
    if (value !== undefined) named.add(value);
  }
  for (const [, tens, unit] of text.matchAll(
    /\b(eighty|ninety)(?:[\s-]+(one|two|three|four|five|six|seven|eight|nine))?\b/g,
  ))
    named.add((tens === "eighty" ? 80 : 90) + (unit ? (ENGLISH[unit] ?? 0) : 0));
  if (/\bzero\b/.test(text)) named.add(0);
  if (/\bhundred\b|最大|最高|最响|开满|调满|\b(?:max(?:imum)?|full volume)\b/.test(text))
    named.add(100);
  return named;
}
