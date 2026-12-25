import { createHash, randomBytes } from "node:crypto";
import type { Rect } from "../core/types.ts";

/**
 * Who a text field's value belongs to, for one conversation. Pure logic, no driver.
 *
 * Reads and the bot's own writes are the only evidence there is: no platform says which program
 * or person changed a value. So a change counts as the person's unless something explains it:
 * the bot wrote it (or it holds the text the bot just typed), the page reformatted the bot's
 * text, the bot's write never took, or the field is empty now, where there is nothing to lose.
 * Autofill and values a page computes are not explained by any of these and are kept like the
 * person's: asking once too often costs a turn, writing over their words costs their words.
 *
 * Seeing the value does not make it the bot's. The guard used to compare with what the model
 * was last shown; the view after the next step showed the person's referrer, and the model
 * then "corrected" it with select-all and typing (I1 of a bench batch).
 *
 * Values are kept as salted hashes, in memory only: comparing is all this needs, and the marks
 * outlive the run that read them.
 */
export interface FieldRecord {
  /** The newest value read, or what the bot last wrote. */
  value: Print;
  /** Values the bot wrote or that held its typing, newest last. */
  mine: Print[];
  /** The value before a write of the bot that no read has confirmed yet. */
  before?: Print;
  /** Keys went in and their effect has not been read: the text typed, or true for a key edit. */
  pending?: string | true;
  /** Beginnings of the value before that text (hashes): kept when a read may not show all of it. */
  starts?: Set<string>;
  /** Changed by the person: stays so until the field is empty or they allow one change. */
  held?: boolean;
  /** The option the bot asked for, while nothing has shown it yet: a page can take a moment. */
  asked?: { value: Print; at: number };
  /** Held, but the bot had just asked for another option there: nobody knows whose this one is. */
  unsure?: boolean;
  /** When a read first showed that change of the person's, and the value it showed. */
  heldAt?: { at: number; value: Print };
  /** An address bar or toolbar field changed and the model has not seen it. */
  unseen?: boolean;
  /** Where the last read that listed it found it, to know it again under another identity. */
  where?: FieldPlace;
  /**
   * The last read did not list it. That is no reason to forget it: a page can be read while it
   * redraws, and a record dropped then made the person's value, seen next, look like the first
   * one the field ever had, so the bot wrote its own over it.
   */
  dormant?: boolean;
  /** Missing from a read that nothing cut short. */
  away?: boolean;
  /** The bot opened something while it was missing. */
  left?: boolean;
  /** Gone together with its label, or a rename box the bot confirmed: its form may have closed. */
  closing?: boolean;
  /** The bot opened something after that: a field of this name is a new one. */
  closed?: boolean;
}

export interface FieldPlace {
  role: string;
  label: string;
  /** Its number among the window's fields of this role and label. */
  nth: number;
  /** How many of those the window had, at the fewest. */
  of: number;
  chain: string;
  frame?: Rect;
  /** A box opened inside a list to rename one entry. */
  inline: boolean;
  toolbar: boolean;
  /** Hashes of the page's name and address. */
  title?: string;
  url?: string;
  /** The address without its query. */
  path?: string;
}

/** A value's hashes: as it is, with an app's typography undone, and a number without grouping. */
export interface Print {
  plain: string;
  typographic: string;
  ungrouped?: string;
}

const SALT = randomBytes(16);
export const saltedHash = (text: string) =>
  createHash("sha256").update(SALT).update(text).digest("base64url").slice(0, 24);

/** The OS focus read returns at most this much of a value. */
const VALUE_CHARS = 2000;
const MINE = 4;

const plain = (value: string) => value.slice(0, VALUE_CHARS).replace(/\r\n?/g, "\n").trim();
/** Typography an app substitutes while text is typed (smart quotes, dashes, full-width forms). */
const typographic = (value: string) =>
  plain(value)
    .normalize("NFKC")
    .replace(/[“”„«»]/g, '"')
    .replace(/[‘’‚]/g, "'")
    .replace(/[–—]|--/g, "-")
    .replace(/\u00a0/g, " ");
