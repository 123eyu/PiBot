/*
 * Incremental sentence picker for streaming voice replies: hands out complete, speakable pieces
 * as text arrives without leaking incomplete markdown, abbreviations, decimals or secrets.
 * Pure functions: no React, no timers.
 */

import { safeToSay, secretFollows, speakable } from "./conversation-text.ts";

/** Progress through a growing reply. Never mutated in place. */
export interface PieceState {
  /** Characters of the reply already dealt with. */
  readonly from: number;
  /** Spoken characters given out so far. */
  readonly used: number;
  /** True once the spoken character limit has been reached; nothing further is given out. */
  readonly full: boolean;
  /** The last sentence announced a secret: the next one is left out. */
  readonly hidden: boolean;
}

export const FRESH: PieceState = Object.freeze({
  from: 0,
  used: 0,
  full: false,
  hidden: false,
});

/** Adjacent short sentences completed in the same call are joined up to this length. */
const JOIN_MAX_CHARS = 40;
/** Large cap passed to speakable() so a single complete sentence is filtered, not truncated. */
const UNCUT = Number.MAX_SAFE_INTEGER;

/** Common single-dot abbreviations that do not end a sentence before a space. */
const ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "mx",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "rev",
  "gen",
  "col",
  "lt",
  "capt",
  "sgt",
  "gov",
  "sen",
  "pres",
  "hon",
  "vs",
  "etc",
  "approx",
  "dept",
  "est",
  "fig",
  "vol",
  "inc",
  "ltd",
  "corp",
  "jan",
  "feb",
  "apr",
  "jun",
  "jul",
  "aug",
  "sep",
  "sept",
  "oct",
  "nov",
  "dec",
  "mon",
  "tue",
  "tues",
  "thu",
  "thur",
  "thurs",
  "fri",
]);

/** Dotted multi-part abbreviations such as e.g., i.e., U.S., U.S.A., Ph.D., a.m. */
const DOTTED_ABBR = /(?:^|[^A-Za-z0-9.])(?:[A-Za-z]{1,2}\.)+[A-Za-z]\.$/;
const SINGLE_WORD_BEFORE_DOT = /(?:^|[^A-Za-z0-9.])([A-Za-z]+)\.$/;
const URL_START = /^https?:\/\//i;
/** Characters that terminate a bare URL in mixed Latin/CJK prose. */
const URL_STOP = /[\s\u3000-\u303f\uff00-\uffef\p{Script=Han}]/u;
const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

type BracketScan =
  | { readonly kind: "wait" }
  | { readonly kind: "unclosed" }
  | { readonly kind: "link"; readonly label: string; readonly end: number }
  | { readonly kind: "plain"; readonly end: number };

/** Find a closing run of at least `minTicks` backticks, returning the index just past the run. */
function findClosingTicks(text: string, from: number, minTicks: number): number {
  let i = from;
  while (i < text.length) {
    const at = text.indexOf("`", i);
    if (at < 0) return -1;
    let end = at;
    while (end < text.length && text[end] === "`") end++;
    if (end - at >= minTicks) return end;
    i = end;
  }
  return -1;
}

/**
 * Scan `[...]` (and an optional `(...)` link target immediately after it) starting at `open`.
 * Holds while the bracket or target is still unclosed and more text may arrive.
 */
function scanBracket(text: string, open: number, finished: boolean): BracketScan {
  let depth = 1;
  let i = open + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    i++;
  }
  if (depth > 0) return finished ? { kind: "unclosed" } : { kind: "wait" };

  const closeBracket = i - 1;
  const after = i;
  if (after === text.length) {
    return finished ? { kind: "plain", end: after } : { kind: "wait" };
  }
  if (text[after] !== "(") return { kind: "plain", end: after };

  let parenDepth = 1;
  let p = after + 1;
  while (p < text.length && parenDepth > 0) {
    const ch = text[p];
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth--;
    p++;
  }
  if (parenDepth > 0) return finished ? { kind: "unclosed" } : { kind: "wait" };
  return { kind: "link", label: text.slice(open + 1, closeBracket), end: p };
}

