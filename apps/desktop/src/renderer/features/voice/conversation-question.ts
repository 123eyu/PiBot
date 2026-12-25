/*
 * A choice card (ask_user) in conversation mode: which one is open, what is said about it, and
 * what an utterance means to it. Approval cards are not these: nothing said ever answers one.
 */
import { type Message, type UserQuestion, UserQuestionPauseSchema } from "@pibot/protocol";
import type { useT } from "@pibot/renderer-kit";
import {
  bare,
  bareAnswer,
  callable,
  safeToSay,
  speakable,
  spokenGoodbye,
} from "./conversation-text.ts";

export interface OpenQuestion {
  messageId: string;
  createdAt: string;
  question: UserQuestion;
}

/** The choice card still waiting at the end of a chat; anything the person sent since closes it. */
export function openQuestion(messages: readonly Message[]): OpenQuestion | undefined {
  for (const message of messages.toReversed()) {
    if (message.role === "user") return undefined;
    const usage = message.usage;
    if (message.role !== "assistant" || message.status !== "done") continue;
    if (!usage || typeof usage !== "object" || Array.isArray(usage)) continue;
    const pause = UserQuestionPauseSchema.safeParse(
      (usage as Record<string, unknown>).executionPause,
    );
    if (!pause.success) continue;
    // Program-owned decisions have their own card and wording.
    if (pause.data.answer || pause.data.fixedOptions) return undefined;
    return { messageId: message.id, createdAt: message.createdAt, question: pause.data.question };
  }
  return undefined;
}

/** Whether that card has its answer: then words said to it are settled, whoever answered. */
export function questionClosed(messages: readonly Message[], messageId: string) {
  const usage = messages.find((message) => message.id === messageId)?.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return false;
  const pause = UserQuestionPauseSchema.safeParse(
    (usage as Record<string, unknown>).executionPause,
  );
  return pause.success && !!pause.data.answer;
}

/**
 * Whether the task that asked for this approval ended at its time limit and goes on once it is
 * answered. Not so for one that another run still waits on.
 */
export function endedForApproval(messages: readonly Message[], messageId: string) {
  const at = messages.findIndex((message) => message.id === messageId);
  const usage = messages[at]?.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return false;
  const pause = (usage as Record<string, unknown>).executionPause;
  return (
    !!pause &&
    typeof pause === "object" &&
    "reason" in pause &&
    pause.reason === "approval" &&
    !messages.slice(at + 1).some(({ role }) => role === "user")
  );
}

const QUESTION_MAX_CHARS = 80;
const LABEL_MAX_CHARS = 25;

/** The question and the names of its options, in one short line. */
export function questionLine({ question }: OpenQuestion, t: ReturnType<typeof useT>) {
  const prompt = speakable(question.prompt, QUESTION_MAX_CHARS);
  const options = question.options.map(({ label }, index) => {
    const number = String(index + 1);
    return safeToSay(label)
      ? t("voice.conversation.say.option", { number, label: label.slice(0, LABEL_MAX_CHARS) })
      : t("voice.conversation.say.optionUnnamed", { number });
  });
  const all = t("voice.conversation.say.options", { options: options.join(" ") });
  return prompt ? `${prompt} ${all}` : all;
}

const DISMISSALS = new Set(
  (
    "不用了 不用 不需要 不需要了 不要了 算了 算了吧 都不要 都不要了 都不用 都不用了 都不选 都不需要 " +
    "不选了 不用选了 nevermind forgetit noneofthem noneofthose none neither nothanks nothankyou"
  ).split(" "),
);
/**
 * "不用了，告诉我…": the card is closed and the rest is the message. After a bare "不用" only a
 * comma or a stop shows that a new sentence begins: "不用 Chrome" is about an option.
 */
const DISMISSED_FIRST =
  /^[\s\p{P}]*[那嗯哦]?[\s\p{P}]*(?:(?:不用了|不需要了|不要了|算了吧?|都不[要用选]了?|不选了|不用选了|never\s?mind|forget it|none of (?:them|those)|no,? thank(?:s| you))[\s\p{P}]+|(?:不用|不需要|都不需要)\s*[，。,.!！;；]\s*)(?=[^\s\p{P}])/iu;
