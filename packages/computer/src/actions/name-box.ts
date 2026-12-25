import type { RawElement } from "../core/types.ts";
import { type ElementFacts, ownLabel } from "./tree.ts";

/** UIA and AT-SPI role names; macOS tells such a field itself (`rename-field.ts`). */
const BOX = /^(?:Edit|entry|text|text box)$/;
const LIST = /^(?:List|DataGrid|Table|Tree|list|list box|table|tree|tree table)$/;
const ENTRY = /^(?:ListItem|DataItem|TreeItem|list item|table row|tree item)$/;
const WEB = /^(?:Document|document web)$/;

const roleAt = (ancestor = "") => ancestor.slice(0, ancestor.indexOf("\u0000"));
const shown = (text: string | undefined) => (text ?? "").normalize("NFC").trim();

const placed = ({ role, label, chain = [] }: Pick<ElementFacts, "role" | "label" | "chain">) =>
  BOX.test(role) &&
  !label?.trim() &&
  LIST.test(roleAt(chain[0])) &&
  !chain.some((up) => WEB.test(roleAt(up)));

export interface NameBox {
  /** It holds something else than the name of an entry beside it: somebody typed in it. */
  edited: boolean;
  /** The list has a row of column titles, and its entries show several texts each. */
  columns: boolean;
}

/**
 * The box for renaming an entry, on Windows and Linux: the only text box without a name directly
 * in a list, among its entries. The texts in the rows have a row around them and are none. It
 * opens holding the name of its entry, which stays listed; anything else in it was typed there.
 */
export function nameBoxIn(
  elements: readonly RawElement[],
  e: RawElement,
  facts: Pick<ElementFacts, "role" | "label" | "chain">,
): NameBox | undefined {
  if (!placed(facts) || e.parentIndex === undefined) return undefined;
  const beside = elements.filter((other) => other.parentIndex === e.parentIndex);
  const entries = beside.filter((other) => ENTRY.test(other.role));
  const boxes = beside.filter((other) => BOX.test(other.role) && !ownLabel(other)?.trim());
  if (!entries.length || boxes.length !== 1) return undefined;
  const texts = new Map(entries.map((entry) => [entry.index, 0]));
  for (const other of elements) {
    const had = other.parentIndex === undefined ? undefined : texts.get(other.parentIndex);
    if (had !== undefined && (BOX.test(other.role) || other.role === "Text"))
      texts.set(other.parentIndex as number, had + 1);
  }
  const holds = shown(e.value);
  return {
    edited: !entries.some((entry) => shown(entry.label ?? entry.value) === holds),
    // A tile shows several texts as well, one under the other.
    columns:
      beside.some((other) => other.role === "Header") &&
      [...texts.values()].some((count) => count > 1),
  };
}

const NAMED_ENTRY = /^(?:ListItem|TreeItem|list item|tree item)$/;
const FILE_MANAGER = /^explorer\.exe$|nautilus|nemo|caja|thunar|dolphin|pcmanfm/i;
/** What Windows calls its list of files, in File Explorer and in the file dialogs of every app. */
const SHELL_LIST = /^(?:Items View|项目视图)$/;
/**
 * The file or folder whose name this element is: the text in its row that holds it, or the row
 * itself. A value written there renames it at once, with no box open and nothing asked. Only in a
 * file manager (`appId`) or a file dialog: rows and cells anywhere else are there to be edited.
 * `chosen`: that entry is the only one selected in its list. `twice`: another one shown has the
 * same name, so the name does not say which file it is.
 */
export function entryNamed(elements: readonly RawElement[], e: RawElement, appId = "") {
  const byIndex = new Map(elements.map((other) => [other.index, other]));
  const up = (of: RawElement) =>
    of.parentIndex === undefined ? undefined : byIndex.get(of.parentIndex);
  const row = NAMED_ENTRY.test(e.role) ? e : BOX.test(e.role) ? up(e) : undefined;
  if (!row || !NAMED_ENTRY.test(row.role)) return undefined;
  const files =
    FILE_MANAGER.test(appId) ||
    elements.some((o) => o.role === "List" && SHELL_LIST.test(shown(o.label)));
  if (!files) return undefined;
  const name = shown(row.label ?? row.value);
  // A value nobody could read may be the name.
  // The row can leave out the file type that the field has, or the other way round.
  const value = e.value === undefined ? name : shown(e.value);
  const stem = (text: string) => text.replace(/(.)\.[^.\s/]{1,10}$/, "$1");
  if (!name || (value !== name && stem(value) !== name && value !== stem(name))) return undefined;
  const listOf = (of: RawElement) => {
    let at = up(of);
    for (let hops = 0; at && ENTRY.test(at.role) && hops < 64; hops++) at = up(at);
    return at?.index;
  };
  for (let at = up(row), hops = 0; at && hops < 64; at = up(at), hops++)
    if (WEB.test(at.role)) return undefined;
  const list = listOf(row);
  const chosen = elements.filter((o) => o.selected && ENTRY.test(o.role) && listOf(o) === list);
  const alike = elements.filter((o) => o.role === row.role && shown(o.label ?? o.value) === name);
  return { name, chosen: chosen.length === 1 && chosen[0] === row, twice: alike.length > 1 };
}

