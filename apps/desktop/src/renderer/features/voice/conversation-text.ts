/*
 * What conversation mode makes of a heard utterance, and what it is willing to say out loud.
 * Pure functions: no audio, no React.
 */

import { isFiller } from "../../../shared/voice-fillers.ts";
import { type Halt, spokenHalt } from "./spoken-stop.ts";

/** hush: stop reading. mute: close the microphone. Neither stops the task. */
export type SpokenCommand = Halt | "resume" | "goodbye" | "mute";

/**
 * Said on their own these are carried out at once, without asking the model. Stop ends the task;
 * pause holds it, like the pause button, until "continue". Anything longer is an instruction. A
 * goodbye turns conversation mode off and leaves the task alone; its words are further down.
 */
const COMMANDS: Record<"stop" | "pause" | "resume" | "mute", readonly string[]> = {
  // A request about a meeting, computer or video is not a request to mute Pi Bot.
  mute: [
    "(?:请你|麻烦你?|帮我|给我|先)?(?:静音|关麦|关掉?麦克风|关闭麦克风|把麦克风关(?:掉|了|闭)?)",
    "mute(?:(?:the|my|your)?mic(?:rophone)?)?",
    "turn(?:off(?:the|my|your)?mic(?:rophone)?|(?:the|my|your)?mic(?:rophone)?off)",
  ],
  stop: [
    "停",
    "停下",
    "停下来",
    "停止",
    "取消",
    "别做了",
    "不要做了",
    "别弄了",
    "不要弄了",
    "别搞了",
    "stop",
    "stopit",
    "cancel",
  ],
  pause: [
    "暂停",
    "先暂停",
    "暂停一下",
    "先暂停一下",
    "帮我暂停",
    "帮我暂停一下",
    "停一下",
    "先停一下",
    "等一下",
    "先等一下",
    "等一等",
    "等等",
    "等会",
    "等会儿",
    "等一会",
    "等一会儿",
    "稍等",
    "稍等一下",
    "wait",
    "waitasecond",
    "waitaminute",
    "waitamoment",
    "onemoment",
    "holdon",
    "hangon",
    "pause",
  ],
  resume: [
    "继续",
    "继续做",
    "接着做",
    "接着来",
    "continue",
    "resume",
    "goon",
    "carryon",
    "keepgoing",
  ],
};
/** Also said several times over ("停停停", "stop, stop"): people repeat what is urgent. */
const COMMAND_OF = (Object.keys(COMMANDS) as (keyof typeof COMMANDS)[]).map(
  (command) => [command, new RegExp(`^(?:${COMMANDS[command].join("|")})+$`)] as const,
);

/**
 * Said on their own they turn conversation mode off: "退下", "再见", and with 语音 or 对话 in it.
 * "结束", "退出" and "关闭" as well, but those can also be what an option on the screen is called.
 */
const PARTINGS =
  "退下|下去吧|你可以走了|再见|拜拜|(?:退出|关闭|关掉|结束)(?:语音|对话|聊天)(?:模式|对话|聊天)?|" +
  "goodbye|byebye|bye|(?:end|exit|quit|close|leave|turnoff)(?:the|this)?(?:voice|conversation|chat)" +
  "(?:mode|chat|conversation)?|turn(?:the)?voice(?:mode)?off|stoplistening|thatsallfornow";
const SHORT_PARTINGS = "退出|结束|关闭|exit|quit";
const BEFORE_PARTING =
  "嘿|喂|嗯|哦|啊|那么|那|就|请|你|好的|好|好了|好吧|行了|行|可以|谢谢你|谢谢|多谢|辛苦了|没事了|不用了|算了|pibot|" +
  "hey|ok|okay|alright|well|so|thanks|thankyou|please";
const AFTER_PARTING =
  "吧|了|啦|啊|呀|哦|咯|谢谢你|谢谢|辛苦了|pibot|please|now|then|thanks|thankyou";

