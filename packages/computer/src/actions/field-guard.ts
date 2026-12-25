import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { ComputerError, notDelivered } from "../core/errors.ts";
import type { Point, RawElement, Rect, WindowInfo } from "../core/types.ts";
import { noteActedIn } from "./command-window.ts";
import {
  ASKED_MS,
  askedField,
  carriesOver,
  type FieldPlace,
  type FieldRecord,
  observeControl,
  observeField,
  partlyTyped,
  partOfOwn,
  printOf,
  saltedHash,
  same,
  typedField,
  wroteField,
} from "./field-ledger.ts";
import { assertFormFilled, type Filled, noteFormRead, unreadDates } from "./form-check.ts";
import { type ListNames, macLists, nameBoxIn, typedInMacBox } from "./name-box.ts";
import { near, TEXT_ROLE } from "./secure-input.ts";
import { type ElementFacts, identityKey, ownLabel } from "./tree.ts";

/**
 * A text field the person changed is theirs for the rest of the conversation: every write into it
 * (a value, typed text, a paste, a delete, select-all before typing) is refused before anything
 * is sent. Whose value a field holds is decided in `field-ledger.ts` from every read of the window
 * and from the bot's own writes. Only the person's answer to a card for that very field and value
 * lets one write through (`replace`); their next message ("continue") does not.
 */

/** Conversations whose fields are remembered at once. */
export const CONVERSATIONS = 64;
/** Fields only ever read, never written or changed, that are kept while out of sight. */
const UNWRITTEN = 1000;
/** Lists whose names are remembered at once, per conversation. */
const LISTS = 100;
const SEP = "\u0000";

export const ownerOf = ({ scope }: Call) =>
  `${scope.botId}${SEP}${scope.conversationId ?? scope.runId}`;

function ledger(ctx: ServiceContext, call: Call) {
  ctx.fields ??= new Map();
  const { runId } = call.scope;
  const owner = ownerOf(call);
  let book = ctx.fields.get(owner);
  // Last in the map again: the conversation in use is never the one dropped.
  if (book) {
    ctx.fields.delete(owner);
    ctx.fields.set(owner, book);
  }
  if (!book) {
    book = { runId, fields: new Map(), acted: new Set(), filled: [] };
    ctx.fields.set(owner, book);
    while (ctx.fields.size > CONVERSATIONS)
      ctx.fields.delete(ctx.fields.keys().next().value as string);
  } else if (book.runId !== runId) {
    book.runId = runId;
    delete book.typing;
    delete book.lists;
    for (const [key, record] of book.fields) if (!carriesOver(record)) book.fields.delete(key);
  }
  return book.fields;
}

const actedIn = (ctx: ServiceContext, call: Call) => {
  ledger(ctx, call);
  return ctx.fields?.get(ownerOf(call))?.acted;
};

const filledIn = (ctx: ServiceContext, call: Call) => {
  ledger(ctx, call);
  return ctx.fields?.get(ownerOf(call))?.filled ?? [];
};

const inWindow = (fields: Map<string, FieldRecord>, window: WindowInfo) => {
  const prefix = `${windowKey(window)}${SEP}`;
  return [...fields].filter(([key]) => key.startsWith(prefix));
};

/**
 * The bot is about to act in the window: what changes next is its doing (`observeControl`).
 * `opens`: a press or a key, which can open another form; writing a value cannot.
 */
export function noteActing(ctx: ServiceContext, call: Call, window: WindowInfo, opens = true) {
  call.calendar = undefined;
  call.acting = true;
  call.actedIn = windowKey(window);
  actedIn(ctx, call)?.add(windowKey(window));
  noteActedIn(ctx, call, window);
  if (!opens) return;
  const fields = ledger(ctx, call);
  for (const [key, record] of inWindow(fields, window))
    if (record.closing || record.away)
      fields.set(key, {
        ...record,
        ...(record.away ? { left: true } : {}),
        ...(record.closing ? { closed: true } : {}),
      });
}

/** Return or escape went out: a box for renaming one entry of a list ends with it. */
export function noteConfirmed(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const fields = ledger(ctx, call);
  for (const [key, record] of inWindow(fields, window))
    if (record.where?.inline && !record.held && !record.dormant)
      fields.set(key, { ...record, closing: true });
}

/** Names one held value of one field: an answer about it is worth nothing for any other. */
const heldId = (key: string, record: FieldRecord) =>
  saltedHash(`${key}${SEP}${record.value.plain}`);

function heldByPerson(key: string, record: FieldRecord, facts: ElementFacts) {
  return new ComputerError(
    "unsupported",
    // Just as protected, but nobody saw the person do it.
    record.unsure ? "choice_changed_unexplained" : "field_changed_by_person",
    undefined,
    undefined,
    { heldField: { id: heldId(key, record), name: (facts.label ?? "").slice(0, 100) } },
    { delivered: "no", retry: "unsafe" },
  );
}

/**
 * A value that came up while a step of the bot's was under way and is none it can have caused. A
 * read takes any change of a choice during such a step for the bot's own, so it is booked here as
 * the person's. Returns the refusal; only a yes for this very value lets it be changed.
 */
export function heldNow(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
  shown: string,
): ComputerError {
  const key = fieldKey(window, facts) ?? "";
  const fields = ledger(ctx, call);
  const value = printOf(shown);
  const { where, mine = [] } = fields.get(key) ?? {};
  const record: FieldRecord = {
    value,
    mine: mine.filter((wrote) => !same(wrote, value)),
    held: true,
    heldAt: { at: ctx.now?.() ?? Date.now(), value },
    ...(where ? { where } : {}),
  };
  if (key) fields.set(key, record);
  return heldByPerson(key, record, facts);
}

