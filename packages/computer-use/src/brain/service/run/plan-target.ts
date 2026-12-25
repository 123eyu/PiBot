import { COMPUTER_ROWS_MAX, type ComputerElement } from "@pibot/computer-use-contract/full";

/**
 * How a plan step names what it acts on when the plan was written before that element existed (a
 * page a link opens, a folder just created): by its exact name, looked up when the step runs.
 */
export interface PlanTarget {
  name: string;
  role?: string;
  /** Exact text of the row, or exact name of the container, the element must be in. */
  within?: string;
}

export type PlanMatch =
  | { ok: true; element: ComputerElement }
  | { ok: false; reason: "not_found" | "ambiguous" | "read_incomplete" | "secure"; count: number };

const plain = (text: string | undefined) =>
  (text ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
const TEXT = /^(?:AXStaticText|Text|text|label|static)$/;
/** Text that cannot be edited; some systems call an editable field "text" as well. */
const LABEL = /^(?:AXStaticText|Text|label|static)$/;
const FIELD =
  /^(?:AX(?:TextField|TextArea|SearchField|ComboBox)|Edit|ComboBox|entry|text box|textbox|combo box)$/i;
const ROW = /^(?:AX(?:Outline)?Row|row|table row|DataItem|ListItem|list item)$/i;

/** What an element is called: its name, or for plain text the text itself. Never a field's value. */
const called = (e: ComputerElement) => plain(e.name) || (TEXT.test(e.role) ? plain(e.value) : "");
const sameRole = (role: string, wanted: string) =>
  role.replace(/^AX/, "").toLowerCase() === wanted.replace(/^AX/, "").toLowerCase();

/**
 * Whether values that a read holds back leave no doubt about such an element. They do for a text
 * or a field. Anything else is found by its name, which no read holds back; and `listed`,
 * the elements this run was shown as `role name`, has it by this very name, so it has one.
 */
export function foundByName(target: PlanTarget | undefined, listed: Iterable<string>) {
  const name = plain(target?.name);
  const role = target?.role;
  if (!name || !role) return false;
  if ([TEXT, LABEL, FIELD].some((kind) => kind.test(role) || kind.test(`AX${role}`))) return false;
  for (const said of listed) {
    const text = plain(said);
    if (text.endsWith(` ${name}`) && sameRole(text.slice(0, -name.length - 1), role)) return true;
  }
  return false;
}

/** Sheets, dialogs and popovers (AX, UIA and AT-SPI role names). */
const DIALOG = /^(?:AX(?:Sheet|Dialog|SystemDialog|Popover)|sheet|dialog|alert)$/i;
/** The same in the text of a tree. */
export const DIALOG_LINE =
  /^\s*- (?:AX(?:Sheet|Dialog|SystemDialog|Popover)|sheet|dialog|alert)\b/i;
const WINDOW = /^(?:AXWindow|Window|frame)$/i;
/** A label in a dialog often ends in a colon or dots that nobody writes when naming it. */
const heading = (text: string) => plain(text).replace(/\s*(?:[:：…]|\.{3})$/, "");

const ACTS_IN_DIALOG = /button|check ?box|radio/i;
const CLOSES = /^(?:close|cancel|关闭|關閉|取消)$/i;

/** What is open over the window: a sheet, a dialog, or a window inside it, with what it holds. */
export function openDialogs(elements: readonly ComputerElement[]) {
  const dialogs = new Map<string, { element: ComputerElement; inside: ComputerElement[] }>();
  // The dialogs each element is in. A parent comes before what it holds.
  const within = new Map<string, string[]>();
  for (const e of elements) {
    const around = (e.parent ? within.get(e.parent) : undefined) ?? [];
    for (const id of around) dialogs.get(id)?.inside.push(e);
    const own = e.depth > 0 && (DIALOG.test(e.role) || (WINDOW.test(e.role) && !!e.parent));
    if (own) dialogs.set(e.id, { element: e, inside: [] });
    within.set(e.id, own ? [...around, e.id] : around);
  }
  return [...dialogs.values()].map(({ element, inside }) => ({
    id: element.id,
    name: called(element),
    /** The dialog itself or something in it is called this. Never what a field holds. */
    says: (title: string) =>
      heading(title) !== "" &&
      [element, ...inside].some((e) => !e.secure && heading(called(e)) === heading(title)),
    fields: inside.filter((e) => FIELD.test(e.role)).map((e) => called(e)),
    /**
     * One field, and no button but the one that closes it, like Finder's "Go to Folder". What
     * saves, sends, deletes or replaces something has a button that says so, and one without a
     * name could be it.
     */
    onlyFinds:
      inside.filter((e) => FIELD.test(e.role)).length === 1 &&
      !inside.some((e) => e.secure) &&
      inside.some((e) => ACTS_IN_DIALOG.test(e.role)) &&
      inside.every((e) => !ACTS_IN_DIALOG.test(e.role) || CLOSES.test(called(e))),
  }));
}

/** The nearest row around an element, or that element itself. */
const rowAround = (elements: readonly ComputerElement[], e: ComputerElement) => {
  const byId = new Map(elements.map((one) => [one.id, one]));
  let at: ComputerElement | undefined = e;
  for (let hops = 0; at && hops < 64; hops++) {
    if (isEntry(at.role)) return at;
    at = at.parent ? byId.get(at.parent) : undefined;
  }
  return undefined;
};
const namedAround = (elements: readonly ComputerElement[], e: ComputerElement) => {
  const byId = new Map(elements.map((one) => [one.id, one]));
  let at = e.parent ? byId.get(e.parent) : undefined;
  for (let hops = 0; at && hops < 64; hops++) {
    if (called(at)) return `${at.role} ${called(at)}`;
    at = at.parent ? byId.get(at.parent) : undefined;
  }
  return undefined;
};

/**
 * Whether the element a target names now is the one it named in an earlier read. "same": the one
 * there was, or none was there. "several": the name fitted more than one then, and this is what
 * was left of them. "other": it fitted another one. "gone": right only if what it named then, and
 * what held that, is no longer there (`stillThere`), as on the next page of a form.
 */
export function sinceRead(
  before: readonly ComputerElement[],
  now: readonly ComputerElement[],
  target: PlanTarget,
  element: ComputerElement,
): "same" | "several" | "other" | "gone" {
  const was = named(before, target);
  const [one] = was;
  if (!one) return "same";
  const row = rowAround(now, element);
  const alike = (e: ComputerElement) => {
    if (e.id === element.id) return true;
    const had = rowAround(before, e);
    if (!row !== !had) return false;
    if (row && had) return row.id === had.id || (!!called(row) && called(row) === called(had));
    const around = namedAround(now, element);
    return around !== undefined && around === namedAround(before, e);
  };
  if (was.length > 1) return was.some(alike) ? "several" : "gone";
  if (one.id === element.id) return "same";
  const there = one.bounds && JSON.stringify(one.bounds);
  if (alike(one) && there && there === JSON.stringify(element.bounds)) return "same";
  return row && rowAround(before, one) && !alike(one) ? "other" : "gone";
}

/** Whether something a target named in an earlier read or what held it is in a read of now. */
export function stillThere(
  before: readonly ComputerElement[],
  now: readonly ComputerElement[],
  target: PlanTarget,
) {
  const ids = new Set(now.map((e) => e.id));
  return named(before, target).some((e) => ids.has(e.id) || (!!e.parent && ids.has(e.parent)));
}

/**
 * The one element a target names in a read taken right now. Exact names only, and exactly one: no
 * match, several matches, or a cut-short read that could hide a second match all stop the plan.
 */
export function matchTarget(
  elements: readonly ComputerElement[],
  target: PlanTarget,
  truncated: boolean,
): PlanMatch {
  const found = named(elements, target);
  if (found.length > 1) return { ok: false, reason: "ambiguous", count: found.length };
  if (truncated) return { ok: false, reason: "read_incomplete", count: found.length };
  const element = found[0];
  if (!element) return { ok: false, reason: "not_found", count: 0 };
  if (element.secure) return { ok: false, reason: "secure", count: 1 };
  return { ok: true, element };
}

/** Every element a target can mean. */
function named(elements: readonly ComputerElement[], target: PlanTarget) {
  const name = plain(target.name);
  const byId = new Map(elements.map((e) => [e.id, e]));
  const parent = (e: ComputerElement) => (e.parent ? byId.get(e.parent) : undefined);
  let found = elements.filter(
    (e) => name !== "" && called(e) === name && (!target.role || sameRole(e.role, target.role)),
  );
  if (target.within !== undefined) {
    const within = plain(target.within);
    const rows = new Set<string>();
    for (const e of elements) {
      if (called(e) !== within) continue;
      for (let at: ComputerElement | undefined = e, hops = 0; at && hops < 64; hops++) {
        if (ROW.test(at.role)) {
          rows.add(at.id);
          break;
        }
        at = parent(at);
      }
    }
    found = found.filter((e) => {
      for (let at = parent(e), hops = 0; at && hops < 64; hops++) {
        if (rows.has(at.id) || called(at) === within) return true;
        // The nearest row decides: an outer table of the same name must not stand in for it.
        if (ROW.test(at.role)) return false;
        at = parent(at);
      }
      return false;
    });
  } else {
    // A link and the text inside it carry one name and are one thing to the person.
    const hits = new Set(found.map((e) => e.id));
    found = found.filter((e) => !(TEXT.test(e.role) && e.parent && hits.has(e.parent)));
  }
  // A field and the text in front of it carry one name; the field is what is filled and checked.
  if (!target.role && found.length > 1) {
    const fields = found.filter((e) => FIELD.test(e.role));
    if (fields.length === 1 && found.every((e) => LABEL.test(e.role) || e === fields[0]))
      found = fields;
  }
  return found;
}

const ENTRY =
  /^(?:AX(?:Outline)?(?:Row|Cell)|Row|DataItem|ListItem|TreeItem|table row|table cell|list item)$/i;
/** `role name` as the elements of a run are remembered. */
export const isEntry = (said: string | undefined) =>
  ENTRY.test(said ?? "") ||
  /^(?:AX(?:Outline)?(?:Row|Cell)|Row|DataItem|ListItem|TreeItem) /i.test(said ?? "");

/**
 * The names of the entries selected in the list that holds this one. Undefined when the read does
 * not show the entry as selected itself: then it says nothing about the choice.
 */
export function selectedWith(elements: readonly ComputerElement[], id: string) {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const up = (e: ComputerElement) => (e.parent ? byId.get(e.parent) : undefined);
  /** The outermost entry around an element, and what holds that. */
  const placed = (e: ComputerElement) => {
    let entry = isEntry(e.role) ? e : undefined;
    let at = up(e);
    for (let hops = 0; at && isEntry(at.role) && hops < 64; hops++) {
      entry = at;
      at = up(at);
    }
    return { entry, list: at?.id };
  };
  const one = byId.get(id);
  const own = one && placed(one);
  if (!own?.entry || own.list === undefined) return undefined;
  const chosen = new Set<string>();
  for (const e of elements) {
    if (!e.selected || !isEntry(e.role)) continue;
    const { entry, list } = placed(e);
    if (entry && list === own.list) chosen.add(entry.id);
  }
  if (!chosen.has(own.entry.id)) return undefined;
  const names = new Map<string, string>();
  for (const e of elements) {
    const said = e.secure ? "" : (called(e) || plain(TEXT.test(e.role) ? e.value : "")).trim();
    if (!said) continue;
    let at: ComputerElement | undefined = e;
    for (let hops = 0; at && !chosen.has(at.id) && hops < 64; hops++) at = up(at);
    if (at && !names.has(at.id)) names.set(at.id, said);
  }
  return [...chosen].map((entry) => names.get(entry) ?? "?");
}

/** What a value beside an entry of a list that is to be selected says; an entry itself takes none. */
export type BesideEntry =
  /** The entry itself: nothing that is not said already. The answer says how to select several. */
  | { means: "nothing" }
  /** Ids of more entries: all of them are to be selected, together. */
  | { means: "more"; ids: string[] }
  /** Something that selecting this one entry would leave out. */
  | { means: "unknown" };

/**
 * Undefined when there is no value, the element is no entry, or the value is the name of another
 * entry: the host judges those. `shown`: what the model was shown under an id.
 */
export function besideEntry(
  elements: ReadonlyMap<string, string> | undefined,
  shown: (id: string) => { role: string; name?: string } | undefined,
  id: string | undefined,
  value: string | undefined,
): BesideEntry | undefined {
  const saidOf = (one: string) => {
    const known = elements?.get(one);
    if (known !== undefined) return known;
    const before = shown(one);
    return before && `${before.role}${before.name ? ` ${before.name}` : ""}`;
  };
  if (value === undefined || id === undefined || !isEntry(saidOf(id))) return undefined;
  const named = value.normalize("NFC").trim();
  const own = saidOf(id)?.normalize("NFC") ?? "";
  if (!named || named === id || own.endsWith(` ${named}`) || /^(?:true|selected)$/i.test(named))
    return { means: "nothing" };
  for (const [other, text] of elements ?? [])
    if (other !== id && text.normalize("NFC").endsWith(` ${named}`) && isEntry(text))
      return undefined;
  const ids = new Set(
    named
      .replace(/^\[|\]$/g, "")
      .split(/[\s,;，；、]+/)
      .map((one) => one.replace(/^["']|["']$/g, ""))
      .filter(Boolean),
  );
  // One that is no entry the model was shown, and nothing says what the others were for.
  if (![...ids].every((one) => isEntry(saidOf(one)))) return { means: "unknown" };
  ids.delete(id);
  return ids.size && ids.size < COMPUTER_ROWS_MAX
    ? { means: "more", ids: [...ids] }
    : { means: ids.size ? "unknown" : "nothing" };
}

/** The value said the entry once more. Whoever does that may have meant to add it to a selection. */
export const spareValueText = {
  zh: "value 没有用上：选一项不需要它。每次 select 都会取代之前的选择；要同时选中几项，用一个 select，把它们全部列在 targets 里",
  en: "value was not used: selecting one entry needs none. Every select replaces the selection before it; to have several selected together, use one select with all of them in targets",
} as const;

export const besideEntryText = {
  zh: "没有执行：列表里的一项不带值，也看不懂这里的 value。只选这一项就去掉 value；要选几项，用 select 加 targets（每项写名称），或在 value 里只写这些项的 id，用逗号隔开",
  en: "nothing was done: an entry of a list takes no value, and what this value means is not clear. To select only this entry leave value out; to select several, use select with targets (the name of each), or put only the ids of those entries in value, separated by commas",
} as const;
