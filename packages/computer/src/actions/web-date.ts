import type { Call, ServiceContext } from "../core/context.ts";
import { windowKey } from "../core/context.ts";
import type { WindowInfo } from "../core/types.ts";
import { parseDate } from "./date-steps.ts";
import { readUntil } from "./late-read.ts";
import { type Identified, verifyAtActionTime } from "./reidentify.ts";
import type { ElementFacts } from "./tree.ts";
import { DEFAULT_TREE_LIMITS, readWindow } from "./tree-read.ts";

/**
 * Date and time fields of a web page on Windows and Linux. The browser shows a box with one
 * spinner per part. A value written into the box or a part is answered with success and lost, and
 * the box can go on showing an old value; only real keys in each part count, and only what the
 * parts show afterwards says what the field holds.
 */

const FIELDS = ["year", "month", "day", "hour", "minute", "second", "dayPeriod"] as const;
export type DateField = (typeof FIELDS)[number];
export type DateValues = Map<DateField, number>;

const BOX = /^(?:Edit|Group|date editor|panel)$/;
const PART = /^(?:Spinner|spin button)$/;
const PAGE = /^(?:Document|document web)$/;
/** A number field of the page can be typed into as a text; a part of a date cannot. */
const OWN_FIELD = /^(?:text|activate)$/;
const roleAt = (ancestor: string) => ancestor.split("\u0000", 1)[0] ?? "";

const isPart = ({ role, actions }: Pick<ElementFacts, "role" | "actions">) =>
  PART.test(role) && !actions.some((action) => OWN_FIELD.test(action));

/** The date or time field this element is, or is a part of. */
export function webDateOf(
  target: Identified,
  known: Map<string, ElementFacts>,
): { box: Identified; part?: Identified } | undefined {
  const { token, facts } = target;
  const within = isPart(facts) && facts.parent ? known.get(facts.parent) : undefined;
  const box = within && facts.parent ? { token: facts.parent, facts: within } : target;
  if (!BOX.test(box.facts.role)) return undefined;
  if (!box.facts.chain?.some((up) => PAGE.test(roleAt(up)))) return undefined;
  const parts = [...known.values()].filter((f) => f.parent === box.token && PART.test(f.role));
  if (parts.length < 2 || !parts.every(isPart)) return undefined;
  return within ? { box, part: { token, facts } } : { box };
}

/**
 * The date or time field whose calendar this button of the browser opens. While that calendar is open
 * in Edge on Windows, every read of the window comes back empty. The browser's own button can only
 * be opened; a button of the page beside date parts of its own can be pressed.
 */
export function calendarOf(
  { facts }: Identified,
  known: Map<string, ElementFacts>,
): Identified | undefined {
  const box = facts.parent ? known.get(facts.parent) : undefined;
  if (!facts.parent || !box || facts.role !== "Button") return undefined;
  if (!facts.actions.length || facts.actions.some((action) => action !== "expand"))
    return undefined;
  return webDateOf({ token: facts.parent, facts: box }, known)?.box;
}

const keysOf = (combo: readonly string[]) => combo.map((key) => key.toLowerCase());
const PRESSES = /^(?:space|spacebar| |return|enter)$/;
const opensField = (keys: readonly string[]) =>
  (keys.length === 1 && /^(?:f4|space|spacebar| )$/.test(keys[0] ?? "")) ||
  (keys.length === 2 && keys.includes("alt") && keys.some((key) => /^(?:arrow)?down$/.test(key)));

/** The same for keys sent to the field, to one of its parts or to the button itself. */
export function calendarByKeys(
  target: Identified,
  known: Map<string, ElementFacts>,
  combo: readonly string[],
): Identified | undefined {
  const keys = keysOf(combo);
  if (keys.length === 1 && PRESSES.test(keys[0] ?? "")) {
    const box = calendarOf(target, known);
    if (box) return box;
  }
  return opensField(keys) ? webDateOf(target, known)?.box : undefined;
}

/**
 * Whether the field takes its value as keys, so that nobody needs the calendar: its parts are known
 * and say what they show. Otherwise the calendar may be the only way. Reads the window again.
 */
export const takesTyping = async (
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  box: Identified,
) => typeof (await readWebDate(ctx, call, window, box)) !== "string";