const THOUSANDS = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
/** Grouping a page adds to a number, phone or card; a decimal point or a letter's case is content. */
const ungrouped = (value: string) => {
  const text = typographic(value);
  return (THOUSANDS.test(text) ? text.replaceAll(",", "") : text).replace(/[\s()/-]/g, "");
};

export function printOf(value: string): Print {
  return {
    plain: saltedHash(plain(value)),
    typographic: saltedHash(typographic(value)),
    ...(/\d/.test(value) ? { ungrouped: saltedHash(ungrouped(value)) } : {}),
  };
}
const EMPTY = printOf("");

/** How long what the bot sent may take to show. Later than that it is somebody's doing. */
export const ASKED_MS = 5_000;

export const same = (a: Print, b: Print) => a.plain === b.plain;
const reformatted = (from: Print, to: Print) =>
  from.typographic === to.typographic ||
  (from.ungrouped !== undefined && from.ungrouped === to.ungrouped);

const own = (record: FieldRecord, value: Print): FieldRecord => ({
  value,
  mine: [...record.mine.filter((v) => !same(v, value)), value].slice(-MINE),
  ...(record.where ? { where: record.where } : {}),
});

/** Every beginning of a value: a text put in at any place leaves one of them standing before it. */
function beginnings(value: string): Set<string> {
  const read = value.slice(0, VALUE_CHARS);
  const found = new Set<string>();
  for (let at = 0; at <= read.length; at++) found.add(saltedHash(plain(read.slice(0, at))));
  return found;
}

/**
 * A read ends at `VALUE_CHARS`, so a text the bot put in can be cut off in it. It is still the bot's
 * when all that stands before it is an unchanged beginning of the old value, and all the rest of the
 * read is the beginning of that text.
 */
function cutInTyped(record: FieldRecord, text: string): boolean {
  if (typeof record.pending !== "string" || text.length < VALUE_CHARS) return false;
  const read = text.slice(0, VALUE_CHARS);
  const typed = typographic(record.pending);
  for (let at = Math.max(0, read.length - record.pending.length); at < read.length; at++) {
    const shown = typographic(read.slice(at));
    if (!shown || !typed.startsWith(shown)) continue;
    const before = saltedHash(plain(read.slice(0, at)));
    if (record.starts?.has(before) || before === record.value.plain) return true;
  }
  return false;
}

/**
 * What a read of the field says about whose value it now is. `undefined`: the read came without a
 * value (the driver could not get one, or leaves an empty one out). That is not an emptied field:
 * taken for one, it gave the person's field back to the bot while their text was still in it.
 */
export function observeField(
  record: FieldRecord | undefined,
  read: string | undefined,
  /** Toolbar fields follow the page (an address bar): a change there is never held. */
  toolbar = false,
): FieldRecord {
  if (read === undefined && (record?.held || record?.unseen)) return record;
  const text = read ?? "";
  const value = printOf(text);
  if (!record) return { value, mine: [] };
  if (same(record.value, value)) {
    // The bot's write is confirmed: from here on, the old value coming back is somebody's doing.
    if (record.before === undefined || same(record.before, value)) return record;
    const { before: _before, ...confirmed } = record;
    return confirmed;
  }
  if (same(value, EMPTY)) {
    // Emptied, or the write has not landed yet; what the bot wrote stays recognisable.
    const { held: _held, unseen: _unseen, ...rest } = record;
    return { ...rest, value };
  }
  if (!record.held) {
    if (
      record.pending === true ||
      (record.pending !== undefined && typographic(text).includes(typographic(record.pending))) ||
      cutInTyped(record, text)
    )
      return own(record, value);
    if (record.mine.some((wrote) => same(wrote, value) || reformatted(wrote, value)))
      return own(record, value);
    // Never confirmed and back at the old value: the write did not take.
    if (record.before !== undefined && same(record.before, value)) return { ...record, value };
  }
  if (toolbar) return { ...record, value, unseen: true };
  return { ...record, value, held: true };
}

