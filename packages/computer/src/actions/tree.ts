import type { ComputerElement } from "@pibot/protocol-base";
import type { RawElement, Rect } from "../core/types.ts";
import { AUTOFILL_SHOWN, isAutofillButton } from "./autofill.ts";
import { TEXT_ROLE } from "./secure-input.ts";

export interface ElementFacts {
  secure: boolean;
  enabled?: boolean;
  frame?: Rect;
  /** The label as read; kept so a token from an older snapshot can be re-identified. */
  label?: string;
  role: string;
  /** What the driver says the element supports (macOS: AX action names such as AXPress). */
  actions: string[];
  /** The parent's token, when it has one (select on a cell selects its row). */
  parent?: string;
  /**
   * The ancestors as role+label pairs, from the parent up. Undefined when a parent token is
   * missing from that read (a truncated tree): an unprovable chain is not an identity. Stored on
   * the facts so a token issued to the model keeps its identity after the read is gone.
   */
  chain?: string[];
  /** Position among siblings with the same role and label, and how many of them there were. */
  ordinal?: number;
  siblings?: number;
  /**
   * The widest read its id was handed out from. Another read of the window may stop before this
   * element, and not finding it there says nothing about it.
   */
  limits?: { maxNodes: number; maxDepth: number };
  /**
   * A text element this read could not certify as "not a password field": input into it needs an
   * OS focus confirmation. Only set on text elements.
   */
  secureUnverified?: boolean;
  /** The read could not get what this field holds. */
  unread?: boolean;
  /** Whether a box is ticked or an entry selected; undefined when the read does not say. */
  selected?: boolean;
  /** Its row in a list, while that can be told from every other row (`rowsOf`). */
  row?: RowIdentity;
  /** The browser's own AutoFill button in a field (`autofill.ts`). */
  autofill?: boolean;
  /** A Document that is an app's own text area (Notepad), not a web page. */
  editor?: boolean;
}

/**
 * UIA calls both a web page and an app's text area a writable Document. A page sits deep inside
 * its browser, has elements in it, and its value is its address.
 */
function isEditor(e: RawElement, parent: RawElement | undefined, leaf: boolean) {
  if (e.role !== "Document" || !e.actions.includes("text") || !e.actions.includes("set_value"))
    return false;
  if (parent && WINDOW_ROLE.test(parent.role)) return true;
  return leaf && !/^[a-z][a-z0-9+.-]*:\S*$/i.test(e.value?.trim() ?? "");
}

// macOS AXSecureTextField (role or subrole) and AT-SPI "password text" surface with one of
// these words in the role Cua reports. Cua on Windows reports password edits as plain Edit,
// so Windows relies on the OS focus check instead (drivers/win-secure-focus.ts).
const SECURE_ROLE = /secure|password/i;
const SECURE_HINT = /^(secure|password|密码)/i;

export function isSecureElement(
  e: Pick<RawElement, "role" | "valueDescription" | "secure">,
): boolean {
  return (
    e.secure === true || SECURE_ROLE.test(e.role) || SECURE_HINT.test(e.valueDescription ?? "")
  );
}

/**
 * Check boxes, switches and radio buttons (AX, UIA and AT-SPI). A UIA switch is a Button that has a
 * state; a radio button on macOS has it in its value.
 */
const HAS_STATE =
  /^(?:AXCheckBox|AXSwitch|CheckBox|RadioButton|Button|check box|radio button|switch|toggle button)$/;

const clip = (text: string | undefined, max: number) =>
  text === undefined || text === ""
    ? undefined
    : text.length > max
      ? `${text.slice(0, max - 1)}…`
      : text;

/**
 * The label that names an element, never the text it holds. Cua on macOS fills `label` with the
 * element's own content when it has no title or description (TextEdit's document area, an
 * Electron input without aria-label), so a text element whose label equals its value is labelled
 * by what it contains. Keeping that as a label made every token issued before a
 * write stale, and — once values are hidden — leaked the content as the element's name.
 */