/** A click by position that may open one: on the button, or in the field but on none of its parts. */
export function mayOpenAt(ctx: ServiceContext, window: WindowInfo, at: { x: number; y: number }) {
  const known = ctx.elements.get(windowKey(window))?.facts;
  if (ctx.driver.platform !== "win32" || !known) return false;
  const under = [...known].filter(
    ([, { frame: f }]) =>
      f && at.x >= f.x && at.y >= f.y && at.x < f.x + f.width && at.y < f.y + f.height,
  );
  return (
    under.some(([token, facts]) => webDateOf({ token, facts }, known)) &&
    !under.some(([, facts]) => isPart(facts))
  );
}

/** Keys for whatever has the keyboard, which open a calendar if that is a date field of the page. */
export function mayOpenByKeys(ctx: ServiceContext, window: WindowInfo, combo: readonly string[]) {
  const known = ctx.elements.get(windowKey(window))?.facts;
  if (ctx.driver.platform !== "win32" || !known) return false;
  const keys = keysOf(combo);
  if (!opensField(keys) && !(keys.length === 1 && PRESSES.test(keys[0] ?? ""))) return false;
  return [...known].some(([token, facts]) => webDateOf({ token, facts }, known));
}

/** Languages a browser is likely to be in. The names themselves come from the system. */
const LANGUAGES =
  "en zh zh-TW ja ko de fr es it pt ru uk pl nl sv da nb fi cs sk hu ro bg hr sr sl el tr ar he fa hi bn th vi id ms ca et lv lt".split(
    " ",
  );

const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[.\s\u200e\u200f]/gu, "");

interface Words {
  fields: [DateField, string][];
  /** Every way a month is written, by its number. */
  months: string[][];
  /** What stands for the morning and for the afternoon. */
  halves: [string, string];
}

const wordsFor = new Map<string, Words>();
function words(language: string): Words {
  const kept = wordsFor.get(language);
  if (kept) return kept;
  const names = new Intl.DisplayNames(language, { type: "dateTimeField" });
  const half = (hour: number) =>
    new Intl.DateTimeFormat(language, { hour: "numeric", hour12: true, timeZone: "UTC" })
      .formatToParts(Date.UTC(2020, 0, 1, hour))
      .find((part) => part.type === "dayPeriod")?.value ?? "";
  const made: Words = {
    fields: FIELDS.map((field) => [field, fold(names.of(field) ?? "")]),
    months: Array.from({ length: 12 }, (_, month) =>
      (["long", "short"] as const).flatMap((style) =>
        [{ month: style }, { month: style, day: "numeric" as const }].flatMap((options) =>
          new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" })
            .formatToParts(Date.UTC(2020, month, 1))
            .filter((part) => part.type === "month")
            .map((part) => fold(part.value)),
        ),
      ),
    ),
    halves: [fold(half(9)), fold(half(21))],
  };
  wordsFor.set(language, made);
  return made;
}

/** The same word, or the same in another number ("hour", "Hours"). */
const alike = (a: string, b: string) => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short === long) return short !== "";
  if (long.length - short.length > 2 || short.length < 3) return false;
  return long.startsWith(short) || (short.length > 3 && long.startsWith(short.slice(0, -1)));
};

const SETS = [
  "year month day",
  "year month",
  "hour minute",
  "hour minute second",
  "year month day hour minute",
  "year month day hour minute second",
].map((set) => set.split(" ").sort().join(" "));

/**
 * What each part is, from the names the browser gives them: its word for the part, then the name of
 * the field. A language has to explain all of them as one whole field; where two languages
 * explain them differently, nobody knows.
 */