/** Static text (AX, and UIA's "Text") matches the text roles too, but nobody types into it. */
const takesText = ({ role, editor }: { role: string; editor?: boolean }) =>
  editor || (TEXT_ROLE.test(role) && role !== "AXStaticText" && role !== "Text");

/** Controls holding a choice (AX, UIA and AT-SPI role names). Radio buttons change as a group. */
const CHOICE =
  /^(?:AX(?:PopUpButton|CheckBox|Switch|Slider|Incrementor)|CheckBox|Slider|Spinner|check box|slider|spin button)$/;
/**
 * UIA and AT-SPI give a list to pick from and a box to type in the same role; what each can do
 * tells them apart (UIA: only the typed one has text, AT-SPI: only the list opens).
 */
const picksOnly = ({ role, actions }: Pick<ElementFacts, "role" | "actions">) =>
  (role === "ComboBox" && !actions.includes("text")) ||
  (role === "combo box" && actions.includes("open"));
export const holdsChoice = (facts: ElementFacts) => CHOICE.test(facts.role) || picksOnly(facts);

/** A checkbox of UIA and AT-SPI has no value: only its being on is reported. */
const valueIn = (e: RawElement) =>
  e.value ??
  e.valueDescription ??
  (/^(?:CheckBox|check box)$/.test(e.role) ? (e.selected ? "1" : "0") : undefined);

function fieldKey(window: WindowInfo, facts: ElementFacts) {
  const key =
    facts.secure || !(takesText(facts) || holdsChoice(facts)) ? undefined : identityKey(facts);
  return key && `${windowKey(window)}${SEP}${key}`;
}

/** Address bars and toolbar search fields follow the page; a change there is nobody's text. */
export const inToolbar = (facts: ElementFacts) =>
  !!facts.chain?.some((ancestor) =>
    /^(?:AXToolbar|ToolBar|tool bar)$/i.test(ancestor.slice(0, ancestor.indexOf(SEP))),
  );

const LIST = /^AX(?:Outline|Table|List|Browser)$/;
const WEB = /^(?:AXWebArea|Document|document web)$/;
const roleAt = (ancestor: string) => ancestor.slice(0, ancestor.indexOf(SEP));

interface SeenField {
  key: string;
  facts: ElementFacts;
  value: string | undefined;
  where: FieldPlace;
  /** A box for a name that holds something else than the name of an entry beside it. */
  edited?: boolean;
}

/**
 * The boxes for a name on macOS that hold something typed in them, by token. A list whose rows
 * always have text fields, as Finder's, is never seen without one and so has no such box.
 */
function typedInLists(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  read: {
    elements: RawElement[];
    facts: Map<string, ElementFacts>;
    unbroken: boolean;
    texts?: readonly { text: string; parentIndex?: number }[] | undefined;
  },
): Set<string> {
  const typed = new Set<string>();
  const book = ctx.fields?.get(ownerOf(call));
  if (!book) return typed;
  for (const now of macLists(read.elements, read.texts ?? [], saltedHash)) {
    const facts = now.list.token ? read.facts.get(now.list.token) : undefined;
    const name = facts && identityKey(facts);
    if (!name) continue;
    const key = `${windowKey(window)}${SEP}${name}`;
    book.lists ??= new Map<string, ListNames>();
    if (!now.fields.length) {
      if (!now.entries || !read.unbroken) continue;
      book.lists.delete(key);
      const { names, stems, entries } = now;
      book.lists.set(key, { names, stems, entries });
      while (book.lists.size > LISTS) book.lists.delete(book.lists.keys().next().value as string);
      continue;
    }
    const was = book.lists.get(key);
    const token = now.fields[0]?.token;
    if (was && token && typedInMacBox(now, was, saltedHash)) typed.add(token);
  }
  return typed;
}

