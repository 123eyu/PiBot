/**
 * A plan written one step per line instead of as a JSON array: the same steps and targets, fewer
 * characters for the model to write. Strict: a line that does not read exactly as one of the forms
 * below is not guessed at; the plan stops there and says which line.
 *
 *   [App] verb target… where a target is "exact name" or #elementId, then optionally
 *   in "row text" and as Role. Strings are JSON strings ("a\nb").
 *
 *   set T = "value"        type T = "text"       type = "text"      keys [T] cmd+s [x3]
 *   press T   focus T   scroll T   showmenu T    select T [= "option"]
 *   select T + T (several rows of one list, by name)
 *   menu "File" > "New Folder"                   drag T -> T        open "App"
 *   wait [T | title "Title"]                     read "text"
 *   check T [= "value"]    check no T            check count "text" = 3
 */
export type RawStep = Record<string, unknown>;

const PRESS = new Set(["click", "tap", "submit", "点击", "按", "提交"]);
/** The verbs a line may start with, for the message when one does not. */
export const PLAN_VERBS =
  "set, type, keys, press, focus, scroll, select, showmenu, menu, drag, open, wait, check, read";
const KEY = /^[a-z0-9[\]\\;',./`=-]+$/i;

class Reader {
  at = 0;
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  space() {
    while (this.text[this.at] === " " || this.text[this.at] === "\t") this.at++;
  }
  done() {
    this.space();
    return this.at >= this.text.length;
  }
  /** A bare word: letters, digits and the key and id characters. */
  word() {
    this.space();
    const match = /^[^\s"=>]+/.exec(this.text.slice(this.at));
    if (!match) return undefined;
    this.at += match[0].length;
    return match[0];
  }
  take(token: string) {
    this.space();
    if (!this.text.startsWith(token, this.at)) return false;
    this.at += token.length;
    return true;
  }
  string() {
    this.space();
    if (this.text[this.at] !== '"') return undefined;
    let end = this.at + 1;
    while (end < this.text.length && this.text[end] !== '"') end += this.text[end] === "\\" ? 2 : 1;
    if (end >= this.text.length) return undefined;
    try {
      const value: unknown = JSON.parse(this.text.slice(this.at, end + 1));
      this.at = end + 1;
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  /** "name" or #id, then `in "row"` and `as Role`. */
  target(): { elementId: string } | { target: Record<string, string> } | undefined {
    this.space();
    if (this.text[this.at] === "#") {
      this.at++;
      const id = this.word();
      return id ? { elementId: id } : undefined;
    }
    const name = this.string();
    if (name === undefined) return undefined;
    const target: Record<string, string> = { name };
    if (this.take("in ")) {
      const within = this.string();
      if (within === undefined) return undefined;
      target.within = within;
    }
    if (this.take("as ")) {
      const role = this.word();
      if (!role) return undefined;
      target.role = role;
    }
    return { target };
  }
}

/** The step one line stands for, or undefined when it is not exactly a step. */
export function planLine(line: string): RawStep | undefined {
  const r = new Reader(line.trim());
  let app: string | undefined;
  if (r.take("[")) {
    const end = r.text.indexOf("]", r.at);
    if (end < 0) return undefined;
    app = r.text.slice(r.at, end).trim();
    r.at = end + 1;
    if (!app) return undefined;
  }
  const written = r.word()?.toLowerCase();
  // Models reach for these on the last step of a form; each is a press, with a press's rules.
  const verb = written && PRESS.has(written) ? "press" : written;
  const step = ((): RawStep | undefined => {
    switch (verb) {
      case "press":
      case "focus":
      case "showmenu":
      case "scroll": {
        const target = r.target();
        const action = verb === "scroll" ? "scrollTo" : verb === "showmenu" ? "showMenu" : verb;
        return target && { action, ...target };
      }
      case "set":
      case "select": {
        const target = r.target();
        if (!target) return undefined;
        const action = verb === "set" ? "setValue" : "select";
        if (verb === "select" && r.take("+")) {
          const rows = [target];
          do {
            const row = r.target();
            if (!row) return undefined;
            rows.push(row);
          } while (r.take("+"));
          const targets = rows.flatMap((row) => ("target" in row ? [row.target] : []));
          return targets.length === rows.length ? { action, targets } : undefined;
        }
        // `set "Name" "value"` can only mean one thing; a select without "=" picks the row itself.
        if (!r.take("=") && verb === "select") return { action, ...target };
        const value = r.string();
        return value === undefined ? undefined : { action, ...target, value };
      }
      case "type": {
        const target = r.take("=") ? {} : r.target();
        if (!target) return undefined;
        if ("elementId" in target || "target" in target) if (!r.take("=")) return undefined;
        const text = r.string();
        return text ? { action: "keys", ...target, text } : undefined;
      }
      case "keys": {
        r.space();
        const target = r.text[r.at] === '"' || r.text[r.at] === "#" ? r.target() : {};
        if (!target) return undefined;
        const combo = r.word()?.toLowerCase().split("+");
        if (!combo?.length || combo.length > 5 || combo.some((key) => !KEY.test(key)))
          return undefined;
        const count = r.done() ? undefined : r.word();
        const times = count === undefined ? undefined : /^x(\d{1,2})$/.exec(count)?.[1];
        if (count !== undefined && times === undefined) return undefined;
        return { action: "keys", ...target, combo, ...(times ? { repeat: Number(times) } : {}) };
      }
      case "menu": {
        const path: string[] = [];
        do {
          const title = r.string();
          if (title === undefined) return undefined;
          path.push(title);
        } while (r.take(">"));
        return { action: "menu", path };
      }
      case "drag": {
        const from = r.target();
        if (!from || !r.take("->")) return undefined;
        const to = r.target();
        return to && { action: "drag", ...from, to };
      }
      case "open": {
        const name = r.string();
        return name ? { action: "open", app: name } : undefined;
      }
      case "wait": {
        if (r.done()) return { action: "wait" };
        if (r.take("title ")) {
          const title = r.string();
          return title === undefined ? undefined : { action: "wait", title };
        }
        const target = r.target();
        return target && "target" in target ? { action: "wait", ...target } : undefined;
      }
      case "read": {
        const contains = r.string();
        return contains ? { action: "read", contains } : undefined;
      }
      case "check": {
        if (r.take("count ")) {
          const contains = r.string();
          if (contains === undefined || !r.take("=")) return undefined;
          const count = r.word();
          return count && /^\d{1,3}$/.test(count)
            ? { action: "check", contains, count: Number(count) }
            : undefined;
        }
        const absent = r.take("no ");
        const target = r.target();
        if (!target || !("target" in target)) return undefined;
        if (absent) return { action: "check", ...target, absent: true };
        if (!r.take("=")) return { action: "check", ...target };
        const value = r.string();
        return value === undefined ? undefined : { action: "check", ...target, value };
      }
      default:
        return undefined;
    }
  })();
  if (!step || !r.done()) return undefined;
  // An open step names its app itself.
  return app && step.action !== "open" ? { ...step, app } : step;
}

/** The steps of a plan text, up to the first line that is not a step (1-based), if any. */
export function planLines(plan: string): { steps: RawStep[]; unread?: number } {
  const steps: RawStep[] = [];
  for (const [index, line] of plan.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const step = planLine(line);
    if (!step) return { steps, unread: index + 1 };
    steps.push(step);
  }
  return { steps };
}