const THANKS = /^(?:谢谢你?|谢了|多谢|thanks|thankyou)$/;

const CALLED_OFF = /^(?:取消|停止?|停下|cancel|stop|skip|no|not)$/;

/** Each option's number. "第三个" is one; "三个" is a quantity and only fits a name that says it. */
const NUMBERS = [
  ["一1", "one", "first"],
  ["二2", "two", "second"],
  ["三3", "three", "third"],
  ["四4", "four", "fourth"],
].map(
  ([digits, word, nth]) =>
    new RegExp(
      `^(?:(?:我|就|要)*(?:第[${digits}](?:个(?:选项)?|项|种|号)?|选项[${digits}])|(?:the)?${nth}(?:one|option)?|(?:option|number)(?:${word}|${digits?.[1]}))$`,
    ),
);
/** A number of an option that is not there, or a bare one. */
const ORDINAL =
  /^(?:我|就|要)*(?:第[\p{Nd}一二两三四五六七八九十]+(?:个(?:选项)?|项|种|号)?|选项?[\p{Nd}一二两三四五六七八九十]+)$/u;
const UNITS = "个项种号份张件条次本页台章天";
const COUNTS: readonly (readonly [RegExp, RegExp])[] = [
  ["一1", "one"],
  ["二两2", "two"],
  ["三3", "three"],
  ["四4", "four"],
  ["五5", "five"],
  ["六6", "six"],
  ["七7", "seven"],
  ["八8", "eight"],
  ["九9", "nine"],
  ["十", "ten"],
].map(([digits, word]) => [
  new RegExp(`^(?:[${digits}][${UNITS}]?|${word})$`, "u"),
  // As a quantity: before a unit, or a figure or word the name begins with. Not the 一 of 一起.
  new RegExp(
    `(?<![第\\p{Nd}一二两三四五六七八九十])[${digits}]\\s*(?:[${UNITS}]|$)|^\\s*(?:[${digits}](?<=\\p{Nd})(?!\\p{Nd})|${word}\\b)`,
    "iu",
  ),
]);
/** "选三": the one that says 3, and the third only where none does. */
const PICKED = /^(?:我|就|要)*选([一二三四1-4])$/;
const LAST = /^(?:最后(?:一个|一项|一种)|(?:the)?last(?:one|option))$/;

