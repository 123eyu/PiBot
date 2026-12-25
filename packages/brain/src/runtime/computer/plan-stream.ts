import { planLine, type RawStep } from "./plan-lines.ts";

export type PlanStreamEvent =
  | { kind: "step"; step: RawStep; head: { app: string; window?: string } }
  /** Nothing more can be told before the call is complete; what was reported stands. */
  | { kind: "hold" };

/**
 * Reads the arguments of a ui_action call while the model is still writing them, and reports each
 * step of a plan as soon as it is complete. It only reads: whether a step may run is decided by
 * the caller, and the finished call is compared with what was reported here before anything else
 * runs. Anything unexpected (a step before the app is known, a repeated field, text that is not
 * JSON) ends the reporting; the complete call is then handled as it always was. So does a second
 * list of steps: a call with both `plan` and `actions` may be refused, and never runs both.
 * `lines` false: the model was not told of `plan`. Plain words there are a note the finished call
 * drops; a line that is a step ends the reporting.
 */
export function planArgumentStream(report: (event: PlanStreamEvent) => void, lines = true) {
  let held = false;
  const hold = () => {
    if (!held) report({ kind: "hold" });
    held = true;
  };
  // Where the reader is: before the object, in the top-level object (1), below it (2+).
  let depth = 0;
  let inString = false;
  let escaped = false;
  let unicode: string | undefined;
  let text = "";
  /** At depth 1: the key just read and whether its value is expected next. */
  let key: string | undefined;
  let expectsValue = false;
  const seen = new Set<string>();
  const top: Record<string, string> = {};
  /** The element of `actions` being collected, as raw JSON. */
  let element: string | undefined;
  /** The undecoded rest of the current line of `plan`. */
  let line = "";
  const head = () =>
    top.action === "batch" && top.app
      ? { app: top.app, ...(top.window ? { window: top.window } : {}) }
      : undefined;
  /** The field the steps come from; the other one must stay empty. */
  let from: string | undefined;
  const step = (raw: RawStep | undefined) => {
    const known = head();
    if (!raw || !known || (from !== undefined && from !== key)) return hold();
    if (key === "plan" && !lines) return hold();
    from = key;
    report({ kind: "step", step: raw, head: known });
  };
  const endLine = () => {
    const whole = line.trim();
    line = "";
    if (!whole) return;
    const read = planLine(whole);
    if (read || lines) step(read);
  };
  const closeString = () => {
    if (depth !== 1) return;
    if (!expectsValue) {
      key = text;
      if (seen.has(text)) hold();
      seen.add(text);
    } else {
      if (key === "plan") endLine();
      else if (key) top[key] = text;
      expectsValue = false;
    }
  };
  const char = (c: string) => {
    if (element !== undefined) element += c;
    if (inString) {
      const emit = (decoded: string) => {
        if (depth === 1 && expectsValue && key === "plan") {
          if (decoded === "\n") endLine();
          else line += decoded;
        } else if (depth === 1 && text.length < 4096) text += decoded;
      };
      if (unicode !== undefined) {
        unicode += c;
        if (unicode.length === 4) {
          const code = Number.parseInt(unicode, 16);
          unicode = undefined;
          if (Number.isNaN(code)) return hold();
          emit(String.fromCharCode(code));
        }
      } else if (escaped) {
        escaped = false;
        if (c === "u") unicode = "";
        else
          emit(({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" } as Record<string, string>)[c] ?? c);
      } else if (c === "\\") escaped = true;
      else if (c === '"') {
        inString = false;
        closeString();
      } else emit(c);
      return;
    }
    if (c === '"') {
      inString = true;
      text = "";
      // A plan or steps that start before the app is known cannot be followed.
      if (depth === 1 && expectsValue && key === "plan" && lines && !head()) hold();
      return;
    }
    if (c === "{" || c === "[") {
      depth++;
      if (depth === 2) {
        if (c !== "[" || key !== "actions" || !head()) {
          if (key === "actions") hold();
        }
        expectsValue = false;
      } else if (depth === 3 && c === "{" && key === "actions") element = "{";
      return;
    }
    if (c === "}" || c === "]") {
      depth--;
      if (depth === 2 && element !== undefined) {
        const raw = element;
        element = undefined;
        try {
          const parsed: unknown = JSON.parse(raw);
          step(parsed && typeof parsed === "object" ? (parsed as RawStep) : undefined);
        } catch {
          hold();
        }
      }
      // The call is complete: nothing more to read, and nothing wrong either.
      if (depth < 1) held = true;
      return;
    }
    if (depth === 1) {
      if (c === ":") expectsValue = true;
      else if (c === ",") expectsValue = false;
    }
  };
  return {
    push(delta: string) {
      for (const c of delta) {
        if (held) return;
        char(c);
      }
    },
  };
}
