import type { ComputerElement } from "@pibot/computer-use-contract/full";
import { WEB_ROLE } from "./computer-observe.ts";
import { isEntry } from "./plan-target.ts";

/**
 * "Set the name of this file to …": the name of an entry in a list is no value the app lets anyone
 * set, it is edited in a field that a command opens. Told by the structure (the first text of its
 * row in a list), and only after the app refused the value; the command has to be in its menus.
 */

/** The command as the menus call it, in the languages Pi Bot speaks. */
export const RENAME_MENUS: readonly string[][] = [
  ["File", "Rename"],
  ["文件", "重新命名"],
  ["文件", "重命名"],
];

/** A page's date or time field: the value has to go in as keys. */
export const TAKES_KEYS = /^web_date_takes_keys\b/;
/** The value cannot be set there, and it is still what it was. */
export const NOT_SETTABLE = /^(?:element_value_not_settable|value_not_changed)\b/;

export interface Entry {
  id: string;
  name: string;
  /** The names in the same list, this one included. */
  names: string[];
}

const plain = (text: string | undefined) => (text ?? "").normalize("NFC").trim();
const TEXT = /^(?:AX(?:Cell|TextField|StaticText)|Text|Edit|label)$/i;
const ROW = /^(?:AX(?:Outline)?Row|DataItem|ListItem|TreeItem|table row|list item)$/i;

/** The entry whose name this element shows; nothing for any other text of the row. */
export function entryOf(elements: readonly ComputerElement[], id: string): Entry | undefined {
  if (elements.some((e) => WEB_ROLE.test(e.role))) return undefined;
  const byId = new Map(elements.map((e) => [e.id, e]));
  const rowOf = (e: ComputerElement | undefined) => {
    let at = e;
    for (let i = 0; at && i < 5; i++) {
      if (ROW.test(at.role)) return at;
      at = at.parent === undefined ? undefined : byId.get(at.parent);
    }
    return undefined;
  };
  const element = byId.get(id);
  const row = rowOf(element);
  if (!element || element.secure || !row || row.parent === undefined) return undefined;
  if (!isEntry(element.role) && !TEXT.test(element.role)) return undefined;
  const first = new Map<string, ComputerElement>();
  for (const e of elements) {
    const holder = rowOf(e);
    if (!holder || holder.parent !== row.parent || first.has(holder.id)) continue;
    if ((TEXT.test(e.role) || e === holder) && plain(e.name ?? e.value)) first.set(holder.id, e);
  }
  const own = first.get(row.id);
  const name = plain(own?.name ?? own?.value);
  if (!own || !name || (element !== row && plain(element.name ?? element.value) !== name))
    return undefined;
  const names = [...first.values()].map((e) => plain(e.name ?? e.value));
  // Two of one name: nobody could say afterwards which of them was renamed.
  return names.filter((other) => other === name).length === 1
    ? { id: own.id, name, names }
    : undefined;
}

const ending = (name: string) => /.(\.[^.\s/]+)$/.exec(name)?.[1] ?? "";
/** A version or a date after a dot is part of the name, not a file type. */
const isType = (text: string) => /^\.(?=.*[a-z])(?!v\d+$)[a-z0-9]{1,10}$/i.test(text);

/** The whole name afterwards: the file type stays unless another one was given. */
export function nameAfter(old: string, given: string) {
  const type = ending(old);
  return !type || isType(ending(given)) ? given : `${given}${isType(type) ? type : ""}`;
}

/** A name as Windows shows it where it hides the file type. */
export const withoutType = (text: string) => {
  const name = text.replace(/[\r\n]+$/, "");
  return name.slice(0, name.length - ending(name).length);
};

/** Whether a list already has this name; most file systems do not tell capitals apart. */
export const taken = (entry: Entry, name: string) =>
  entry.names.some(
    (other) => other !== entry.name && plain(other).toLowerCase() === plain(name).toLowerCase(),
  );