export function ownLabel(e: Pick<RawElement, "role" | "label" | "value">): string | undefined {
  if (e.label === undefined) return undefined;
  if (e.value !== undefined && RANGE_ROLE.test(e.role)) return withoutValue(e.label, e.value);
  if (!TEXT_ROLE.test(e.role) || e.value === undefined) return e.label;
  const label = e.label.trim();
  return label !== "" && label === e.value.trim() ? undefined : e.label;
}

// A window root (AX, UIA and AT-SPI role names).
const WINDOW_ROLE = /^(?:AXWindow|Window|window|frame|dialog)$/;

// Controls that hold a number on a range (AX, UIA and AT-SPI role names).
const RANGE_ROLE =
  /^(?:AX(?:Slider|Incrementor|ProgressIndicator|LevelIndicator|ValueIndicator|ScrollBar)|Slider|Spinner|ProgressBar|ScrollBar|slider|spin button|progress bar|scroll bar)$/i;

/**
 * A range control's label without its live value. WebKit names `<input type=range>` after its
 * `<label>`, which pages commonly end with the number ("Price limit 20"), so the name changed
 * with every step: the slider got a new identity, the value read-back after a write could not
 * find it (stale_element, B5), and every later step needed a fresh tree.
 */
function withoutValue(label: string, value: string): string | undefined {
  const v = value.trim();
  const l = label.trim();
  if (v === "" || l === "") return label;
  if (l === v) return undefined;
  return l.endsWith(v) && /[\s:：=]$/.test(l.slice(0, -v.length))
    ? l.slice(0, -v.length).trimEnd()
    : label;
}

/**
 * Role+label of every ancestor, nearest first. Computed from the read rather than from the token
 * facts of the parents: a container may be untokened (shown for context only) and a filter may
 * drop it, but the element's place in the tree is still what tells it apart. `undefined` when the
 * parent links do not close, since a chain that does not end at the root proves nothing.
 */
function ancestors(
  e: RawElement,
  byIndex: Map<number, RawElement>,
  place: Map<number, string>,
): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<number>([e.index]);
  for (let at = e.parentIndex === undefined ? undefined : byIndex.get(e.parentIndex); at; ) {
    if (seen.has(at.index) || out.length >= 64) return undefined;
    seen.add(at.index);
    // The window itself is named by its title, which changes under every element in it ("notes.txt"
    // becomes "notes.txt — Edited" after the first keystroke), so the first write made every
    // token of the document stale (X2: Cmd+S on the text view right after setting its text).
    // The snapshot is already per window, so its title adds nothing to tell elements apart.
    const label = at.parentIndex === undefined && WINDOW_ROLE.test(at.role) ? "" : ownLabel(at);
    out.push(`${at.role}\u0000${label ?? ""}${place.get(at.index) ?? ""}`);
    at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
  }
  return out;
}

/** What tells an element from its lookalikes: role, label, ancestors and its place among them. */
export interface ElementIdentity {
  role: string;
  label?: string;
  chain?: string[];
  ordinal: number;
  siblings: number;
}

/**
 * Identity of every element of one read, by raw index. Computed in one pass over the whole read so
 * the numbers are stable whether or not the caller later filters: a filter must not renumber the
 * tree, or an identical sibling would change places behind the model's back.
 */
