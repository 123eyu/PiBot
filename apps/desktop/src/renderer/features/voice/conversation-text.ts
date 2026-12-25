/*
 * What conversation mode makes of a heard utterance, and what it is willing to say out loud.
 * Pure functions: no audio, no React.
 */

export type SpokenCommand = "stop" | "pause" | "resume" | "goodbye";

/**
 * Said on their own these are carried out at once, without asking the model. Stop ends the task;
 * pause holds it, like the pause button, until "continue". Anything longer is an instruction. A
 * goodbye turns conversation mode off and leaves the task alone; its words are further down.
 */
const COMMANDS: Record<Exclude<SpokenCommand, "goodbye">, readonly string[]> = {
  stop: ["停", "停下", "停下来", "停止", "取消", "别做了", "不要做了", "stop", "stopit", "cancel"],
  pause: [
    "暂停",
    "先暂停",
    "暂停一下",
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

/** Sounds people make while thinking; heard alone they are not an instruction. */
const FILLERS = new Set([
  "嗯",
  "啊",
  "哦",
  "呃",
  "额",
  "唔",
  "哈",
  "uh",
  "um",
  "hmm",
  "mm",
  "ah",
  "oh",
]);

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
  const command = (said: string) =>
    find(said) ?? find(said.replace(/^(请|please)/, "").replace(/(吧|啊|呀|哦|please)$/, ""));
  const known = command(bare(text)) ?? command(afterName(text, botName) ?? "");
  if (known) return known;
  return spokenGoodbye(text, botName) ? "goodbye" : undefined;
}

/**
 * The goodbye `text` is, with what people say around one ("好了，你退下吧", "OK, exit, thanks");
 * undefined when there is anything else in it: "退出微信" is a task. `short`: it doesn't say what
 * is to end.
 */
export function spokenGoodbye(text: string, botName = "") {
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
  // "结束了？" asks.
  const short = /[?？]\s*$/.test(text) ? undefined : find(SHORT_PARTINGS);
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
  if (FILLERS.has(plain)) return true;
  // "嗯嗯", "啊啊啊": the same filler repeated.
  if ([...FILLERS].some((filler) => plain === filler.repeat(plain.length / filler.length)))
    return true;
  return /^[a-z]$/.test(plain);
}

/**
 * Whether `heard` is Pi Bot's own voice coming back through the speakers (echo cancellation is
 * good, not perfect): most of what was heard appears, in order, in what was just said.
 */
export function isEcho(heard: string, spoken: readonly string[]) {
  const plain = bare(heard);
  if (plain.length < 2) return false;
  return spoken.some((said) => {
    const source = bare(said);
    if (!source) return false;
    if (source.includes(plain)) return true;
    // Recognition of a speaker is imperfect: count characters found in order.
    let at = 0;
    let found = 0;
    for (const char of plain) {
      const next = source.indexOf(char, at);
      if (next < 0) continue;
      found++;
      at = next + 1;
    }
    return found / plain.length >= 0.7;
  });
}

/** Sentences that may hold a secret are never spoken: codes, passwords, keys, card numbers. */
const SECRET =
  /(密码|口令|验证码|校验码|动态码|密钥|令牌|password|passcode|passphrase|one[- ]time|otp|\bpin\b|token|secret|api[- ]?key|credit card|card number|cvv)/i;
/** Six or more digits in a row (or grouped): a code, an account or a card number. */
const LONG_NUMBER = /\d(?:[\s-]?\d){5,}/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;

/** Whether `text` may be said out loud: nothing in it looks like a secret, an address or a number. */
export function safeToSay(text: string) {
  return !SECRET.test(text) && !LONG_NUMBER.test(text) && !EMAIL.test(text);
}

/** Markdown and links turned into plain words; code and tables are left out entirely. */
function plain(text: string) {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, "")
    .replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
    .replace(/[ \t]+/g, " ");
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
  for (const sentence of sentences(text)) {
    if (!safeToSay(sentence)) continue;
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