/** The field holds the name of this entry; a list may leave out the file type the field shows. */
export const isNameOf = (entry: Entry, field: string) => {
  const type = ending(plain(field));
  return (
    plain(field) === entry.name ||
    (isType(type) && plain(field).slice(0, -type.length) === entry.name)
  );
};

/** The new name is there once and the old one is gone. */
export function renamed(now: Entry["names"], old: string, name: string) {
  const count = (wanted: string) => now.filter((other) => other === plain(wanted)).length;
  return count(name) === 1 && (plain(old) === plain(name) || count(old) === 0);
}

/** The names of the list an entry was in, from a later read. */
export function namesBeside(elements: readonly ComputerElement[], other: string): string[] {
  for (const e of elements) {
    const entry = plain(e.name ?? e.value) === plain(other) ? entryOf(elements, e.id) : undefined;
    if (entry) return entry.names;
  }
  return [];
}

const NAME_BOX = /^(?:Edit|entry|text|text box)$/;
const LISTED = /^(?:ListItem|DataItem|TreeItem|list item|table row|tree item)$/;
/** Whether an element can be such a box at all, before a read is spent on it. */
export const maybeNameBox = (field: { role: string; name?: string; web: boolean }) =>
  !field.web && !field.name?.trim() && NAME_BOX.test(field.role);

/** The text box an app opened directly in a list, among its entries, to rename one of them. */
export interface NameBox {
  list: string;
  /** The name of the entry. */
  was: string;
}

const lists = (elements: readonly ComputerElement[]) => {
  const found = new Map<string, { names: string[]; chosen: string[]; boxes: ComputerElement[] }>();
  for (const e of elements) {
    if (e.parent === undefined) continue;
    const box = maybeNameBox({ role: e.role, ...(e.name ? { name: e.name } : {}), web: false });
    if (!box && !LISTED.test(e.role)) continue;
    const list = found.get(e.parent) ?? { names: [], chosen: [], boxes: [] };
    found.set(e.parent, list);
    if (box) list.boxes.push(e);
    else {
      list.names.push(plain(e.name ?? e.value));
      if (e.selected) list.chosen.push(plain(e.name ?? e.value));
    }
  }
  return found;
};

/** This element as such a box; nothing for any other text field. */
export function nameBoxOf(elements: readonly ComputerElement[], id: string): NameBox | undefined {
  if (elements.some((e) => WEB_ROLE.test(e.role))) return undefined;
  for (const [list, { names, chosen, boxes }] of lists(elements)) {
    const box = boxes.length === 1 && boxes[0]?.id === id ? boxes[0] : undefined;
    if (!box || !names.length) continue;
    // It opens with the name of its entry; once that is typed over, the selection still tells.
    // An empty one belongs to the list itself, as where recipients are added.
    const holds = plain(box.value);
    const was = names.includes(holds) ? holds : chosen.length === 1 ? chosen[0] : undefined;
    if (holds && was) return { list, was };
  }
  return undefined;
}

/**
 * What the list says once a name was typed: the box holding it proves nothing, since an app can
 * close the box and keep the old name. "open": the name is still being edited.
 */
export function nameNow(
  elements: readonly ComputerElement[],
  { list, was }: NameBox,
  wanted: readonly string[],
): "renamed" | "unchanged" | "open" | "unknown" {
  const all = lists(elements);
  const either = [was, ...wanted].map(plain).filter(Boolean);
  // A list can come back under another id.
  const alike = [...all.values()].filter(({ names }) => names.some((n) => either.includes(n)));
  const now = all.get(list) ?? (alike.length === 1 ? alike[0] : undefined);
  if (!now) return "unknown";
  if (now.boxes.length) return "open";
  const { names } = now;
  if (wanted.some((name) => plain(name) && renamed(names, was, name))) return "renamed";
  const kept = names.includes(was) && !wanted.some((name) => names.includes(plain(name)));
  return kept ? "unchanged" : "unknown";
}
