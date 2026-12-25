import { realpath } from "node:fs/promises";
import { abortable } from "../../core/abort.ts";

/** At most this many paths are taken from one message. */
export const MAX_TYPED_PATHS = 32;
const MAX_TEXT = 50_000;
const NAME_WORDS = 6;
const MAX_READINGS = 120;
const TRAILING_PUNCTUATION = /[.,;:!?。，；：！？）】》」”"']+$/u;
const CLOSING = /[\])）】》」”"'`]+$/u;

/** Chinese characters and punctuation: a sentence goes on after a path without a space. */
const HAN = "\\p{Script=Han}\\u3000-\\u303f\\uff00-\\uffef“”‘’…—";
const HAN_CHARACTER = new RegExp(`[${HAN}]`, "u");
// Quoted or bare absolute POSIX / tilde paths and Windows drive paths in the person's text.
const QUOTED_PATH = /["'「“]((?:~\/|\/|[A-Za-z]:[\\/])[^"'」”\r\n]{1,4096})["'」”]/g;
const PATH_START = new RegExp(`(?<=^|[\\s([${HAN}])(?:~\\/|\\/|[A-Za-z]:[\\\\/])`, "gu");
const BEFORE_PATH = /[\s([（【「“]/;
const BARE_PATH = /^[^\s"'`<>|*?\])）】」”]+/;
const EXTENSION_AT_END = /\.[A-Za-z]\w{0,7}$/;

interface TypedPathOptions {
  /** Absolute form of what was typed; undefined when it is not an absolute path. */
  absolute(value: string): string | undefined;
  home: string;
  signal: AbortSignal;
  /** Also leave out a name that only looks cut short, whether the longer one exists or not. */
  wholeNamesOnly: boolean;
}

/** "…/My Report.csv" unquoted reads as "…/My"; a folder of that name is not what was meant. */
function looksCut(value: string, rest: string): boolean {
  if (/^["'`<>|*?]/.test(rest)) return true;
  if (!/^[ \t]/.test(rest) || /\.\w{1,8}$/.test(value)) return false;
  // "~/reports 里的 a.csv": the sentence goes on, not the name.
  if (/^\s+[里中内下上的和与跟及或把将]/u.test(rest)) return false;
  for (const word of rest.trim().split(/\s+/).slice(0, NAME_WORDS)) {
    if (/^(?:["'`「“~/]|[A-Za-z]:[\\/])/.test(word)) return false;
    if (EXTENSION_AT_END.test(word.replace(TRAILING_PUNCTUATION, ""))) return true;
  }
  return false;
}

/** Every way to read where the path ends: before a Chinese character, or after one of its words. */
function readings(line: string, token: string): string[] {
  const found = new Set<string>();
  const add = (end: number) => {
    const typed = line.slice(0, end);
    for (const value of [typed, typed.replace(TRAILING_PUNCTUATION, "").replace(CLOSING, "")])
      if (value.length > 1) found.add(value);
  };
  add(token.length);
  let words = 0;
  for (let at = 1; at <= line.length && found.size < MAX_READINGS; at++) {
    const next = line.charAt(at);
    if (!next || /\s/.test(next)) {
      if (/\s/.test(line.charAt(at - 1))) continue;
      add(at);
      if (++words > NAME_WORDS) break;
      // Right after a separator nothing of the name was read: that is the folder it is in.
    } else if (HAN_CHARACTER.test(next) && !/[\\/\s]/.test(line.charAt(at - 1))) add(at);
  }
  return [...found].sort((a, b) => b.length - a.length);
}

/**
 * How a sentence goes on after a path without a space: "报告里有什么", "Downloads这个文件夹". Many of
 * these characters also start a word that can be part of a name (下半年, 对账单, 用户, 中文版): those
 * are left out, and so is a bare noun (整理, 统计), which counts only as a verb (整理一下, 统计出来).
 */
const SENTENCE_GOES_ON = new RegExp(
  `^(?:${[
    "[、：）】》」”’…—的]|里|[这那][个份些里边]",
    "下(?![半册集卷篇部午周月期季学载])|上(?![半册集卷篇部午周月期季学海])",
    "中(?![文期国英学级部心间秋])|内(?![部容存页])",
    "[和与跟及或]$|还有|以及|然后|帮我|帮忙|请(?=[帮把你])|所有|全部|最近的",
    "把(?![手关])|将(?![来军])|是|都|也|找|给|在(?![谈建线职])|从(?!业)",
    "对(?![账照外内公接策象话手])|比(?![例赛价对])|用(?![户途品量章工车料例])",
    "到(?![货期账访场岗])|就(?![业诊医])|并(?![购表行案发])|按(?![钮键揭])",
    "看(?![板图点护])|列(?![表车印])|读(?![书物者音])|删(?![减节改])",
    "有(?:什么|哪|多少|没有|几)|打开|打包(?!件)|压缩(?![包文])|复制(?=[到一给])",
    "移(?:[到至]|动(?!端))|转(?:[成为]|换(?![率器表]))|改[名成为]|重命名|发[给到]",
    "\\p{Script=Han}{1,2}一下",
    "(?:整理|清理|分类|归类|排序|统计|总结|汇总|分析|检查)(?:[好完掉到成]|出来|干净|一遍)",
  ].join("|")})`,
  "u",
);
/** "Downloads里的旧版", "报告副本": more likely the name of a file than a word about the folder. */
const LIKE_A_NAME =
  /^(?:[这那][个份些]|文件夹|目录|[里下上]面?|[内中的])*[^的有是把]{0,4}(?:版|副本|拷贝|草稿|终稿|定稿|备份|[vV]\d+|\d{4})$/u;
const MADE_INTO = /(?<!完)成|[为到给进]/u;

/**
 * What follows the cut may still belong to a name: "报告" of "报告旧版" or "报告旧版.csv", or "a.txt" of
 * "a.txt旧版.txt", none of which exists. Taking the shorter name would open a file or folder the
 * person did not name, so where the text does not clearly go on as a sentence the Bot asks.
 */
function nameGoesOn(value: string, rest: string): boolean {
  const text = rest.split(/[\s，。；！？]/u, 1)[0] ?? "";
  if (!text) return false;
  const longer = /[\\/]|[^\s.]\.[A-Za-z]\w{0,7}(?![\w.])/.test(text);
  if (EXTENSION_AT_END.test(value))
    return (
      longer &&
      !/^[和与跟及或]/u.test(text) &&
      !SENTENCE_GOES_ON.test(text) &&
      !MADE_INTO.test(text)
    );
  if (longer || LIKE_A_NAME.test(text)) return true;
  // "Downloads文件夹" is that folder, but "Downloads文件夹旧的" may be another one.
  const after = text.replace(/^(?:[这那][个份])?(?:文件夹|目录)/u, "");
  return after !== "" && !SENTENCE_GOES_ON.test(after);
}

async function exists(path: string, signal: AbortSignal): Promise<boolean> {
  const found = realpath(path).then(
    () => true,
    () => false,
  );
  return abortable(found, signal);
}

/**
 * The absolute paths a person typed, quoted or not. An unquoted one has no clear end, so the disk
 * decides: the longest name that exists counts. When that name goes on after a space, or the text
 * goes on like a name that does not exist, nothing is taken and the Bot asks.
 */
export async function typedPaths(text: string, options: TypedPathOptions): Promise<string[]> {
  if (!text || text.length > MAX_TEXT) return [];
  const { absolute, home, signal, wholeNamesOnly } = options;
  const paths: string[] = [];
  const take = (value: string) => {
    const path = absolute(value.trim().replace(TRAILING_PUNCTUATION, ""));
    if (path && paths.length < MAX_TYPED_PATHS * 2) paths.push(path);
  };
  for (const match of text.matchAll(QUOTED_PATH)) {
    // 'Bob's notes': the apostrophe closed the quote in the middle of the name.
    if (wholeNamesOnly && /^\w/.test(text.slice(match.index + match[0].length))) continue;
    take(match[1] ?? "");
  }
  // Same length, so that positions stay true.
  const unquoted = text.replace(QUOTED_PATH, (quoted) => " ".repeat(quoted.length));
  const starts = [...unquoted.matchAll(PATH_START)].filter((match) => {
    const before = unquoted.charAt(match.index - 1);
    // "文件夹/tmp" is a relative path; after Chinese text only a path in home is surely absolute.
    return (
      !before ||
      BEFORE_PATH.test(before) ||
      match[0] !== "/" ||
      unquoted.startsWith(`${home}/`, match.index)
    );
  });
  let consumed = 0;
  let inName = 0;
  let checked = 0;
  for (const [index, start] of starts.entries()) {
    signal.throwIfAborted();
    const before = unquoted.charAt(start.index - 1);
    if (start.index < inName) continue;
    if (start.index < consumed && !HAN_CHARACTER.test(before)) continue;
    const line = unquoted.slice(start.index, start.index + 1024).split(/[\r\n]/, 1)[0] ?? "";
    const token = BARE_PATH.exec(line)?.[0] ?? "";
    if (token.length <= start[0].length) continue;
    if (++checked > MAX_TYPED_PATHS * 2) break;
    // "…/a.csv和~/b.csv": the next path starts inside this one's word.
    const next = starts
      .slice(index + 1)
      .find((other) => HAN_CHARACTER.test(unquoted.charAt(other.index - 1)));
    const limit = AbortSignal.any([signal, AbortSignal.timeout(2_000)]);
    let value: string | undefined;
    try {
      for (const reading of readings(line, token)) {
        const path = absolute(reading);
        if (!path || !(await exists(path, limit))) continue;
        value = reading;
        break;
      }
    } catch {
      // Too slow to tell what was meant (a disk that is away): not taken.
      signal.throwIfAborted();
    }
    consumed = Math.max(consumed, start.index + token.length);
    if (!value) continue;
    inName = start.index + value.length;
    // The word breaks off at a bracket or quote, but the name on disk does not: "说明（旧）.csv".
    const head = value.length > token.length ? value : token;
    if (/\s/.test(head)) continue;
    const end = next ? Math.min(line.length, next.index - start.index) : line.length;
    const whole = value.length >= token.replace(TRAILING_PUNCTUATION, "").length;
    if (whole) {
      if (wholeNamesOnly && looksCut(head, line.slice(head.length))) continue;
    } else if (nameGoesOn(value, line.slice(value.length, Math.max(end, value.length)))) continue;
    const path = absolute(value);
    if (path) paths.push(path);
  }
  return paths;
}