export function identitiesOf(raw: RawElement[]): Map<number, ElementIdentity> {
  const byIndex = new Map<number, RawElement>();
  for (const e of raw) byIndex.set(e.index, e);
  const groupOf = (e: RawElement) =>
    `${e.parentIndex ?? "root"}\u0000${e.role}\u0000${ownLabel(e) ?? ""}`;
  const totals = new Map<string, number>();
  for (const e of raw) totals.set(groupOf(e), (totals.get(groupOf(e)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const ordinals = new Map<number, number>();
  // Where an ancestor sits among identical siblings, for ancestors that have any: 400 table rows
  // without labels each hold one "Approve" button, and without the row's place every button had
  // the same identity, so no action on one of them could be verified (B3). A labelled or unique
  // ancestor gets no mark, so a list that reorders its distinct rows keeps its identities.
  const place = new Map<number, string>();
  for (const e of raw) {
    const group = groupOf(e);
    const ordinal = seen.get(group) ?? 0;
    seen.set(group, ordinal + 1);
    ordinals.set(e.index, ordinal);
    if ((totals.get(group) ?? 1) > 1) place.set(e.index, `\u0000#${ordinal}`);
  }
  // A window's title is no part of what is in it (`ancestors`), so with two windows in one read
  // their unnamed text boxes were one and the same. The first keeps its place when others come.
  const windows = raw.filter((e) => e.parentIndex === undefined && WINDOW_ROLE.test(e.role));
  for (const [i, e] of windows.entries()) if (i > 0) place.set(e.index, `\u0000#${i}`);
  const out = new Map<number, ElementIdentity>();
  for (const e of raw) {
    const group = groupOf(e);
    const ordinal = ordinals.get(e.index) ?? 0;
    const chain = ancestors(e, byIndex, place);
    const label = ownLabel(e);
    out.set(e.index, {
      role: e.role,
      ...(label !== undefined ? { label } : {}),
      ...(chain ? { chain } : {}),
      ordinal,
      siblings: totals.get(group) ?? 1,
    });
  }
  return out;
}

const KEY_SEP = "\u001f";

/**
 * One string for that identity, so two reads (or a read and a remembered scan) can compare them
 * without repeating five field comparisons. Undefined when the ancestors are unknown: a chain that
 * does not end at the root cannot tell this field apart from another window's field on top of it.
 */
export function identityKey(
  id:
    | (Pick<ElementIdentity, "role" | "label" | "chain"> & {
        ordinal?: number;
        siblings?: number;
      })
    | undefined,
): string | undefined {
  // The facts kept for a token carry the place only when the read counted it; without it this is
  // not an identity either, so both sides of a comparison have to come from a counted read.
  if (!id?.chain || id.ordinal === undefined || id.siblings === undefined) return undefined;
  return [
    id.role,
    id.label ?? "",
    String(id.ordinal),
    String(id.siblings),
    id.chain.join(KEY_SEP),
  ].join(`${KEY_SEP}${KEY_SEP}`);
}

// Table / list rows across platforms (AX, UIA, AT-SPI role names).
const ROW_ROLE = /^(?:AX(?:Outline)?Row|row|table row|DataItem|ListItem|list item)$/i;
// How far up from a matched cell's text the row may be, and how much of it is shown.
const ROW_DEPTH = 4;
const ROW_CONTEXT_NODES = 40;

/**
 * What finds an element of a list again after the list was sorted. Rows mostly have no name of
 * their own, so their place is part of the identity of everything in them, and sorting made every
 * id in the list stale.
 */
export interface RowIdentity {
  /** The list: where it is, and the names of its rows in any order. */
  list: string;
  /** The same in two parts, for a list that only gained rows since. */
  place: string;
  rows: readonly string[];
  /** Everything the row shows. */
  shows: string;
  /** The element within the row. */
  self: string;
}

/** What a row may show to be compared; a longer one is a document rather than an entry. */
const ROW_TEXT = 4096;

/**
 * The elements that only one row of their list has, by role and name. Only for a read that is whole
 * and holds the values: what was cut off or held back could be the difference.
 */
function rowsOf(
  raw: readonly RawElement[],
  byIndex: Map<number, RawElement>,
  identities: Map<number, ElementIdentity>,
): Map<number, RowIdentity> {
  interface Row {
    parent: number;
    texts: string[];
    secure: boolean;
  }
  const rows = new Map<number, Row>();
  for (const { index, parentIndex, role } of raw)
    if (ROW_ROLE.test(role) && parentIndex !== undefined)
      rows.set(index, { parent: parentIndex, texts: [], secure: false });
  const held: { e: RawElement; row: Row; steps: number; label: string }[] = [];
  const times = new Map<string, number>();
  const entry = (row: Row, e: RawElement, label: string) =>
    [row.parent, e.role, label].join(KEY_SEP);
  for (const e of raw) {
    let at = e.parentIndex;
    let steps = 0;
    for (; at !== undefined && steps < ROW_DEPTH && !rows.has(at); steps++)
      at = byIndex.get(at)?.parentIndex;
    const row = at === undefined ? undefined : rows.get(at);
    if (!row) continue;
    if (isSecureElement(e)) row.secure = true;
    const label = identities.get(e.index)?.label?.trim() ?? "";
    const value = (e.value ?? e.valueDescription)?.trim();
    if (label) {
      row.texts.push(label);
      held.push({ e, row, steps, label });
      times.set(entry(row, e, label), (times.get(entry(row, e, label)) ?? 0) + 1);
    }
    if (value) row.texts.push(value);
  }
  const names = new Map<number, string[]>();
  for (const { parent, texts } of rows.values()) {
    const list = names.get(parent) ?? [];
    list.push(texts[0] ?? "");
    names.set(parent, list);
  }
  for (const all of names.values()) all.sort();
  const out = new Map<number, RowIdentity>();
  for (const { e, row, steps, label } of held) {
    const chain = identities.get(e.index)?.chain;
    if (!chain || row.secure || times.get(entry(row, e, label)) !== 1) continue;
    const shows = row.texts.join(KEY_SEP);
    if (shows.length > ROW_TEXT) continue;
    const place = chain.slice(steps + 1).join(KEY_SEP);
    const others = names.get(row.parent) ?? [];
    out.set(e.index, {
      list: [place, ...others].join(KEY_SEP),
      place,
      rows: others,
      shows,
      self: [e.role, label, ...chain.slice(0, steps)].join(KEY_SEP),
    });
  }
  return out;
}

/**
 * Driver elements → protocol elements. Secure fields keep their type and lose their value;
 * a filter keeps matching elements plus their ancestors so the hierarchy still reads, and the
 * rest of a matched element's table row.
 * Elements without a token are shown (context) but cannot be acted on.
 */
export function toElements(
  raw: RawElement[],
  options: {
    filter?: string;
    maxNodes: number;
    maxDepth: number;
    /** The read's identities when the caller already computed them; otherwise computed here. */
    identities?: Map<number, ElementIdentity>;
    /** The read is whole and its values were not held back. */
    whole?: boolean;
  },
): {
  elements: ComputerElement[];
  facts: Map<string, ElementFacts>;
  truncated: boolean;
  omitted: number;
} {
  const byIndex = new Map<number, RawElement>();
  for (const e of raw) byIndex.set(e.index, e);
  const idOf = (e: RawElement) => e.token ?? `#${e.index}`;
  const identities = options.identities ?? identitiesOf(raw);
  const listed = options.whole ? rowsOf(raw, byIndex, identities) : undefined;
  let keep: Set<number> | undefined;
  if (options.filter) {
    const needle = options.filter.toLowerCase();
    keep = new Set();
    const matched: RawElement[] = [];
    for (const e of raw) {
      const secure = isSecureElement(e);
      // Match on the label the element is *shown* with: a filter must not hit on content Cua
      // copied into the label, or a hidden value would still be guessable by search.
      const text = [e.role, identities.get(e.index)?.label, secure ? undefined : e.value]
        .join(" ")
        .toLowerCase();
      if (!text.includes(needle)) continue;
      matched.push(e);
      for (let at: RawElement | undefined = e; at && !keep.has(at.index); ) {
        keep.add(at.index);
        at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
      }
    }
    // A match inside a table row brings the rest of that row: filtering for "R-0317" found the
    // ID cell, but its row's "Approve" button is a sibling, not an ancestor, and every row's
    // button reads the same, so the model could not tell which one to press (B3).
    const children = new Map<number, RawElement[]>();
    for (const e of raw)
      if (e.parentIndex !== undefined) {
        const list = children.get(e.parentIndex);
        if (list) list.push(e);
        else children.set(e.parentIndex, [e]);
      }
    const rows = new Set<number>();
    for (const e of matched) {
      let at: RawElement | undefined = e;
      for (let i = 0; at && i <= ROW_DEPTH && !ROW_ROLE.test(at.role); i++)
        at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
      if (at && ROW_ROLE.test(at.role)) rows.add(at.index);
    }
    for (const row of rows) {
      const stack = [...(children.get(row) ?? [])];
      for (let added = 0; stack.length && added < ROW_CONTEXT_NODES; added++) {
        const next = stack.shift() as RawElement;
        keep.add(next.index);
        stack.push(...(children.get(next.index) ?? []));
      }
    }
  }
  const elements: ComputerElement[] = [];
  const facts = new Map<string, ElementFacts>();
  const parents = new Set(raw.map((e) => e.parentIndex));
  let truncated = false;
  let omitted = 0;
  for (const e of raw) {
    if (keep && !keep.has(e.index)) continue;
    if (e.depth > options.maxDepth || elements.length >= options.maxNodes) {
      truncated = true;
      omitted++;
      continue;
    }
    const secure = isSecureElement(e);
    const parent = e.parentIndex === undefined ? undefined : byIndex.get(e.parentIndex);
    const identity = identities.get(e.index);
    const element: ComputerElement = {
      id: idOf(e),
      role: e.role.slice(0, 100),
      actions: e.actions.slice(0, 30).map((a) => a.slice(0, 100)),
      depth: e.depth,
    };
    // Read through the identity, not off the element: values are cleared after the identity pass
    // for a reused or partial scan, and a label that was the value must disappear with it.
    // `identities` always covers every element of this read.
    const autofill = isAutofillButton(e, identity?.label, raw, byIndex);
    if (autofill) element.actions = [];
    const name = autofill ? AUTOFILL_SHOWN : clip(identity?.label, 500);
    if (name) element.name = name;
    if (secure) element.secure = true;
    else {
      const value = clip(e.value ?? e.valueDescription, 500);
      if (value) element.value = value;
      else if (e.valueUnread) element.valueUnread = true;
    }
    if (e.enabled === false) element.enabled = false;
    if (e.selected) element.selected = true;
    // That a box is off has to be said; for rows and tabs the chosen one is enough.
    else if (e.selected === false && HAS_STATE.test(e.role)) element.selected = false;
    if (e.frame) element.bounds = e.frame;
    if (parent) element.parent = idOf(parent);
    elements.push(element);
    const row = listed?.get(e.index);
    if (e.token)
      facts.set(e.token, {
        secure,
        ...(e.enabled === false ? { enabled: false } : {}),
        frame: e.frame,
        // Bounded (up to 200 elements per window are kept); 4096 characters still tells labels apart.
        ...(identity?.label ? { label: identity.label.slice(0, 4096) } : {}),
        role: e.role,
        actions: e.actions,
        ...(e.valueUnread ? { unread: true } : {}),
        ...(e.selected === undefined ? {} : { selected: e.selected }),
        ...(row ? { row } : {}),
        ...(autofill ? { autofill } : {}),
        ...(isEditor(e, parent, !parents.has(e.index)) ? { editor: true } : {}),
        ...(parent?.token ? { parent: parent.token } : {}),
        ...(identity?.chain ? { chain: identity.chain } : {}),
        ...(identity ? { ordinal: identity.ordinal, siblings: identity.siblings } : {}),
      });
  }
  return { elements, facts, truncated, omitted };
}