/** The fields of one read, each with what it takes to know it again in another. */
function fieldsOf(
  window: WindowInfo,
  read: { elements: RawElement[]; facts: Map<string, ElementFacts> },
  typed: ReadonlySet<string>,
): SeenField[] {
  const counts = new Map<string, number>();
  const named = new Map<FieldPlace, string>();
  const found: SeenField[] = [];
  let url: string | undefined;
  const page = read.elements.find(
    (e) => WEB.test(e.role) && !(e.token && read.facts.get(e.token)?.editor),
  );
  for (const e of read.elements) {
    const facts = e.token ? read.facts.get(e.token) : undefined;
    const key = facts && fieldKey(window, facts);
    if (!key) continue;
    const value = valueIn(e);
    const chain = facts.chain ?? [];
    const label = facts.label?.trim() ?? "";
    const toolbar = inToolbar(facts);
    if (toolbar) url ??= value?.trim() || undefined;
    // Counted per window, should a read hold more than one.
    const name = `${facts.role}${SEP}${label}${SEP}${/#\d+$/.exec(chain.at(-1) ?? "")?.[0] ?? ""}`;
    const nth = counts.get(name) ?? 0;
    counts.set(name, nth + 1);
    const box = nameBoxIn(read.elements, e, facts);
    const inline =
      !!box ||
      (facts.role === "AXTextField" &&
        chain.some((up) => LIST.test(roleAt(up))) &&
        !chain.some((up) => WEB.test(roleAt(up))));
    const where: FieldPlace = {
      role: facts.role,
      label,
      nth,
      of: 0,
      chain: saltedHash(chain.join(SEP)),
      ...(facts.frame ? { frame: facts.frame } : {}),
      inline,
      toolbar,
    };
    named.set(where, name);
    found.push({
      key,
      facts,
      value,
      where,
      ...(box?.edited || (e.token && typed.has(e.token)) ? { edited: true } : {}),
    });
  }
  for (const { where } of found) {
    where.of = counts.get(named.get(where) ?? "") ?? 1;
    if (page) where.title = saltedHash(ownLabel(page) ?? "");
    if (page && url) {
      where.url = saltedHash(url);
      where.path = saltedHash(url.replace(/[?#].*$/, ""));
    }
  }
  return found;
}

/**
 * Whether the field stands on another page than the one remembered. A form may rewrite its own
 * address while it is filled in, so the address alone proves nothing: the page has another name
 * too, or the bot opened something while the field was gone.
 */
const otherPage = (record: FieldRecord, now: FieldPlace) => {
  const was = record.where;
  if (!was?.url || !now.url || was.url === now.url) return false;
  return (
    was.title !== now.title || !!record.closed || (record.left === true && was.path !== now.path)
  );
};

const inPlace = ({ where }: FieldRecord, now: FieldPlace) =>
  !!where?.frame && !!now.frame && near(where.frame, now.frame);

/** Whether a field under a new identity can be the remembered one. */
function mayBe(record: FieldRecord, now: FieldPlace) {
  const was = record.where;
  if (!was || was.role !== now.role || was.toolbar || now.toolbar) return false;
  if (was.label && now.label) return was.label === now.label;
  return inPlace(record, now) || (!was.label && !now.label && was.chain === now.chain);
}

/** A field that was the only one of its name stays that when a read lists a namesake. */
const placed = ({ where: was }: FieldRecord, now: FieldPlace): FieldPlace => ({
  ...now,
  of: Math.min(was?.of ?? now.of, now.of),
});
/** The record of a field that a read lists: the marks of its absence are gone. */
const present = (record: FieldRecord, where: FieldPlace): FieldRecord => {
  const { dormant: _d, away: _a, left: _l, closing: _g, closed: _c, ...rest } = record;
  return { ...rest, where: placed(record, where) };
};
/**
 * Pairs fields with remembered ones, the likeliest pair first: what somebody put a value into,
 * then what stood in this very place. Each is used once.
 */
function pairUp(
  seen: SeenField[],
  records: Map<string, FieldRecord>,
  fits: (record: FieldRecord, field: SeenField) => boolean,
): Map<SeenField, [string, FieldRecord]> {
  const score = (record: FieldRecord, now: FieldPlace) =>
    (record.held ? 8 : 0) +
    (record.mine.length ? 4 : 0) +
    (inPlace(record, now) ? 2 : 0) +
    (record.where?.nth === now.nth ? 1 : 0);
  const pairs = seen
    .flatMap((field) =>
      [...records]
        .filter(
          ([, record]) =>
            (record.held || !record.closed) && mayBe(record, field.where) && fits(record, field),
        )
        .map(([key, record]) => ({ field, key, record, score: score(record, field.where) })),
    )
    .sort((x, y) => y.score - x.score);
  const chosen = new Map<SeenField, [string, FieldRecord]>();
  const used = new Set<string>();
  for (const { field, key, record } of pairs)
    if (!chosen.has(field) && !used.has(key)) {
      chosen.set(field, [key, record]);
      used.add(key);
    }
  return chosen;
}

/** What a key edit did is read at once or not at all: later it could be anyone's. */
const settled = (record: FieldRecord): FieldRecord => {
  if (record.pending !== true) return record;
  const { pending: _pending, ...rest } = record;
  return rest;
};
/** Another field under a remembered name. What the bot wrote stays recognisable. */
const reopened = (record: FieldRecord | undefined, value: string | undefined): FieldRecord => ({
  ...observeField(undefined, value),
  mine: record?.mine ?? [],
});

/**
 * Takes in one read of the window. Every read counts, also the ones an action makes for itself:
 * the sooner a change is seen, the less of the bot's own work can be mistaken for its cause.
 *
 * Nothing the bot wrote and nothing the person changed is forgotten because a read does not list
 * it, was cut short, or lists it under another identity. The record sleeps until a field with its
 * name, or in its place, is listed again. If that field then holds a value the records do not
 * explain, it is the person's: a wrong guess that way costs a question, the other way their words.
 */
export function noteRead(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  read: {
    elements: RawElement[];
    facts: Map<string, ElementFacts>;
    /**
     * Nothing cut the read short: no limit, and no element that did not answer in time. Such an
     * element looks like one without children, so a whole form can be missing with its labels.
     */
    unbroken: boolean;
    /** The password rule kept the values back: only which field is which can be learnt. */
    withheld: boolean;
    /** What the window only displays, where the read says so. */
    texts?: readonly { text: string; parentIndex?: number }[] | undefined;
  },
) {
  const fields = ledger(ctx, call);
  const typed = read.withheld ? new Set<string>() : typedInLists(ctx, call, window, read);
  const seen = fieldsOf(window, read, typed);
  noteFormRead(filledIn(ctx, call), windowKey(window), read, seen);
  if (read.withheld) return followRenamed(fields, window, seen);
  const acted = actedIn(ctx, call);
  const byBot = acted?.has(windowKey(window)) === true;
  // The first read of a later call has seen the action's effect.
  if (!call.acting) acted?.delete(windowKey(window));
  const observe = (record: FieldRecord, { key, facts, value, where }: SeenField) =>
    holdsChoice(facts)
      ? observeControl(record, value, byBot, ctx.now?.(), ctx.activity.lastUser(call.scope.runId))
      : observeText(ctx, call, key, record, value, where.toolbar);

  // Boxes for a name that were closed since: the next one is a new box, often elsewhere.
  const closed = inWindow(fields, window).flatMap(([, record]) =>
    record.closed && record.where?.inline && !record.held ? [record] : [],
  );
  const fresh: SeenField[] = [];
  const doubtful = new Set<string>();
  for (const field of seen) {
    const { key, value, where } = field;
    const known = fields.get(key);
    const sameValue = !!known && value !== undefined && same(known.value, printOf(value));
    if (!known) fresh.push(field);
    else if (!sameValue && otherPage(known, where)) {
      // Kept under a name of its own, for when that page comes back.
      fields.set(`${key}${SEP}${known.where?.url}`, { ...known, dormant: true });
      fields.delete(key);
      fresh.push(field);
    } else if (!sameValue && known.closed && !known.held && !(field.edited && value?.trim()))
      fields.set(key, present(reopened(known, value), where));
    else {
      const now = observe(known.dormant ? settled(known) : known, field);
      // Back with a value of nobody's: perhaps another remembered field, listed in its place. A box
      // for a name that was closed since is a new one, and what was typed in it is theirs.
      if (known.dormant && !known.closed && !known.held && now.held) {
        doubtful.add(key);
        fresh.push(field);
      } else fields.set(key, present(now, where));
    }
  }

  const listed = new Set(seen.map(({ key }) => key));
  const open = new Map(
    inWindow(fields, window).filter(([key]) => !listed.has(key) || doubtful.has(key)),
  );
  const take = (from: string, field: SeenField, record: FieldRecord) => {
    const replaced = from === field.key ? undefined : fields.get(field.key);
    for (const key of [from, field.key]) open.delete(key);
    fields.delete(from);
    fields.set(
      field.key,
      present(
        replaced ? { ...record, mine: [...replaced.mine, ...record.mine] } : record,
        field.where,
      ),
    );
  };
  const holds = (record: FieldRecord, { value }: SeenField) =>
    value !== undefined && same(record.value, printOf(value));
  const valued = fresh.filter(({ value }) => !!value?.trim());
  const explained = pairUp(valued, open, (record, field) => {
    if (holds(record, field)) return true;
    if (record.held || holdsChoice(field.facts) || otherPage(record, field.where)) return false;
    return !observeField(settled(record), field.value).held;
  });
  for (const [field, [key, record]] of explained) take(key, field, observe(settled(record), field));
  const rest = valued.filter((field) => !explained.has(field));
  // Rows of a table share a name: the next page of it holds other rows, and their values are
  // nobody's change unless the bot or the person had put something into one of these.
  const changed = pairUp(
    rest,
    open,
    (record, { where }) =>
      !otherPage(record, where) &&
      (record.held ||
        record.mine.length > 0 ||
        (record.where?.of === 1 && (where.of === 1 || inPlace(record, where)))),
  );
  for (const field of rest) {
    const match = changed.get(field);
    const last = field.edited ? closed.at(-1) : undefined;
    if (match) take(match[0], field, observe(settled(match[1]), field));
    else if (last) {
      // What the bot typed in one of them stays its own, also in this one.
      const known = { value: last.value, mine: closed.flatMap(({ mine }) => mine) };
      fields.set(field.key, present(observe(known, field), field.where));
    } else fields.set(field.key, present(observeField(undefined, field.value), field.where));
  }
  // Last, or an empty field of the same name takes the record of theirs.
  const empty = fresh.filter(({ value }) => !value?.trim());
  const emptied = pairUp(empty, open, (record, { where }) => !otherPage(record, where));
  for (const field of empty) {
    const match = emptied.get(field);
    // Without a value nothing says it is another field: theirs until its value is read. An empty
    // one may be another, while the remembered one is only out of sight.
    if (match?.[1].held && field.value === undefined && !holdsChoice(field.facts))
      take(match[0], field, match[1]);
    else fields.set(field.key, present(reopened(match?.[1], field.value), field.where));
  }

  let said: string[] | undefined;
  for (const [key, record] of open) {
    const { where } = record;
    said ??= read.elements.flatMap((e) => [e.label ?? "", e.value ?? ""]);
    const formGone = where?.label
      ? !said.some((text) => text.includes(where.label))
      : where?.inline === true;
    fields.set(key, {
      ...record,
      dormant: true,
      ...(read.unbroken ? { away: true } : {}),
      ...(read.unbroken && formGone && !record.held ? { closing: true } : {}),
    });
  }
  // Another change of theirs to the same field counts from then on: they are still at it.
  const now = ctx.now?.() ?? Date.now();
  for (const [key, record] of inWindow(fields, window)) {
    const { heldAt, ...rest } = record;
    if (!record.held) heldAt && fields.set(key, rest);
    else if (!record.dormant && !(heldAt && same(heldAt.value, record.value)))
      fields.set(key, { ...record, heldAt: { at: now, value: record.value } });
  }
  const unwritten = [...fields].filter(([, r]) => r.dormant && !r.held && !r.mine.length);
  for (const [key] of unwritten.slice(0, Math.max(0, unwritten.length - UNWRITTEN)))
    fields.delete(key);
}

/**
 * A form does not go out while the person is filling it in: refuses when the newest read showed
 * a change of theirs that is younger than `within` milliseconds. The model decides after a look.
 */
export function assertNotTheirsSince(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  within: number | undefined,
) {
  if (within === undefined) return;
  const since = (ctx.now?.() ?? Date.now()) - within;
  for (const [key, record] of inWindow(ledger(ctx, call), window))
    if (
      record.held &&
      !record.dormant &&
      !record.where?.toolbar &&
      (record.heldAt?.at ?? 0) >= since
    )
      throw new ComputerError(
        "unsupported",
        record.unsure ? "choice_changed_unexplained" : "person_changed_form",
        undefined,
        undefined,
        { heldField: { id: heldId(key, record), name: (record.where?.label ?? "").slice(0, 100) } },
        { delivered: "no", retry: "after_check" },
      );
}

/** A read without values still tells that a field goes by another identity now. */
function followRenamed(fields: Map<string, FieldRecord>, window: WindowInfo, seen: SeenField[]) {
  const listed = new Set(seen.map(({ key }) => key));
  const open = new Map(inWindow(fields, window).filter(([key]) => !listed.has(key)));
  const renamed = seen.filter(({ key }) => !fields.has(key));
  for (const [{ key, where }, [from, record]] of pairUp(renamed, open, () => true)) {
    fields.delete(from);
    // Without values the address is not known either: it stays the remembered field's page until a
    // read shows both, and only then is it seen whether this is another page's field.
    const { url, path, title } = record.where ?? {};
    fields.set(key, { ...record, where: { ...placed(record, where), url, path, title } });
  }
}

/** The model was shown these elements: a toolbar field's new value is no surprise any more. */
export function noteShown(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: Map<string, ElementFacts>,
  shown: Iterable<string>,
) {
  const fields = ledger(ctx, call);
  for (const id of shown) {
    const f = facts.get(id);
    const key = f && fieldKey(window, f);
    const record = key ? fields.get(key) : undefined;
    if (key && record?.unseen) {
      const { unseen: _unseen, ...rest } = record;
      fields.set(key, rest);
    }
  }
}

/**
 * What a press makes of a box or switch. A slow app shows it only after the read that follows the
 * press; taken for the person's change, the form with the bot's own tick was held back.
 */
const flipped = ({ role }: ElementFacts, record: FieldRecord | undefined) => {
  if (!record || !/^(?:AXCheckBox|AXSwitch|CheckBox|check box)$/.test(role)) return undefined;
  return ["0", "1"].find((_, at) => same(record.value, printOf(at ? "0" : "1")));
};

/**
 * The bot wrote the whole value (`value`), or sends keys (`typed`; undefined for a key edit).
 * Returns the undo, for a step that turns out not to have been sent: left in place, it would
 * explain away the person's next change.
 */
export function noteWrite(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
  write:
    | { value: string; pressed?: undefined }
    | { typed: string | undefined; asked?: string | undefined; pressed?: boolean },
) {
  const key = fieldKey(window, facts);
  if (!key) return () => {};
  const fields = ledger(ctx, call);
  const record = fields.get(key);
  if (holdsChoice(facts)) {
    // What it becomes is read next, as the effect of this action; the person let it change.
    const wanted =
      "asked" in write ? write.asked : write.pressed ? flipped(facts, record) : undefined;
    if (!record || (!record.held && wanted === undefined && !record.asked)) return () => {};
    // An earlier option asked for explains nothing any more.
    const { held: _held, unsure: _unsure, asked: _asked, ...rest } = record;
    fields.set(
      key,
      wanted === undefined ? rest : askedField(rest, wanted, ctx.now?.() ?? Date.now()),
    );
    return () => {
      // As below: a choice of the person's seen since then is not taken back.
      if (!fields.get(key)?.held) fields.set(key, record);
    };
  }
  fields.set(
    key,
    "value" in write
      ? wroteField(record, write.value)
      : typedField(record, write.typed, call.was?.field === key ? call.was.value : undefined),
  );
  return () => {
    // A change of the person's seen since then is not the bot's to take back.
    if (fields.get(key)?.held) return;
    if (record) fields.set(key, record);
    else fields.delete(key);
  };
}

/**
 * Text is about to be typed into this field, which holds `was`. Until it is all in, a read can show
 * the first part of it: the step failed half way, or the app is slower than the keys. Taken for the
 * person's, that kept the bot out of a field it had filled itself. Returns what to call
 * when the step failed: with how many characters went in, or with nothing when none were sent.
 */
export function noteTyping(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
  typing: { was: string; text: string },
): (count?: number) => void {
  const key = fieldKey(window, facts);
  ledger(ctx, call);
  const owner = ctx.fields?.get(ownerOf(call));
  if (!owner || !key || holdsChoice(facts)) return () => {};
  const note = { key, ...typing, at: ctx.now?.() ?? Date.now(), count: 0 };
  owner.typing = note;
  return (count) => {
    if (count !== undefined) note.count = count;
    else if (owner.typing === note) delete owner.typing;
  };
}

/** A read of a text field, with the text still on its way into it taken for what it is. */
function observeText(
  ctx: ServiceContext,
  call: Call,
  key: string,
  record: FieldRecord | undefined,
  value: string | undefined,
  toolbar: boolean,
): FieldRecord {
  const owner = ctx.fields?.get(ownerOf(call));
  const note = owner?.typing;
  if (owner && note) {
    const person = ctx.activity.lastUser(call.scope.runId);
    if ((ctx.now?.() ?? Date.now()) - note.at >= ASKED_MS || (person && person > note.at))
      delete owner.typing;
    else if (note.key === key && value !== undefined && record && !record.held)
      if (partlyTyped(note.was, value, note.text, note.count)) return partOfOwn(record, value);
  }
  return observeField(record, value, toolbar);
}

/** Forms are small; a long conversation in one window that never sends anything is not. */
const FILLED = 200;

/**
 * The bot put this text into the field, or changed it in a way that cannot be told (no `wrote`).
 * Returns what to call when the control itself was read back holding it.
 */
export function noteFilled(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
  /** `exact`: a control whose shown value has to be the written one, as a number of a date. */
  write: { wrote?: string; before?: string; echoed: boolean; exact?: boolean },
) {
  const key = fieldKey(window, facts);
  const filled = filledIn(ctx, call);
  const at = filled.findIndex((entry) => entry.key === key);
  if (at >= 0) filled.splice(at, 1);
  const { wrote, before, echoed, exact } = write;
  if (!key || inToolbar(facts) || !wrote?.trim()) return () => {};
  const entry: Filled = {
    window: windowKey(window),
    key,
    role: facts.role,
    label: facts.label?.trim() ?? "",
    wrote,
    ...(before !== undefined ? { before } : {}),
    choice: !exact && holdsChoice(facts),
    ...(exact ? { exact } : {}),
    echoed,
  };
  filled.push(entry);
  if (filled.length > FILLED) filled.shift();
  return () => {
    entry.confirmed = true;
  };
}

/** A number of a date was refused as the person's: what is known of its field stays, and is owed. */
export function noteRefusedPart(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
) {
  const key = fieldKey(window, facts);
  if (!key || inToolbar(facts)) return;
  const filled = filledIn(ctx, call);
  const known = filled.find((entry) => entry.key === key);
  if (known) {
    known.refused = true;
    return;
  }
  filled.push({
    window: windowKey(window),
    key,
    role: facts.role,
    label: facts.label?.trim() ?? "",
    wrote: "",
    choice: false,
    exact: true,
    refused: true,
    echoed: true,
  });
  if (filled.length > FILLED) filled.shift();
}

/** Nothing was typed into this part of a date, since what it shows cannot be read. */
export function noteUnreadable(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
  field: string,
) {
  // A field by its key and without a text of the bot's; `noteFilled` replaces it once it can be read.
  noteFilled(ctx, call, window, facts, { echoed: true });
  noteRefusedPart(ctx, call, window, facts);
  const key = fieldKey(window, facts);
  const entry = filledIn(ctx, call).find((at) => at.key === key);
  if (!entry) return;
  entry.unreadable = { at: ctx.now?.() ?? Date.now(), field };
  // The answer to this refusal asks the person, so their next message lets the form go.
  entry.toldIn = call.scope.runId;
}

export const datesUnread = (ctx: ServiceContext, call: Call, window: WindowInfo) =>
  unreadDates(filledIn(ctx, call), windowKey(window));

/** The form went out, or keys changed a field that is not known. */
export function forgetFilled(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const filled = filledIn(ctx, call);
  const others = filled.filter((entry) => entry.window !== windowKey(window));
  filled.splice(0, filled.length, ...others);
}

export const hasFilled = (ctx: ServiceContext, call: Call, window: WindowInfo) =>
  filledIn(ctx, call).some((entry) => entry.window === windowKey(window));

/** Judged by the newest read of the window, which every press makes for itself. */
export async function assertFilled(ctx: ServiceContext, call: Call, window: WindowInfo) {
  // Whether the person was at this date since they were asked to fill it in; unknown means no.
  if (datesUnread(ctx, call, window).length) {
    const session = await ctx.driver.session(call.signal).catch(() => undefined);
    call.signal.throwIfAborted();
    if (session) ctx.activity.observe(call.scope.runId, session.hidIdleSeconds);
  }
  const fields = ledger(ctx, call);
  assertFormFilled(
    filledIn(ctx, call),
    windowKey(window),
    call.scope.runId,
    (key) => fields.get(key),
    ctx.activity.lastUser(call.scope.runId),
  );
}

/** What the OS says the field holds right after the bot's write. */
export function noteValue(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
  value: string,
) {
  const key = fieldKey(window, facts);
  if (!key) return;
  const fields = ledger(ctx, call);
  fields.set(key, observeText(ctx, call, key, fields.get(key), value, inToolbar(facts)));
}

/**
 * Refuses a write into a field that holds the person's value. Nothing has been sent at this
 * point. `current` is the field's value now; without one the last known state decides. `replace` is
 * the id of the held value the person agreed on a card to have replaced.
 */
export function assertWritable(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
  current: string | undefined,
  replace?: string,
) {
  const key = fieldKey(window, facts);
  if (!key) return;
  call.was = undefined;
  if (current !== undefined && !holdsChoice(facts)) {
    noteValue(ctx, call, window, facts, current);
    call.was = { field: key, value: current };
  }
  const record = ledger(ctx, call).get(key);
  if (record?.held && replace !== heldId(key, record)) throw heldByPerson(key, record, facts);
  if (record?.unseen) throw notDelivered("stale_element", "field_changed_since_read");
}

/** The field holds the person's value. */
export function isHeld(ctx: ServiceContext, call: Call, window: WindowInfo, facts: ElementFacts) {
  const key = fieldKey(window, facts);
  return !!key && !!ledger(ctx, call).get(key)?.held;
}

/**
 * For keys that go on in another field of the window: which one is not known before they are out,
 * so none may hold a value of the person's.
 */
export function assertNoneHeld(ctx: ServiceContext, call: Call, window: WindowInfo) {
  if (inWindow(ledger(ctx, call), window).some(([, record]) => record.held))
    throw notDelivered("unsupported", "keys_past_changed_field");
}

/**
 * The same check for keys and menu commands that name no element: they go to whatever has the
 * focus. The focused field is found by its place in a read of the window. When the focus cannot
 * be read, a window holding a value of the person's takes no such write.
 */
export async function assertFocusWritable(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  readFacts: () => Promise<Map<string, ElementFacts>>,
): Promise<ElementFacts | undefined> {
  const prefix = `${windowKey(window)}${SEP}`;
  const known = [...ledger(ctx, call)].filter(([key]) => key.startsWith(prefix));
  if (!known.length) return undefined;
  const refuseIfHeld = () => {
    if (known.some(([, record]) => record.held))
      throw notDelivered("unsupported", "field_changed_by_person focus_unknown");
  };
  // An unreadable focus is an unknown one, decided below.
  const focus = await (ctx.driver.focusedValue
    ? ctx.driver.focusedValue(window, call.signal)
    : (ctx.driver.focusedInput?.(window.pid, call.signal) ?? Promise.resolve(null))
  ).catch(() => null);
  call.signal.throwIfAborted();
  if (!focus) {
    refuseIfHeld();
    return undefined;
  }
  if (focus.secure || !(takesText(focus) || focus.role === "Document" || CHOICE.test(focus.role)))
    return undefined;
  const at = [...(await readFacts()).values()].filter(
    (f) => (takesText(f) || holdsChoice(f)) && f.frame && near(f.frame, focus.frame),
  );
  const facts = at.length === 1 ? at[0] : undefined;
  if (!facts) {
    refuseIfHeld();
    return undefined;
  }
  assertWritable(ctx, call, window, facts, (focus as { value?: string }).value);
  return facts;
}

const FOCUS_POLLS = 6;
const FOCUS_POLL_MS = 60;
/** A person who has not changed the text for this long has paused. */
const TYPING_PAUSE_MS = 1_500;
const TYPING_WAIT_MS = 8_000;
const TYPING_POLL_MS = 200;

/** The text field about to be written, as it is placed and named once it has the focus. */
export interface FocusedField {
  token: string;
  facts: ElementFacts;
  /**
   * What the OS says it holds. Absent when it did not say: the platform only reports which field
   * has the focus, or the field is partly outside the window. Never to be taken for empty.
   */
  value?: string;
}

/**
 * Puts the keyboard focus on a text field before its value is written, and waits until the OS
 * reports it there. In Safari a batch of six value writes each landed in the field before its
 * target (the one still focused from the previous write), so every value went one field up,
 * over fields the bot was not writing. Focusing first and confirming it fixed the same batch.
 *
 * Focusing a field near the edge of a page scrolls the page, so the field is no longer where the
 * read before the step saw it: the last field of a form took the focus and was refused every time,
 * its old place compared with its new one. When the focus is somewhere new, `locate` finds the
 * same element again (by identity, never by place) and that is what must have the focus. A read
 * replaces every token, so the caller goes on with the one returned here.
 */
export async function focusTextField(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  target: { token: string; facts: ElementFacts },
  locate: () => Promise<{ token: string; facts: ElementFacts } | undefined>,
): Promise<FocusedField | undefined> {
  let { token, facts } = target;
  const byValue = ctx.driver.focusedValue?.bind(ctx.driver);
  const byInput = ctx.driver.focusedInput?.bind(ctx.driver);
  if ((!byValue && !byInput) || !facts.frame || !(facts.editor || TEXT_ROLE.test(facts.role)))
    return undefined;
  const read = async () => {
    const { frame } = facts;
    const centre = frame && { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
    const focus = await (byValue
      ? byValue(window, call.signal, centre)
      : (byInput?.(window.pid, call.signal) ?? null));
    call.signal.throwIfAborted();
    if (focus?.secure) throw new ComputerError("secure_field");
    return focus;
  };
  const here = (focus: Awaited<ReturnType<typeof read>>): FocusedField | undefined => {
    if (!focus || !facts.frame || !near(focus.frame, facts.frame)) return undefined;
    // The OS read of the receiver is fresher than any tree read and costs one call.
    const { value } = focus as { value?: string };
    return { token, facts, ...(value === undefined ? {} : { value }) };
  };
  // Already focused (Finder's rename field, in a window of its own the focus step cannot
  // reach): the fresh OS read is the confirmation the focus step would end with.
  let already = await read();
  let done = here(already);
  if (done) return done;
  if (byValue && already && (await typing(ctx, call, window, already))) {
    already = await untilTheyPause(ctx, read, already);
    // They typed on while this waited, and the page may have moved under the field.
    const now = await locate();
    if (!now) throw notDelivered("stale_element", "element_changed_read_ui_tree_again");
    ({ token, facts } = now);
    if (facts.secure) throw new ComputerError("secure_field");
    done = here(already);
    if (done) return done;
  }
  await ctx.driver.uiAction(window, token, "focus", undefined, call.signal);
  for (let i = 0; i < FOCUS_POLLS; i++) {
    const focus = await read();
    done = here(focus);
    if (done) return done;
    // Still where it was: the focus has not moved yet. Anywhere else, the page may have scrolled.
    if (focus && !(already && near(focus.frame, already.frame))) {
      const now = await locate();
      call.signal.throwIfAborted();
      if (now) {
        ({ token, facts } = now);
        if (facts.secure) throw new ComputerError("secure_field");
        done = here(focus);
        if (done) return done;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, FOCUS_POLL_MS));
  }
  // Writing now could land in whichever field still has the focus.
  throw notDelivered("driver_error", "text_focus_not_confirmed");
}

type Focus = { frame: Rect; value?: string };

/**
 * Whether the person is typing in the field that has the focus: the app is in front, the field
 * holds something the bot did not put there, and there was input a moment ago. Taking the focus
 * then would send their next keys into the field the bot is about to write.
 */
async function typing(ctx: ServiceContext, call: Call, window: WindowInfo, focus: Focus) {
  const facts = [...(ctx.elements.get(windowKey(window))?.facts.values() ?? [])].filter(
    (f) => takesText(f) && f.frame && near(f.frame, focus.frame),
  );
  const key = facts.length === 1 && facts[0] ? fieldKey(window, facts[0]) : undefined;
  if (!key || !facts[0]) return false;
  if (focus.value !== undefined) noteValue(ctx, call, window, facts[0], focus.value);
  if (!ledger(ctx, call).get(key)?.held) return false;
  const [front, session] = await Promise.all([
    ctx.driver.frontmostApp(call.signal),
    ctx.driver.session(call.signal),
  ]);
  call.signal.throwIfAborted();
  if (front?.pid !== window.pid && front?.pid !== window.hostPid) return false;
  const idle = ctx.activity.observe(call.scope.runId, session.hidIdleSeconds);
  return idle * 1000 < TYPING_PAUSE_MS;
}

/** Until their text has stood still for a moment. Nothing is sent, and the focus stays theirs. */
async function untilTheyPause<T extends Focus>(
  ctx: ServiceContext,
  read: () => Promise<T | null>,
  first: T,
): Promise<T | null> {
  const now = ctx.now ?? Date.now;
  const started = now();
  let last: T | null = first;
  let since = started;
  while (now() - since < TYPING_PAUSE_MS) {
    if (now() - started >= TYPING_WAIT_MS) throw notDelivered("unsupported", "person_is_typing");
    await new Promise((resolve) => setTimeout(resolve, TYPING_POLL_MS));
    const focus = await read();
    if (focus?.value !== last?.value) since = now();
    last = focus;
  }
  return last;
}

/** How long the person must have left a form alone before the bot sends it. */
const FORM_PAUSE_MS = 3_000;
const FORM_WAIT_MS = 9_000;
/** What the person does this long after their last change has nothing to do with the form. */
const FORM_THEIRS_MS = 60_000;

/**
 * Holds a press that sends a form while the person is still at it: until three seconds after
 * their last change to one of its fields and, with the app in front, after their last key or
 * mouse movement. A plan that stopped for such a change was followed by the same press a second
 * or two later, in the middle of their typing. Costs nothing when they changed nothing.
 * Returns whether it waited: the caller must then find its element again.
 */
export async function untilTheyLeaveForm(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  read: () => Promise<unknown>,
): Promise<boolean> {
  const now = ctx.now ?? Date.now;
  const changed = () =>
    Math.max(
      ...inWindow(ledger(ctx, call), window)
        .filter(([, r]) => r.held && !r.dormant && !r.where?.toolbar)
        .map(([, r]) => r.heldAt?.at ?? Number.NEGATIVE_INFINITY),
      Number.NEGATIVE_INFINITY,
    );
  const quietFor = async () => {
    const last = changed();
    if (now() - last >= FORM_THEIRS_MS) return Number.POSITIVE_INFINITY;
    const [front, session] = await Promise.all([
      ctx.driver.frontmostApp(call.signal),
      ctx.driver.session(call.signal),
    ]);
    call.signal.throwIfAborted();
    const inFront = front?.pid === window.pid || front?.pid === window.hostPid;
    const idle = ctx.activity.observe(call.scope.runId, session.hidIdleSeconds) * 1000;
    return inFront ? Math.min(now() - last, idle) : now() - last;
  };
  const started = now();
  let waited = false;
  for (;;) {
    while ((await quietFor()) < FORM_PAUSE_MS) {
      waited = true;
      if (now() - started >= FORM_WAIT_MS)
        throw new ComputerError(
          "unsupported",
          "person_still_in_form",
          undefined,
          undefined,
          undefined,
          { delivered: "no", retry: "after_check" },
        );
      await new Promise((resolve) => setTimeout(resolve, TYPING_POLL_MS));
      call.signal.throwIfAborted();
    }
    if (!waited) return false;
    // Changes are only seen by reading: another one during the wait starts it again.
    const last = changed();
    await read();
    if (changed() === last) return true;
  }
}

/** The elements of a read whose value the person changed; the ledger's answer, not a guess. */
export function changedByPerson(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: Map<string, ElementFacts>,
): Map<string, "person" | "unexplained"> {
  const fields = ledger(ctx, call);
  const held = new Map<string, "person" | "unexplained">();
  for (const [token, f] of facts) {
    const key = fieldKey(window, f);
    const record = key ? fields.get(key) : undefined;
    if (record?.held) held.set(token, record.unsure ? "unexplained" : "person");
  }
  return held;
}

/** The elements of a read that hold what the bot wrote in this conversation, unchanged since. */
export function writtenByBot(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: Map<string, ElementFacts>,
): Set<string> {
  const fields = ledger(ctx, call);
  const mine = new Set<string>();
  for (const [token, f] of facts) {
    const key = fieldKey(window, f);
    const record = key ? fields.get(key) : undefined;
    if (!record || record.held || record.unseen || record.pending !== undefined) continue;
    if (record.before !== undefined) continue;
    if (record.mine.some((wrote) => same(wrote, record.value))) mine.add(token);
  }
  return mine;
}

/**
 * Refuses a click or drag that starts on a control whose choice is the person's. Text fields are
 * not checked: a click there only places the caret.
 */
export async function assertPointWritable(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  at: Point,
  readFacts: () => Promise<Map<string, ElementFacts>>,
) {
  const prefix = `${windowKey(window)}${SEP}`;
  if (![...ledger(ctx, call)].some(([key, record]) => record.held && key.startsWith(prefix)))
    return;
  for (const facts of (await readFacts()).values()) {
    const f = facts.frame;
    if (!f || !holdsChoice(facts)) continue;
    if (at.x >= f.x && at.x < f.x + f.width && at.y >= f.y && at.y < f.y + f.height)
      assertWritable(ctx, call, window, facts, undefined);
  }
}