/** Strip code, images, nested link targets and URLs from a closed link's label text. */
function cleanLinkLabel(label: string): string {
  return label
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/`[\s\S]*$/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S*/gi, " ");
}

/** Whether the period at `dotIndex` belongs to a list marker or known abbreviation, not a sentence end. */
function isNonEndPeriod(text: string, dotIndex: number): boolean {
  const lineStart = text.lastIndexOf("\n", dotIndex - 1) + 1;
  const before = text.slice(lineStart, dotIndex);
  // Markdown ordered list marker at the start of a line ("1. First item").
  if (/^[ ]{0,3}\d+$/.test(before)) return true;

  const upToDot = text.slice(lineStart, dotIndex + 1);
  if (DOTTED_ABBR.test(upToDot)) return true;

  const wordMatch = SINGLE_WORD_BEFORE_DOT.exec(upToDot);
  if (!wordMatch) return false;
  const word = (wordMatch[1] ?? "").toLowerCase();
  if (ABBREVIATIONS.has(word)) return true;
  if (word === "al" && /\bet\s+al\.$/i.test(upToDot)) return true;
  return false;
}

/**
 * Inspect what follows the horizontal space after a period.
 * A period ends a sentence before a capital letter, a digit-free word, or a Chinese character.
 */
function checkAfterPeriodSpace(
  text: string,
  spaceStart: number,
  finished: boolean,
): "end" | "no" | "wait" {
  let k = spaceStart;
  while (k < text.length && (text[k] === " " || text[k] === "\t")) k++;
  if (k === text.length) return finished ? "no" : "wait";

  const rest = text.slice(k);
  if (/^[\p{Lu}\p{Script=Han}]/u.test(rest)) return "end";

  if (/^\p{L}/u.test(rest)) {
    const word = /^[\p{L}\p{N}]+/u.exec(rest)?.[0] ?? "";
    if (/\p{N}/u.test(word)) return "no";
    // A lowercase word still at the end of streaming text could gain a digit ("v" -> "v2").
    if (k + word.length === text.length && !finished) return "wait";
    return "end";
  }

  return "no";
}

interface ExtractedPiece {
  readonly cleaned: string;
  readonly end: number;
}

/**
 * Scan one complete piece (sentence or skipped block/line) starting at `start`.
 * Returns undefined when the current piece is still open and needs more characters.
 */
function extractNext(text: string, start: number, finished: boolean): ExtractedPiece | undefined {
  if (start >= text.length) return undefined;

  let i = start;
  let buf = "";

  // Line-start constructs: blank lines, tables ("| ..."), and heading marks ("# ...").
  if (i === 0 || text[i - 1] === "\n") {
    let k = i;
    while (k < text.length && (text[k] === " " || text[k] === "\t")) k++;
    if (k === text.length) {
      return finished ? { cleaned: "", end: text.length } : undefined;
    }
    if (text[k] === "\n") return { cleaned: "", end: k + 1 };
    if (text[k] === "\r") {
      if (k + 1 === text.length) return finished ? { cleaned: "", end: k + 1 } : undefined;
      return { cleaned: "", end: text[k + 1] === "\n" ? k + 2 : k + 1 };
    }
    if (text[k] === "|") {
      const nl = text.indexOf("\n", k + 1);
      if (nl < 0) return finished ? { cleaned: "", end: text.length } : undefined;
      return { cleaned: "", end: nl + 1 };
    }
    if (k - i <= 3 && text[k] === "#") {
      let h = k;
      while (h < text.length && text[h] === "#") h++;
      const hashes = h - k;
      if (hashes >= 1 && hashes <= 6) {
        if (h === text.length) return finished ? { cleaned: "", end: text.length } : undefined;
        if (text[h] === " " || text[h] === "\t") {
          while (h < text.length && (text[h] === " " || text[h] === "\t")) h++;
          i = h;
        } else if (text[h] === "\n") {
          return { cleaned: "", end: h + 1 };
        } else if (text[h] === "\r") {
          if (h + 1 === text.length) return finished ? { cleaned: "", end: h + 1 } : undefined;
          return { cleaned: "", end: text[h + 1] === "\n" ? h + 2 : h + 1 };
        }
      }
    }
  }

  while (i < text.length) {
    const ch = text[i];

    // Fenced code blocks (```...```) and inline code (`...`).
    if (ch === "`") {
      let runEnd = i;
      while (runEnd < text.length && text[runEnd] === "`") runEnd++;
      const ticks = runEnd - i;
      // 1 or 2 backticks at the streaming frontier could still grow into ``` or ``...``.
      if (runEnd === text.length && !finished && ticks < 3) return undefined;

      const close = findClosingTicks(text, runEnd, ticks);
      if (close < 0) {
        if (!finished) return undefined;
        return { cleaned: buf, end: text.length };
      }
      buf += " ";
      i = close;
      continue;
    }

    // Images (![alt](url)) or exclamation marks.
    if (ch === "!") {
      if (i + 1 === text.length) {
        if (!finished) return undefined;
        buf += "!";
        return { cleaned: buf, end: i + 1 };
      }
      if (text[i + 1] === "[") {
        const bracket = scanBracket(text, i + 1, finished);
        if (bracket.kind === "wait") return undefined;
        if (bracket.kind === "unclosed") return { cleaned: buf, end: text.length };
        if (bracket.kind === "link") {
          buf += " ";
          i = bracket.end;
          continue;
        }
        // A bare "![alt]" at the end of a finished message is a truncated image, not punctuation.
        if (bracket.end === text.length) return { cleaned: buf, end: text.length };
        buf += "!";
        return { cleaned: buf, end: i + 1 };
      }
      let end = i + 1;
      while (end < text.length && (text[end] === "!" || text[end] === "?")) {
        if (text[end] === "!") {
          if (end + 1 === text.length && !finished) return undefined;
          if (end + 1 < text.length && text[end + 1] === "[") break;
        }
        end++;
      }
      if (end === text.length && !finished) return undefined;
      buf += text.slice(i, end);
      return { cleaned: buf, end };
    }

    // Question marks (coalesced with contiguous ? or ! except a ! starting ![).
    if (ch === "?") {
      let end = i + 1;
      while (end < text.length && (text[end] === "!" || text[end] === "?")) {
        if (text[end] === "!") {
          if (end + 1 === text.length && !finished) return undefined;
          if (end + 1 < text.length && text[end + 1] === "[") break;
        }
        end++;
      }
      if (end === text.length && !finished) return undefined;
      buf += text.slice(i, end);
      return { cleaned: buf, end };
    }

    // Fullwidth CJK end marks finish immediately even as the last character.
    if (ch === "。" || ch === "！" || ch === "？") {
      buf += ch;
      return { cleaned: buf, end: i + 1 };
    }

    // A table without bars at its sides: the rest of the line is not for the ear.
    if (ch === "|" && i > start && /\s/.test(text[i - 1] ?? "")) {
      if (i + 1 === text.length && !finished) return undefined;
      if (/\s/.test(text[i + 1] ?? " ")) {
        const nl = text.indexOf("\n", i);
        if (nl < 0) return finished ? { cleaned: "", end: text.length } : undefined;
        return { cleaned: "", end: nl + 1 };
      }
    }

    // Line breaks always end a sentence.
    if (ch === "\n") return { cleaned: buf, end: i + 1 };
    if (ch === "\r") {
      if (i + 1 === text.length) return finished ? { cleaned: buf, end: i + 1 } : undefined;
      return { cleaned: buf, end: text[i + 1] === "\n" ? i + 2 : i + 1 };
    }

    // Markdown links ([label](url)) or plain brackets ([Enter]).
    if (ch === "[") {
      const bracket = scanBracket(text, i, finished);
      if (bracket.kind === "wait") return undefined;
      if (bracket.kind === "unclosed") return { cleaned: buf, end: text.length };
      if (bracket.kind === "link") {
        const label = cleanLinkLabel(bracket.label).trim();
        buf += label ? label : " ";
        i = bracket.end;
        continue;
      }
      buf += text.slice(i, bracket.end);
      i = bracket.end;
      continue;
    }

    // Bare URLs (http:// or https://): omitted, keeping sentence-ending punctuation after them.
    if (ch === "h" || ch === "H") {
      const prefix = URL_START.exec(text.slice(i, i + 8))?.[0];
      if (prefix) {
        let j = i + prefix.length;
        while (j < text.length && !URL_STOP.test(text[j] ?? "")) j++;
        if (j === text.length) {
          if (!finished) return undefined;
          return { cleaned: buf, end: text.length };
        }
        // Check trailing . ! ? right before whitespace as sentence-ending punctuation.
        let punctStart = j;
        while (
          punctStart > i + prefix.length &&
          (text[punctStart - 1] === "." ||
            text[punctStart - 1] === "!" ||
            text[punctStart - 1] === "?")
        ) {
          punctStart--;
        }
        const trailing = text.slice(punctStart, j);
        const nextChar = text[j];
        if (trailing && (nextChar === " " || nextChar === "\t")) {
          if (trailing.includes("!") || trailing.includes("?")) {
            return { cleaned: buf, end: j };
          }
          const verdict = checkAfterPeriodSpace(text, j, finished);
          if (verdict === "wait") return undefined;
          if (verdict === "end") return { cleaned: buf, end: j };
        }
        if (buf.length > 0 && !/\s$/.test(buf) && !/[。！？，；：]/.test(nextChar ?? "")) {
          buf += " ";
        }
        i = j;
        continue;
      }
    }

    // ASCII period: sentence end only before space + capital / digit-free word / Chinese char.
    if (ch === ".") {
      if (i + 1 === text.length) {
        if (!finished) return undefined;
        buf += ".";
        return { cleaned: buf, end: i + 1 };
      }
      const next = text[i + 1];
      if (next !== " " && next !== "\t") {
        buf += ".";
        i++;
        continue;
      }
      if (isNonEndPeriod(text, i)) {
        buf += ".";
        i++;
        continue;
      }
      const verdict = checkAfterPeriodSpace(text, i + 1, finished);
      if (verdict === "wait") return undefined;
      if (verdict === "end") {
        buf += ".";
        return { cleaned: buf, end: i + 1 };
      }
      buf += ".";
      i++;
      continue;
    }

    buf += ch;
    i++;
  }

  return finished ? { cleaned: buf, end: text.length } : undefined;
}