/** With one of these the same words mean the opposite: "delete" is not "undo delete". */
const TURNS_ROUND =
  /[不别没未勿非免]|取消|停止|撤销|撤回|恢复|还原|保留|放弃|拒绝|跳过|忽略|\b(?:un(?:do|delete|send|subscribe|install|lock|pin|mute|follow|archive)|not|no|nothing|never|without|cancel|stop|skip|keep|revert|restore|discard|decline|reject|ignore|(?:do|wo|ca)n['’]?t)\b/giu;
const turns = (text: string) =>
  [
    ...new Set(
      (text.toLowerCase().match(TURNS_ROUND) ?? []).map((word) =>
        /n['’]?t$|^no$/.test(word) ? "not" : word,
      ),
    ),
  ]
    .sort()
    .join();

/** What is hard to take back is never read into a name: "原文件" does not choose "删除原文件". */
const DEEDS =
  /删除|卸载|清空|移除|关闭|退出|覆盖|替换|发送|提交|发布|购买|下单|付款|支付|转账|\b(?:delete|remove|uninstall|erase|clear|close|quit|overwrite|replace|send|submit|publish|buy|purchase|pay)\b/gu;
const deeds = (text: string): string[] => figures(text).match(DEEDS) ?? [];

/** Said around the name of a thing without saying which. */
const FILLERS =
  /^(?:(?:我们?|就|那个?|这个?|要|想|是|选择?|用|请|帮|给|把|个|的|了|吧|啊|呀|哦|嗯|好|行|可以|对|一下)+|an?|the|i|i['’]?(?:ll|d|m)|id|ill|would|like|want|to|please|let['’]?s|just|one|with|take|choose|pick|it|that|this|ok|okay|yes|yeah|me|for)$/u;
/** Belong to what is done with a thing: "打开 Chrome" names "Chrome" as well. */
const DOINGS = /^(?:打开|使用|返回|回到|回去|[回去到在]|open|use|go|back)$/;
const WORDS = new Intl.Segmenter("zh", { granularity: "word" });
/** 三 and 3 are the same number; 十三 does not become a 3. */
const figures = (text: string) =>
  text
    .toLowerCase()
    .replace(/([关删])掉/g, (_, verb) => (verb === "关" ? "关闭" : "删除"))
    .replace(/两/g, "二")
    .replace(/[十一二三四五六七八九]/g, (digit) => String("十一二三四五六七八九".indexOf(digit)));

/** Whether a word is in a label: Latin letters and figures whole ("art" is not "start"). */
function within(word: string, label: string) {
  const text = /\p{Script=Han}/u.test(word) ? label.replace(/[\s\p{P}]+/gu, "") : label;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const joined = (inside: string, outside: string) =>
      (/\d/.test(inside) && /\d/.test(outside)) || (/[a-z]/.test(inside) && /[a-z]/.test(outside));
    if (
      !joined(word.charAt(0), text.charAt(at - 1)) &&
      !joined(word.slice(-1), text.charAt(at + word.length))
    )
      return true;
  }
  return false;
}

type Option = UserQuestion["options"][number];

/**
 * The option that was meant: by its whole name, or by words of it that fit no other one, however
 * they are put ("就桌面那个"). "unsure": they fit several, or one of the two says "not", "undo" or
 * "keep" and the other does not.
 */
function named(spoken: string, question: UserQuestion): Option | "unsure" | undefined {
  const said = bare(spoken);
  const whole = question.options.filter(({ label }) => bare(label) === said);
  if (whole.length) return whole.length === 1 ? whole[0] : "unsure";
  if (CALLED_OFF.test(said)) return undefined;
  const count = COUNTS.find(([bareNumber]) => bareNumber.test(said));
  if (count) {
    const saying = question.options.filter(({ label }) => count[1].test(label));
    return saying.length === 1 ? saying[0] : "unsure";
  }
  const all = [...WORDS.segment(spoken.toLowerCase().replace(/\bdo not\b/g, "not"))]
    .filter(({ isWordLike }) => isWordLike)
    .map(({ segment }) => segment);
  const telling = all.filter((word) => !FILLERS.test(word));
  // "那个吧" points at one of them, but not at which.
  if (!telling.length) return all.length ? "unsure" : undefined;
  const plain = telling.filter((word) => !word.match(TURNS_ROUND)).map(figures);
  const things = plain.filter((word) => !DOINGS.test(word));
  const needed = things.length ? things : plain;
  // Nothing but a "不用": part of a name, or not about these at all.
  if (!needed.length)
    return question.options.some(({ label }) => bare(label).includes(said)) ? "unsure" : undefined;
  // One character is in too many names.
  if (needed.join("").length < 2) return undefined;
  const near = question.options.filter(({ label }) =>
    needed.every((word) => within(word, figures(label))),
  );
  if (!near.length) return undefined;
  const turned = turns(spoken);
  const fitting = near.filter(({ label }) => turns(label) === turned);
  const [only] = fitting;
  // Of several, a "not" decides when it was said, and never by being left out.
  if (!only || fitting.length > 1 || (near.length > 1 && !turned)) return "unsure";
  const done = deeds(spoken);
  const unsaid = deeds(only.label).some(
    (deed) =>
      !done.includes(deed) && !question.options.every(({ label }) => deeds(label).includes(deed)),
  );
  return unsaid ? "unsure" : only;
}

/** What follows the Bot's name when the words start with it, still as words. */
function withoutName(text: string, botName: string) {
  const name = callable(botName) ? bare(botName) : "";
  if (!name || !bare(text).startsWith(name)) return text;
  let seen = "";
  let at = 0;
  for (const char of text) {
    if (seen.length >= name.length) break;
    seen += bare(char);
    at += char.length;
  }
  return text.slice(at);
}

export type QuestionReply =
  | { kind: "choose"; optionId: string }
  /** `rest` is what they said after it, and goes out as their message. */
  | { kind: "dismiss"; rest?: string }
  /** Yes or no is no choice between several things, and some words fit two: it is asked again. */
  | { kind: "again" };

/** What `text` means to the open card; undefined: it is about something else. */
export function questionReply(
  text: string,
  open: OpenQuestion,
  botName = "",
): QuestionReply | undefined {
  const { question } = open;
  if (bareAnswer(text)) return { kind: "again" };
  const spoken = withoutName(text, botName).trim();
  const rest = spoken.replace(DISMISSED_FIRST, "");
  if (rest !== spoken) {
    const reply = questionReply(rest, open);
    // "算了，第一个吧" is a choice after all; "never mind the first one" may be the opposite.
    const apart = /[\p{P}\n]\s*$/u.test(spoken.slice(0, -rest.length));
    if (reply?.kind === "choose") return apart ? reply : { kind: "again" };
    return reply?.kind === "dismiss" || bareAnswer(rest) || THANKS.test(bare(rest))
      ? { kind: "dismiss" }
      : { kind: "dismiss", rest };
  }
  // "结束" ends conversation mode, unless an option is called that; as a part of names it is asked.
  const goodbye = spokenGoodbye(spoken, botName);
  if (goodbye) {
    const { word, short } = goodbye;
    const near = short ? question.options.filter(({ label }) => bare(label).includes(word)) : [];
    const called = near.filter(({ label }) => bare(label) === word);
    const [option] = called;
    if (called.length === 1 && option) return { kind: "choose", optionId: option.id };
    return near.length ? { kind: "again" } : undefined;
  }
  const closed = spoken.replace(/[\s\p{P}]*(?:吧|啊|呀|哦|please)?[\s\p{P}]*$/iu, "");
  const short = closed.replace(
    /^[\s\p{P}]*(?:(?:请|那就|就|我?要|我?选择?|用)+(?=.)|(?:please|i(?:['’]ll| will)? (?:take|want|choose)|choose|pick)\s+)/iu,
    "",
  );
  // The words as they were said come first: an option may itself be called "用 Chrome".
  for (const said of [spoken, closed, short]) {
    const words = bare(said);
    if (!words) continue;
    const picked = PICKED.exec(words)?.[1];
    if (picked) {
      const saying = named(picked, question);
      const count = COUNTS.find(([bareNumber]) => bareNumber.test(picked));
      const some = question.options.some(({ label }) => count?.[1].test(label));
      const option = some ? saying : question.options[Number(figures(picked)) - 1];
      if (!option || option === "unsure") return { kind: "again" };
      return { kind: "choose", optionId: option.id };
    }
    const at = LAST.test(words)
      ? question.options.length - 1
      : NUMBERS.findIndex((number) => number.test(words));
    const counted = question.options[at];
    const name = named(said, question);
    if (!counted && !name) {
      if (ORDINAL.test(words)) return { kind: "again" };
      continue;
    }
    const option = counted ?? name;
    // The third by its number, and part of another one's name: asked rather than guessed.
    if (name === "unsure" || option === "unsure" || !option || (name && option !== name))
      return { kind: "again" };
    return { kind: "choose", optionId: option.id };
  }
  const refused = bare(spoken).replace(/^[那嗯哦]/, "");
  const politely = refused.replace(/^(?:谢谢你?|thanks)|(?:谢谢你?|thanks)$/g, "");
  if (DISMISSALS.has(refused) || DISMISSALS.has(politely)) return { kind: "dismiss" };
  // "不要第一个" leaves open which of the others.
  const without = bare(short).replace(/^(?:不[要选用是]?|别[选用]?|not|no)/, "");
  return without !== bare(short) &&
    (LAST.test(without) || ORDINAL.test(without) || NUMBERS.some((number) => number.test(without)))
    ? { kind: "again" }
    : undefined;
}
