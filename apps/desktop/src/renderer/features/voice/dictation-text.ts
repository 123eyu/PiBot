/*
 * Where live dictation's words sit in the composer. Every stretch of speech owns a span of the
 * text; its span is rewritten while it is spoken and once more when it settles. Whatever the
 * person types belongs to them: typing before a span moves it, typing inside one splits it, and
 * a live stretch they edit is theirs from then on. Pure functions: no DOM, no React.
 */

export interface DictatedSpan {
  stretch: number;
  start: number;
  end: number;
  settled: boolean;
}

export interface Dictated {
  text: string;
  spans: readonly DictatedSpan[];
  /** Stretches the person edited while they were live, with how much of the live text they had. */
  taken: ReadonlyMap<number, string>;
}

export const dictated = (text: string): Dictated => ({ text, spans: [], taken: new Map() });

/** Where the next stretch continues when the caret has not been moved. */
export const dictationEnd = (state: Dictated) => state.spans.at(-1)?.end;

/**
 * The person changed the text; `caret` is where their edit ended and `cut` where what it replaced
 * began: words pasted over dictated ones are all theirs, also where both start the same.
 */
export function edited(
  state: Dictated,
  next: string,
  caret: number | undefined,
  cut = Number.POSITIVE_INFINITY,
): Dictated {
  const old = state.text;
  if (next === old) return state;
  // An edit ends at the caret; without that hint "aa" typed before an "a" is ambiguous.
  let tail = 0;
  if (caret !== undefined && old.endsWith(next.slice(caret))) tail = next.length - caret;
  else
    while (
      tail < Math.min(old.length, next.length) &&
      old[old.length - 1 - tail] === next[next.length - 1 - tail]
    )
      tail++;
  tail = Math.min(tail, old.length, next.length);
  let from = 0;
  const most = Math.min(cut, Math.min(old.length, next.length) - tail);
  while (from < most && old[from] === next[from]) from++;
  const to = old.length - tail;
  const shift = next.length - old.length;
  const taken = new Map(state.taken);
  const spans: DictatedSpan[] = [];
  for (const span of state.spans) {
    if (to <= span.start) spans.push({ ...span, start: span.start + shift, end: span.end + shift });
    else if (from >= span.end) spans.push(span);
    else {
      if (!span.settled)
        taken.set(span.stretch, (taken.get(span.stretch) ?? "") + old.slice(span.start, span.end));
      if (span.start < from) spans.push({ ...span, end: from, settled: true });
      if (to < span.end)
        spans.push({ ...span, start: to + shift, end: span.end + shift, settled: true });
    }
  }
  return { text: next, spans, taken };
}

/** A space between Latin words and after Latin punctuation; none in Chinese text. */
const gap = (left: string, right: string) =>
  /[\p{L}\p{N}.,!?;:)]$/u.test(left) && /^[A-Za-z0-9]/.test(right) ? " " : "";

/** Letters only, for finding how far an edited stretch had got. */
const same = (a: string, b: string) => a.replace(/\s/g, "") === b.replace(/\s/g, "");

/**
 * Writes a stretch's text: over its own span, or as a new one at `at`. Returns the new state and
 * the replaced range, so the caret can be kept where the person has it.
 */
export function written(
  state: Dictated,
  stretch: number,
  spoken: string,
  settled: boolean,
  at: number,
): { state: Dictated; start: number; end: number; next: number } {
  const index = state.spans.findIndex((span) => span.stretch === stretch && !span.settled);
  const span = state.spans[index];
  const kept = state.taken.get(stretch);
  let text = spoken;
  if (kept !== undefined) {
    if (settled) {
      // The final text covers words the person already changed: the live rest stands.
      const spans = state.spans.map((item) =>
        item.stretch === stretch ? { ...item, settled: true } : item,
      );
      return { state: { ...state, spans }, start: at, end: at, next: at };
    }
    // Only what was said after their edit; the live text grows without changing its start.
    let length = 0;
    while (length < spoken.length && !same(spoken.slice(0, length), kept)) length++;
    text = spoken.slice(length).trim();
    if (!text) return { state, start: at, end: at, next: at };
  }
  const start = span?.start ?? at;
  const end = span?.end ?? at;
  const before = state.text.slice(0, start);
  const after = state.text.slice(end);
  const put = `${gap(before, text)}${text}${gap(text, after)}`;
  const next = start + put.length;
  const shift = next - end;
  const spans = state.spans
    .filter((_, i) => i !== index)
    .map((item) =>
      item.start >= end && item !== span
        ? { ...item, start: item.start + shift, end: item.end + shift }
        : item,
    );
  spans.push({ stretch, start, end: next, settled });
  // In speaking order, so the last one is where speech continues.
  spans.sort((a, b) => a.stretch - b.stretch || a.start - b.start);
  return { state: { ...state, text: before + put + after, spans }, start, end, next };
}

/** Everything still live counts as final (the recognizer stopped early). */
export const allSettled = (state: Dictated): Dictated => ({
  ...state,
  spans: state.spans.map((span) => ({ ...span, settled: true })),
});

/** The dictated parts in text order, touching ones joined. */
export function runs(state: Dictated) {
  const out: { start: number; end: number }[] = [];
  for (const { start, end } of [...state.spans].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else out.push({ start, end });
  }
  return out;
}

/** The text without anything this dictation put in. */
export function withoutDictation(state: Dictated) {
  let text = "";
  let at = 0;
  for (const { start, end } of runs(state)) {
    text += state.text.slice(at, start);
    at = end;
  }
  return text + state.text.slice(at);
}

/** Where a caret goes when [start, end) became [start, next). */
export function moved(position: number, start: number, end: number, next: number) {
  if (position >= end) return position + next - end;
  return position <= start ? position : next;
}