const MAC_LIST = /^AX(?:Outline|Table|List|Browser)$/;

/** What a list on macOS says, as hashes: only ever compared. */
export interface ListNames {
  /** Every text in it but those in text fields, and how often it is there. */
  names: Map<string, number>;
  /** The same without what looks like a file type. */
  stems: Set<string>;
  entries: number;
}
export interface MacList extends ListNames {
  list: RawElement;
  fields: RawElement[];
}

/** The lists of a window on macOS, but not those of a web page. */
export function macLists(
  elements: readonly RawElement[],
  /** Texts the window only displays (`whole` of a read). */
  texts: readonly { text: string; parentIndex?: number }[],
  hash: (text: string) => string,
): MacList[] {
  if (!elements.some((e) => MAC_LIST.test(e.role))) return [];
  const found = new Map<number, MacList>();
  /** The list each element is in; null inside a page. */
  const within = new Map<number, MacList | null | undefined>();
  const say = (at: MacList, text: string | undefined) => {
    const name = shown(text);
    if (!name) return;
    const key = hash(name);
    at.names.set(key, (at.names.get(key) ?? 0) + 1);
    const stem = name.replace(/\.[^.\s/]{1,10}$/, "");
    if (stem && stem !== name) at.stems.add(hash(stem));
  };
  for (const e of elements) {
    const around = e.parentIndex === undefined ? undefined : within.get(e.parentIndex);
    if (around === null || e.role === "AXWebArea") {
      within.set(e.index, null);
      continue;
    }
    if (around && e.parentIndex === around.list.index) around.entries++;
    if (MAC_LIST.test(e.role)) {
      const at: MacList = {
        list: e,
        fields: [],
        names: new Map(),
        stems: new Set(),
        entries: 0,
      };
      found.set(e.index, at);
      within.set(e.index, at);
      continue;
    }
    within.set(e.index, around);
    if (!around) continue;
    if (e.role === "AXTextField") around.fields.push(e);
    else {
      say(around, e.label);
      if (e.value !== e.label) say(around, e.value);
    }
  }
  for (const { text, parentIndex } of texts) {
    const around = parentIndex === undefined ? undefined : within.get(parentIndex);
    if (around) for (const line of new Set(text.split("\n"))) say(around, line);
  }
  return [...found.values()];
}

/**
 * Whether the only text field in a list on macOS, which had none before (`was`), holds something
 * nobody but the person can have put there. The name being edited is often in the field alone, so
 * what the list said before it opened counts as well. A list that gained an entry and lost no
 * text shows the box of a new one, with the app's own first name for it. Where no name can be read
 * at all it counts as typed: asking costs a turn, writing over their words costs their words.
 */
export function typedInMacBox(now: MacList, was: ListNames, hash: (text: string) => string) {
  const [box, another] = now.fields;
  const holds = shown(box?.value);
  if (!box || another || !holds || box.secure || ownLabel(box)?.trim()) return false;
  const key = hash(holds);
  if ([now, was].some(({ names, stems }) => names.has(key) || stems.has(key))) return false;
  const lost = [...was.names].some(([name, times]) => (now.names.get(name) ?? 0) < times);
  return lost || now.entries <= was.entries;
}

/**
 * The same box after its text changed: it is as wide as the text in it. The boxes of two entries
 * never lie over one another. The caller has compared everything else.
 */
export function grownNameBox(was: ElementFacts, now: ElementFacts): boolean {
  const [a, b] = [was.frame, now.frame];
  return (
    placed(was) &&
    placed(now) &&
    was.siblings === 1 &&
    now.siblings === 1 &&
    !!a &&
    !!b &&
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}
