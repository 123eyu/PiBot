/**
 * A window read again mostly repeats what the model already has. What it was shown is kept line by
 * line, exactly as it stood in an answer; a later `ui_tree` lists only what is new or changed and
 * says how many lines stayed as they were. A line counts as known only with the same id and the
 * same text, so an id that expired, a new value or a moved element is always listed.
 */
interface Seen {
  lines: Map<string, { line: string; call: number }>;
  /** The ids a query answered with, whether that answer was a short one, and its exact form. */
  queries: Map<string, { ids: Set<string>; short: boolean; form: string }>;
  call: number;
}
const runs = new WeakMap<object, Seen>();

/** Older answers may have been trimmed from the conversation. */
const RECENT_CALLS = 20;
const MIN_KNOWN = 10;
const MIN_SHARE = 0.6;
const GONE_LINES = 20;

const ID = / \[id=([^\]]*)\]/;
/** `- role "name" …` */
const NAMED = /^\s*- [^"[]*"/;
const plain = (line: string) => line.replace(/^\+ /, "").trimStart();

const seenBy = (context: object) => {
  const seen = runs.get(context) ?? { lines: new Map(), queries: new Map(), call: 0 };
  runs.set(context, seen);
  return seen;
};

/** Every answer to the model; `failed`: a refused step, after which the next read is a whole one. */
export function noteAnswer(context: object, text: string, acted: boolean, failed: boolean) {
  const seen = seenBy(context);
  seen.call++;
  if (failed) {
    seen.lines.clear();
    seen.queries.clear();
    return;
  }
  // The same read once more after a step is no request for the whole list.
  if (acted) for (const query of seen.queries.values()) query.short = false;
  for (const line of text.split("\n")) {
    const id = /^(?:\+ )?\s*- /.test(line) ? ID.exec(line)?.[1] : undefined;
    if (id !== undefined) seen.lines.set(id, { line: plain(line), call: seen.call });
  }
}

export function shortRead(
  context: object,
  asked: { window: string; filter?: string; depth?: number; maxNodes?: number },
  text: string,
  options: { cut: boolean; zh: boolean },
): string {
  const seen = seenBy(context);
  const key = JSON.stringify([asked.window, asked.filter?.toLowerCase()]);
  const form = JSON.stringify([asked.depth, asked.maxNodes]);
  const before = seen.queries.get(key);
  const lines = text.split("\n");
  const ids = new Set(lines.flatMap((line) => ID.exec(line)?.[1] ?? []));
  const known = (line: string) => {
    const id = ID.exec(line)?.[1];
    const shown = id === undefined ? undefined : seen.lines.get(id);
    return (
      !!shown &&
      seen.call - shown.call < RECENT_CALLS &&
      shown.line === plain(line) &&
      // Which entries match is the answer to a filter: only those it gave before go without saying.
      (asked.filter === undefined || before?.ids.has(id as string) === true)
    );
  };
  // A line without a name of its own is told by what it holds, so that comes with it.
  let holder: number | undefined;
  const fresh = lines.filter((line) => {
    const depth = line.length - line.trimStart().length;
    if (holder !== undefined && depth <= holder) holder = undefined;
    if (holder !== undefined) return true;
    if (known(line)) return false;
    if (!NAMED.test(line)) holder = depth;
    return true;
  });
  const same = lines.length - fresh.length;
  // Asked the same again although nothing was done in between: the model wants the list itself.
  const wantsAll = before?.short === true && before.form === form;
  const short = same >= MIN_KNOWN && same >= lines.length * MIN_SHARE && !wantsAll;
  seen.queries.set(key, { ids, short, form });
  if (!short) return text;
  // Beyond a limit nothing is known to be gone.
  const gone =
    options.cut || !before
      ? []
      : [...before.ids].flatMap((id) => (ids.has(id) ? [] : (seen.lines.get(id)?.line ?? [])));
  const { zh } = options;
  const head = fresh.length
    ? zh
      ? `只列出新的或改变的；其余 ${same} 行和你之前看到的完全一样，它们的 id 仍可用`
      : `Only what is new or changed is listed; the other ${same} lines are exactly as you saw them before, and their ids still work`
    : zh
      ? `这 ${same} 行和你之前看到的完全一样，没有再列出；它们的 id 仍可用`
      : `These ${same} lines are exactly as you saw them before and are not repeated; their ids still work`;
  return [
    head,
    ...fresh.map((line) => `+ ${line.trimStart()}`),
    ...gone.slice(0, GONE_LINES).map((line) => `- ${line.replace(ID, "")}`),
    ...(gone.length > GONE_LINES
      ? [
          zh
            ? `… 另有 ${gone.length - GONE_LINES} 行已不在`
            : `… ${gone.length - GONE_LINES} more are gone`,
        ]
      : []),
  ].join("\n");
}