/**
 * The same question for a control with a choice (popup, checkbox, slider, date part). Pages
 * change these in answer to one another (select all, a province's cities), so a change first
 * seen after an action of the bot's in the window (`acted`) is that action's effect. The reads
 * before each action see what happened while the model was thinking, and that is the person's.
 */
export function observeControl(
  record: FieldRecord | undefined,
  read: string | undefined,
  acted: boolean,
  now = Date.now(),
  /** When the person last used mouse or keyboard: from then on a change can be theirs. */
  person?: number,
): FieldRecord {
  if (read === undefined && record?.held) return record;
  const value = printOf(read ?? "");
  if (!record) return { value, mine: [] };
  const asked =
    record.asked && now - record.asked.at < ASKED_MS && !(person && person > record.asked.at)
      ? record.asked
      : undefined;
  // Exactly the option the bot asked for, and before any other explanation was needed.
  if (asked && same(asked.value, value) && (!record.held || record.unsure))
    return own(record, value);
  if (same(record.value, value)) return record;
  if (record.held) return { ...record, value };
  if (acted) return { ...own(record, value), ...(asked ? { asked } : {}) };
  return { ...record, value, held: true, ...(asked ? { unsure: true } : {}) };
}

/** The bot asked this control for an option; what it shows in the end is read later. */
export const askedField = (record: FieldRecord, wanted: string, at: number): FieldRecord => ({
  ...record,
  asked: { value: printOf(wanted), at },
});

/**
 * Whether `now` is what a field holds while the bot's text has only partly gone in: the value from
 * before with the first characters of that text at one place, at least the `count` the driver saw
 * go in. Anything else, a single other character too, is not explained by it.
 */
export function partlyTyped(was: string, now: string, text: string, count: number): boolean {
  const [before, after, typed] = [plain(was), plain(now), text.replace(/\r\n?/g, "\n")];
  // Cut at that length, the end of the value is not known.
  if (before.length >= VALUE_CHARS || after.length >= VALUE_CHARS) return false;
  // A space at the end of the part is trimmed off like any other.
  const least = typed.slice(0, count).trimEnd().length;
  const fits = (part: string) =>
    part.length >= least && part.length < typed.length && typed.startsWith(part);
  const added = after.length - before.length;
  if (added <= 0) return false;
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length && before.at(-1 - end) === after.at(-1 - end)) end++;
  for (let at = Math.max(0, before.length - end); at <= start; at++)
    if (fits(after.slice(at, at + added))) return true;
  return false;
}

/** A value of the bot's own that is not finished: the rest of its text may still arrive. */
export const partOfOwn = (record: FieldRecord, value: string): FieldRecord => ({
  ...own(record, printOf(value)),
  ...(record.pending !== undefined ? { pending: record.pending } : {}),
  ...(record.starts ? { starts: record.starts } : {}),
});

/** The bot set the whole value. */
export function wroteField(record: FieldRecord | undefined, text: string): FieldRecord {
  return {
    ...own(record ?? { value: EMPTY, mine: [] }, printOf(text)),
    ...(record ? { before: record.value } : {}),
  };
}

/** The bot sent keys into the field; what they did is known only at the next read. */
export function typedField(
  record: FieldRecord | undefined,
  text: string | undefined,
  /** What the field held just before, where that was read. */
  was?: string,
): FieldRecord {
  const { starts: _starts, ...rest } = record ?? { value: EMPTY, mine: [] };
  const cut = text !== undefined && was !== undefined && was.length + text.length >= VALUE_CHARS;
  return { ...rest, pending: text ?? true, ...(cut ? { starts: beginnings(was) } : {}) };
}

/**
 * What a new run of the same conversation starts from: the person's values, and the fields the
 * bot wrote, so that a change made between two messages is still recognised as theirs. Anything
 * else is read afresh: a document the person kept working in is not a field they took back.
 */
export function carriesOver(record: FieldRecord): boolean {
  return record.held === true || record.mine.length > 0;
}