const GOODBYE_MAX_CHARS = 60;
/**
 * Any number of these words. Each is taken whole and the longest first, never tried again in
 * parts: "谢谢你" is also "谢谢" and "你", and trying both ways doubles the time with every repeat.
 */
const run = (words: string, name: readonly string[], more?: string) => {
  const list = [...words.split("|"), ...name].sort((a, b) => b.length - a.length);
  return `(?:(?=(?<w${more ? 2 : 1}>${list.join("|")}${more ? `|${more}` : ""}))\\k<w${more ? 2 : 1}>)*`;
};

/** Answers to a question on the screen, politeness aside. */
const ANSWERS = new Set(
  (
    "好 好的 好啊 好吧 可以 可以的 行 行吧 同意 允许 确认 没问题 是 是的 对 对的 不 不行 不可以 不要 不同意 拒绝 " +
    "ok okay yes yeah yep sure allow approve goahead no nope deny"
  ).split(" "),
);

/** Whether `text` is nothing but a yes or a no. */
export function bareAnswer(text: string) {
  return ANSWERS.has(bare(text).replace(/^(嗯|哦|啊|please)/, ""));
}

/** "继续？" asks something. */
const ASKS = /[?？]["”’」』\s]*$/;
/** “停下” in quotation marks is a word somebody talks about. */
const QUOTED = /^\s*["'“‘「『].*["'”’」』][\s。.，,！!？?]*$/s;
/** Sounds before a command: "嗯，继续吧", "hmm, pause". */
const LEAD = /^(?:嗯+|呃+|啊+|哦+|哎呀|哎+|唉+|h+m+|u+m+|u+h+|a+h+|o+h+)/;

/** Lowercase letters, digits and CJK only: punctuation, spaces and case do not matter. */
export function bare(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** Whether a Bot can be called by its name: one character is too easy to hit by chance. */
export function callable(botName: string) {
  return [...bare(botName)].length >= 2;
}

/** What follows the Bot's name when `text` starts by calling it ("嘿小派，停" → "停"). */
function afterName(text: string, botName: string) {
  const name = bare(botName);
  if (!callable(botName)) return undefined;
  const all = bare(text);
  const said = all.replace(/^(嘿|喂|哎|诶|hey|hi|hello|okay|ok)/, "");
  if (!said.startsWith(name)) return undefined;
  const rest = said.slice(name.length);
  return inWord(text, all.length - rest.length) ? undefined : rest;
}

/** The same with its spaces and marks. */
function textAfterName(text: string, botName: string) {
  const rest = afterName(text, botName);
  if (rest === undefined) return undefined;
  let from = text.length;
  while (from > 0 && bare(text.slice(from)) !== rest) from--;
  return text.slice(from);
}

/** What was said to the Bot after its name, or undefined when it was not called. */
export const calledWith = afterName;

/** Whether a Latin word goes on after the first `count` characters of `bare(text)`. */
function inWord(text: string, count: number) {
  let seen = 0;
  let last = "";
  for (const char of text.toLowerCase()) {
    if (seen >= count) return /[\p{Script=Latin}\p{N}]{2}/u.test(last + char);
    if (bare(char)) seen += char.length;
    last = char;
  }
  return false;
}

/**
 * The command `text` is, politeness and the Bot's name aside ("请停下吧", "please wait",
 * "小派，停"); undefined for anything else.
 */
export function spokenCommand(text: string, botName = "") {
  const find = (said: string) => COMMAND_OF.find(([, phrases]) => phrases.test(said))?.[0];
  const command = (said: string) => {
    const plain = said.replace(LEAD, "");
    return (
      find(said) ??
      find(plain) ??
      find(plain.replace(/^(请|please)/, "").replace(/(吧|啊|呀|哦|please)$/, ""))
    );
  };
  if (QUOTED.test(text)) return undefined;
  const known = command(bare(text)) ?? command(afterName(text, botName) ?? "");
  // Asking lets nothing go on; "stop?" still stops, holding back is always safe.
  if (known) return known === "resume" && ASKS.test(text) ? undefined : known;
  const halt = spokenHalt(text, botName) ?? spokenHalt(textAfterName(text, botName) ?? text);
  // "Enough?" asks; a stop with a question mark is the recognizer's.
  if (halt) return halt === "unclear" && ASKS.test(text) ? undefined : halt;
  return spokenGoodbye(text, botName) ? "goodbye" : undefined;
}

/** Only a stand-alone near miss while reading (or just after the audio tail)
 * can silence the player. It must never stop a task, mute the mic or answer a card. */
export function misheardHush(
  text: string,
  onset: number,
  started: number,
  ended: number,
  duringPlayback = false,
) {
  return (
    (duringPlayback ||
      (Number.isFinite(started) &&
        Number.isFinite(onset) &&
        onset >= started &&
        (started > ended || onset - ended <= 2500))) &&
    /^(?:拜见了|别练了|别年了)[。！!\s]*$/u.test(text.trim())
  );
}

/** What a short "停" is written as when it is misheard. */
const LIKE_STOP = /[听聽挺亭廷庭厅廳艇婷]/g;

/**
 * The "停" or "停一下" that `text` is when a word in it was only misheard ("听。", "小派，听一下");
 * undefined for anything else: "听歌", "听一下这个" and "挺好" are what they say. Whether it is
 * meant depends on whether there is something to stop.
 */
export function misheardStop(text: string, botName = "") {
  const said = bare(text);
  if (QUOTED.test(text) || said === bare(botName) || spokenCommand(text, botName)) return undefined;
  for (const words of [said, afterName(text, botName) ?? ""]) {
    const meant = words.replace(LIKE_STOP, "停");
    if (/^(?:停+|停下来?)$/.test(meant)) return "停";
    if (/^停一下$/.test(meant)) return "停一下";
  }
  return undefined;
}

/** After a "stop" in the same breath these take it back, or are about something else. */
const TAKEN_BACK =
  /继续|接着|算了|别停|不用停|不要停|没事|\b(?:continue|resume|go on|carry on|keep going|never mind|don['’]t stop)\b/i;

/** The word itself is the subject, or somebody in a story said it. */
const ABOUT_THE_WORD =
  /(?:这|那)个字|几个字|怎么(?:写|读|念|拼)|(?:他|她|有人)(?:喊|叫|说|吼)|\b(?:spell(?:ed|ing|s)?|comma|(?:he|she|they|someone|somebody) (?:said|says|yelled|shouted|cried|screamed|told|called|whispered))\b/i;

/**
 * "停，用第二个", "stop, use the second one": what is said after the stop, which is an instruction
 * of its own; undefined for anything else. "停一下音乐" and "stop the music" have no break there.
 */
export function afterStop(text: string, botName = "") {
  if (QUOTED.test(text) || ABOUT_THE_WORD.test(text)) return undefined;
  for (const { index, 0: mark } of text.matchAll(/[，,。.！!、；;…—]+\s*/gu)) {
    if (spokenCommand(text.slice(0, index), botName) !== "stop") continue;
    const rest = text.slice(index + mark.length).trim();
    if (bare(rest) && spokenCommand(rest, botName) !== "stop")
      return TAKEN_BACK.test(rest) ? undefined : rest;
  }
  return undefined;
}

/**
 * The goodbye `text` is, with what people say around one ("好了，你退下吧", "OK, exit, thanks");
 * undefined when there is anything else in it: "退出微信" is a task. `short`: it doesn't say what
 * is to end.
 */
export function spokenGoodbye(text: string, botName = "") {
  if (ASKS.test(text) || QUOTED.test(text)) return undefined;
  const said = bare(text);
  // Nobody says goodbye at such length; a recognizer that repeats itself does.
  if (said.length > GOODBYE_MAX_CHARS) return undefined;
  const name = callable(botName) ? [bare(botName)] : [];
  const find = (words: string) =>
    new RegExp(
      `^${run(BEFORE_PARTING, name)}(?<word>${words})${run(AFTER_PARTING, name, words)}$`,
    ).exec(said)?.groups?.word;
  const word = find(PARTINGS);
  if (word) return { word, short: false };
  const short = find(SHORT_PARTINGS);
  return short ? { word: short, short: true } : undefined;
}

/** Whether one of the lines Pi Bot has just said has that goodbye in it. */
export function saysGoodbye(word: string, spoken: readonly string[]) {
  const latin = /^(?:exit|quit)$/.test(word) ? new RegExp(`\\b${word}\\b`, "i") : undefined;
  return spoken.some((line) => (latin ? latin.test(line) : bare(line).includes(word)));
}

/**
 * Whether what was heard starts by calling the Bot ("小派，…", "hey Pi, …"): then it is meant
 * for the Bot whoever else is in the room.
 */
export function addressed(text: string, botName: string) {
  return afterName(text, botName) !== undefined;
}

/** Nothing worth passing on: empty, a lone filler sound, or a single stray character. */
export function isNoise(text: string) {
  const plain = bare(text);
  if (!plain) return true;
  return isFiller(plain) || /^[a-z]$/.test(plain);
}

/** Characters of a script without spaces one by one, everything else word by word. */
const UNITS =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}])[\p{L}\p{M}\p{N}])+/gu;
const units = (text: string) => text.toLowerCase().match(UNITS) ?? [];

/** The same word, or one the recognizer may have made of it ("test" of "tests"). */
function alike(a: string, b: string) {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.length - short.length <= 2 && long.startsWith(short);
}

/** How many of `heard` are in `part`, in the same order. */
function inOrder(heard: string[], part: string[]) {
  let row = new Array<number>(part.length + 1).fill(0);
  for (const word of heard) {
    const next = [0];
    for (const [i, said] of part.entries())
      next.push(alike(word, said) ? (row[i] ?? 0) + 1 : Math.max(row[i + 1] ?? 0, next[i] ?? 0));
    row = next;
  }
  return row.at(-1) ?? 0;
}

/**
 * Whether `heard` is Pi Bot's own voice coming back through the speakers (echo cancellation is
 * good, not perfect): most of its words come close together, in order, in what was just said. A
 * few words must all be there, or "use the second one" would be lost to a line about "the second
 * one". Scattered matches say nothing: a long line has most short words' letters in it.
 *
 * "part": one of the words is not in it. The recognizer may have made it up, or it is the person's:
 * "不要下载" has three of its four characters in "要继续下载吗".
 */
export function isEcho(heard: string, spoken: readonly string[]): "all" | "part" | false {
  const words = units(heard);
  if (bare(heard).length < 2 || !words.length) return false;
  let echo: "part" | false = false;
  const written = words.some((word) => word.length > 1);
  const enough = written && words.length <= 4 ? words.length : Math.ceil(words.length * 0.7);
  // What is heard may begin in one line and end in the next.
  const said = units(spoken.join(" "));
  const span = Math.ceil(words.length * 1.3) + 1;
  for (let at = 0; at < said.length; at++) {
    const first = said[at] ?? "";
    if (!words.some((word) => alike(word, first))) continue;
    const found = inOrder(words, said.slice(at, at + span));
    if (found === words.length) return "all";
    if (found >= enough) echo = "part";
  }
  return echo;
}

/**
 * Whether "停，用第二个" is Pi Bot's own voice: the line being read holds the stop word too, not only
 * what follows it. Somebody who repeats an option after "停" has said the stop themselves.
 */
export function readAloud(whole: string, rest: string, spoken: readonly string[]) {
  const stop = bare(whole.slice(0, whole.length - rest.length));
  return !!stop && bare(spoken.join(" ")).includes(stop) && !!isEcho(whole, spoken);
}

/** Sentences that may hold a secret are never spoken: codes, passwords, keys, card numbers. */
const SECRET =
  /(密码|口令|验证码|校验码|动态码|密钥|令牌|password|passcode|passphrase|one[- ]time|otp|\bpin\b|token|secret|api[- ]?key|credit card|card number|cvv)/i;
/** Six or more digits in a row (or grouped): a code, an account or a card number. */
const LONG_NUMBER = /\d(?:[\s-]?\d){5,}/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;

/** A short code that is worth something for a few minutes. */
const SHORT_CODE =
  /\b(?:your|the|this|login|sign-in|verification|security|access) (?:code|pin|otp)\b[^.\n\d]{0,24}\d{4,}|(?:口令|暗号)[^。\n\d]{0,12}\d{4,}/i;
/** Names a secret and stops there: what comes next is the secret itself. */
const NAMES_NEXT = /(?:[:：=]|是|为|為|\b(?:is|are))\s*$/i;

/** Whether `text` only announces a secret, so that the sentence or line after it must not be said. */
export function secretFollows(text: string) {
  return SECRET.test(`${text} x`) && NAMES_NEXT.test(text.replace(/[*_~`]+/g, ""));
}

/** Whether `text` may be said out loud: nothing in it looks like a secret, an address or a number. */
export function safeToSay(text: string, addresses = false) {
  if (SHORT_CODE.test(text)) return false;
  return !SECRET.test(text) && !LONG_NUMBER.test(text) && (addresses || !EMAIL.test(text));
}

/** Markdown and links turned into plain words; code and tables are left out entirely. */
function plain(text: string) {
  return (
    text
      .replace(/```[\s\S]*?(```|$)/g, " ")
      .replace(/^\s*\|.*\|\s*$/gm, " ")
      // A table may do without the bars at its sides.
      .replace(/^.*\s\|\s.*$/gm, " ")
      .replace(/`[^`]*`/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, "")
      .replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
      .replace(/[ \t]+/g, " ")
  );
}

/** Sentences in order, each with its closing punctuation; a line break also ends one. */
export function sentences(text: string) {
  // A period ends a sentence only before a space ("14.5" and "e.g" stay whole).
  return plain(text)
    .split(/(?<=[。！？!?])\s*|(?<=\.)\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/**
 * The start of `text` that is fine to say out loud: whole sentences, at most `max` characters,
 * skipping any sentence that may carry a secret, an email address or a long number.
 */
export function speakable(text: string, max: number) {
  let out = "";
  let hidden = false;
  for (const sentence of sentences(text)) {
    const skipped = hidden;
    hidden = secretFollows(sentence);
    if (skipped || hidden || !safeToSay(sentence)) continue;
    // CJK sentences (and fullwidth punctuation) join without a space, Latin ones with one.
    const next = out
      ? `${out}${/[\u3000-\u9fff\uff00-\uffef]$/.test(out) ? "" : " "}${sentence}`
      : sentence;
    if (next.length > max) {
      // A first sentence longer than the cap is cut at a clause, not mid-word.
      if (!out) {
        const head = sentence.slice(0, max);
        const clause = head.match(/^.*[，,；;：:]/)?.[0];
        if (clause) return clause.replace(/[，,；;：:]$/, /[，；：]$/.test(clause) ? "。" : ".");
        const words = head.match(/^.*\s/)?.[0];
        return words ? `${words.trimEnd()}…` : "";
      }
      break;
    }
    out = next;
  }
  return out;
}

/** Index just past the last complete sentence of streaming text (0 when none is complete). */
export function completeUpTo(text: string) {
  const match = [...text.matchAll(/[。！？!?\n]|\.(?=\s)/g)].at(-1);
  return match?.index === undefined ? 0 : match.index + match[0].length;
}