export function dateFields(
  names: readonly string[],
): { fields: DateField[]; languages: string[] } | undefined {
  let found: DateField[] | undefined;
  const languages: string[] = [];
  for (const language of LANGUAGES) {
    const { fields } = words(language);
    const here = names.map((name) => {
      const first = fold(name.trim().split(/\s/u, 1)[0] ?? "");
      const whole = fold(name);
      if (first.startsWith("am/pm")) return "dayPeriod" as const;
      const same = fields.filter(([, word]) => word && word === first);
      const near = same.length ? same : fields.filter(([, word]) => alike(word, first));
      if (near.length) return near.length === 1 ? near[0]?.[0] : undefined;
      const half = fields.find(([field]) => field === "dayPeriod")?.[1];
      return half && whole.startsWith(half) ? ("dayPeriod" as const) : undefined;
    });
    const all = here.filter((field): field is DateField => field !== undefined);
    if (all.length !== names.length || new Set(all).size !== all.length) continue;
    const plain = all.filter((field) => field !== "dayPeriod");
    if (!SETS.includes([...plain].sort().join(" "))) continue;
    if (all.includes("dayPeriod") && !all.includes("hour")) continue;
    if (found && found.join() !== all.join()) return undefined;
    found = all;
    languages.push(language);
  }
  return found && { fields: found, languages };
}

/** The one answer all these languages give, if they agree. */
const agreed = <T>(answers: (T | undefined)[]): T | undefined => {
  const given = new Set(answers.filter((answer) => answer !== undefined));
  return given.size === 1 ? [...given][0] : undefined;
};

/** The letters that choose the morning and the afternoon, where they are plain and differ. */
function halfKeys(languages: readonly string[]) {
  const keys = agreed(
    languages.map((language) => {
      const { halves } = words(language);
      return halves.map((half) => half[0] ?? "").join("");
    }),
  );
  return keys && /^[a-z]{2}$/.test(keys) && keys[0] !== keys[1] ? keys : undefined;
}

/** The parts of this field in the read it was found in. */
export const partsOf = (box: Identified, known: Map<string, ElementFacts>) =>
  [...known.values()].filter((facts) => facts.parent === box.token && isPart(facts));

/** A part's number; undefined while it is empty. */
function numberShown(
  field: DateField,
  text: string,
  languages: readonly string[],
): number | undefined {
  const shown = text.trim();
  if (field === "dayPeriod")
    return agreed(
      languages.map((language) => {
        const at = words(language).halves.indexOf(fold(shown));
        return at < 0 ? undefined : at;
      }),
    );
  if (/^\d+$/.test(shown)) {
    // An empty part says 0; midnight and the full hour are written with two digits.
    const time = field === "hour" || field === "minute" || field === "second";
    return Number(shown) === 0 && !(time && shown.length > 1) ? undefined : Number(shown);
  }
  if (field !== "month") return undefined;
  return agreed(
    languages.map((language) => {
      const at = words(language).months.findIndex((names) => names.includes(fold(shown)));
      return at < 0 ? undefined : at + 1;
    }),
  );
}

interface Part extends Identified {
  field: DateField;
  shows: number | undefined;
}
export interface WebDate {
  parts: Part[];
  languages: string[];
}
export type WebDateRefusal = "web_date_not_readable" | "web_date_parts_unknown";

/** The parts as they are now, in the order shown. */
export async function readWebDate(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  box: Identified,
): Promise<WebDate | WebDateRefusal> {
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  const { raw, mapped, scanned } = await readWindow(ctx, call, window, limits, undefined, {
    freshScan: true,
  });
  const token = verifyAtActionTime(box.facts, mapped.facts)?.token;
  const area = token ? raw.elements.find((e) => e.token === token) : undefined;
  if (!area || !scanned) return "web_date_not_readable";
  const inside = raw.elements.filter((e) => e.parentIndex === area.index);
  const elements = inside.filter(
    // Morning or afternoon is a small field of its own in one browser.
    (e) => isPart(e) || (e.role === "entry" && inside.some(isPart)),
  );
  const named = dateFields(elements.map((e) => e.label ?? ""));
  if (!named) return "web_date_parts_unknown";
  const parts: Part[] = [];
  for (const [i, e] of elements.entries()) {
    const facts = e.token ? mapped.facts.get(e.token) : undefined;
    const field = named.fields[i];
    const text = e.value ?? e.valueDescription;
    // "0.0" stands there whatever the part shows: nothing typed could be confirmed.
    if (!e.token || !facts || !field || text === undefined || /^\d+\.\d+$/.test(text.trim()))
      return "web_date_not_readable";
    parts.push({ token: e.token, facts, field, shows: numberShown(field, text, named.languages) });
  }
  return { parts, languages: named.languages };
}