/** Check safety across the whole sentence before speakable(), so internal period splits cannot leak half a secret sentence. */
function isWholeSentenceSafe(cleaned: string): boolean {
  const withoutEmphasis = cleaned.replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1");
  return safeToSay(withoutEmphasis);
}

function joinPair(left: string, right: string): { readonly text: string; readonly added: number } {
  // CJK sentences (and fullwidth punctuation) join without a space, Latin ones with one.
  const sep = /[\u3000-\u9fff\uff00-\uffef]$/.test(left) ? "" : " ";
  return { text: `${left}${sep}${right}`, added: sep.length };
}

/**
 * Extract the next complete, speakable lines from a growing assistant reply.
 * Same input always yields the same result; `state` is never mutated.
 */
export function nextPieces(
  state: PieceState,
  text: string,
  finished: boolean,
  limit: number,
): { lines: string[]; state: PieceState } {
  if (state.full) return { lines: [], state };
  if (limit <= 0) {
    return { lines: [], state: { ...state, full: true } };
  }

  let pos = Math.min(Math.max(0, state.from), text.length);
  let used = state.used;
  let full = false;
  let hidden = state.hidden;
  const accepted: string[] = [];

  while (pos < text.length) {
    const piece = extractNext(text, pos, finished);
    if (!piece) break;

    const { cleaned, end } = piece;
    if (!cleaned.trim()) {
      pos = end;
      continue;
    }
    const skipped = hidden;
    hidden = secretFollows(cleaned);
    if (skipped || hidden || !isWholeSentenceSafe(cleaned)) {
      pos = end;
      continue;
    }

    const spoken = speakable(cleaned, UNCUT);
    if (!spoken || !HAS_WORD_CHAR.test(spoken)) {
      pos = end;
      continue;
    }

    if (used === 0 && spoken.length > limit) {
      const cut = speakable(cleaned, limit);
      if (cut && HAS_WORD_CHAR.test(cut)) {
        accepted.push(cut);
        used = cut.length;
      }
      full = true;
      pos = end;
      break;
    }

    if (used + spoken.length > limit) {
      full = true;
      break;
    }

    accepted.push(spoken);
    used += spoken.length;
    pos = end;
  }

  // Join consecutive short sentences completed in this same call, without exceeding JOIN_MAX_CHARS or limit.
  const spare = Math.max(0, limit - used);
  const lines: string[] = [];
  let extra = 0;
  for (const sentence of accepted) {
    const prev = lines.at(-1);
    if (prev !== undefined) {
      const joined = joinPair(prev, sentence);
      if (
        joined.text.length <= JOIN_MAX_CHARS &&
        joined.text.length <= limit &&
        extra + joined.added <= spare
      ) {
        lines[lines.length - 1] = joined.text;
        extra += joined.added;
        continue;
      }
    }
    lines.push(sentence);
  }
  used += extra;

  if (pos === state.from && used === state.used && !full) {
    return { lines: [], state };
  }
  return { lines, state: { from: pos, used, full, hidden } };
}