/** What each part has to show for this value; undefined when the value is not one of this field. */
export function dateWanted(text: string, { parts, languages }: WebDate): DateValues | undefined {
  const has = (field: DateField) => parts.some((part) => part.field === field);
  const wanted: DateValues = new Map();
  const given = text.trim();
  const split = /^(\S+?)(?:T|\s+)(\d{1,2}:\S+)$/.exec(given);
  const dated = has("year");
  const timed = has("hour");
  if (dated && timed && !split) return undefined;
  const date = dated ? (split?.[1] ?? given) : undefined;
  const time = timed ? (split?.[2] ?? given) : undefined;
  if (split && !(dated && timed)) return undefined;
  if (date !== undefined) {
    const month = /^(\d{4})[-/.](\d{1,2})$/.exec(date);
    const whole = has("day")
      ? parseDate(date, [])
      : month && { year: Number(month[1]), month: Number(month[2]) };
    if (!whole || whole.month < 1 || whole.month > 12) return undefined;
    for (const [field, value] of Object.entries(whole)) wanted.set(field as DateField, value);
  }
  if (time !== undefined) {
    const at = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time);
    const [hour, minute, second] = [at?.[1], at?.[2], at?.[3] ?? 0].map(Number) as [
      number,
      number,
      number,
    ];
    if (!at || hour > 23 || minute > 59 || second > 59) return undefined;
    if (second && !has("second")) return undefined;
    if (has("dayPeriod")) {
      if (!halfKeys(languages)) return undefined;
      wanted.set("dayPeriod", hour < 12 ? 0 : 1);
    }
    wanted.set("hour", has("dayPeriod") ? hour % 12 || 12 : hour);
    wanted.set("minute", minute);
    if (has("second")) wanted.set("second", second);
  }
  return wanted.size === parts.length ? wanted : undefined;
}

/** One part's own number, as it may be typed into the part itself. */
export function partWanted(text: string, { parts }: WebDate, token: string) {
  const part = parts.find((p) => p.token === token);
  if (!part || part.field === "dayPeriod" || !/^\d{1,4}$/.test(text.trim())) return undefined;
  const number = Number(text);
  const twelve = parts.some((p) => p.field === "dayPeriod");
  const [least, most] = {
    year: [1000, 9999],
    month: [1, 12],
    day: [1, 31],
    hour: twelve ? [1, 12] : [0, 23],
    minute: [0, 59],
    second: [0, 59],
  }[part.field] as [number, number];
  return number >= least && number <= most
    ? (new Map([[part.field, number]]) satisfies DateValues)
    : undefined;
}

export const partsLeft = ({ parts }: WebDate, wanted: DateValues) =>
  parts.filter((part) => wanted.has(part.field) && wanted.get(part.field) !== part.shows);

/**
 * Types each part that differs, looks it up anew before its keys and goes on only once it shows
 * its number. True when at the end all of them do.
 */
export async function typeWebDate(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  box: Identified,
  first: WebDate,
  wanted: DateValues,
  type: (part: Identified, text: string) => Promise<void>,
): Promise<boolean> {
  const read = () => readWebDate(ctx, call, window, box);
  let now: WebDate | WebDateRefusal = first;
  for (const { field } of partsLeft(first, wanted)) {
    const number = wanted.get(field);
    const part: Part | undefined =
      typeof now === "string" ? undefined : now.parts.find((p) => p.field === field);
    if (!part || number === undefined || typeof now === "string") return false;
    if (part.shows === number) continue;
    // Not typed yet and no longer what it was: somebody else is filling it in.
    if (part.shows !== first.parts.find((p) => p.field === field)?.shows) return false;
    const text =
      field === "dayPeriod"
        ? halfKeys(now.languages)?.[number]
        : String(number).padStart(field === "year" ? 4 : 2, "0");
    if (!text) return false;
    await type(part, text);
    const holds = (seen: WebDate | WebDateRefusal) =>
      typeof seen !== "string" && seen.parts.some((p) => p.field === field && p.shows === number);
    now = await readUntil(read, holds, call.signal);
    if (!holds(now)) return false;
  }
  // A later part can change an earlier one.
  return typeof now !== "string" && partsLeft(now, wanted).length === 0;
}
