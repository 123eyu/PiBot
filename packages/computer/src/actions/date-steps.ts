import type { Call, ServiceContext } from "../core/context.ts";
import { windowKey } from "../core/context.ts";
import type { WindowInfo } from "../core/types.ts";
import { afterKeys } from "./late-read.ts";
import { type Identified, verifyAtActionTime } from "./reidentify.ts";
import { DEFAULT_TREE_LIMITS, readWindow } from "./tree-read.ts";

/**
 * Web date fields on macOS. Safari shows one as an area with a stepper per part (month, day,
 * year) and answers a value write on the area with success and no change, while typed text is
 * taken only by the part that has the focus (B1 of the bench, in three rounds).
 */

type Part = "year" | "month" | "day";
export type DateParts = Record<Part, number>;

const PART: [Part, RegExp][] = [
  ["year", /year|年/i],
  ["month", /month|月/i],
  ["day", /day|日/i],
];
const partOf = (label: string | undefined) => PART.find(([, name]) => name.test(label ?? ""))?.[0];

const valid = ({ year, month, day }: DateParts) => {
  const at = new Date(Date.UTC(year, month - 1, day));
  return year >= 1000 && at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
};

/** A whole date as the model may write it: ISO, or numbers in the order the field shows. */
export function parseDate(text: string, order: readonly Part[]): DateParts | undefined {
  const iso = /^\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s*$/.exec(text);
  let parts: DateParts | undefined;
  if (iso) parts = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  else if (order.length === 3) {
    const digits = text.trim();
    const width = (part: Part) => (part === "year" ? 4 : 2);
    let at = 0;
    const groups = /^\d{8}$/.test(digits)
      ? order.map((part) => {
          at += width(part);
          return digits.slice(at - width(part), at);
        })
      : digits.split(/[-/.\s]+/);
    if (groups.length === 3 && groups.every((group) => /^\d{1,4}$/.test(group)))
      parts = Object.fromEntries(
        order.map((part, i) => [part, Number(groups[i])]),
      ) as unknown as DateParts;
  }
  return parts && valid(parts) ? parts : undefined;
}

/** The digits to type into the first part, in the order shown; the page moves on by itself. */
export const dateDigits = (date: DateParts, order: readonly Part[]) =>
  order.map((part) => String(date[part]).padStart(part === "year" ? 4 : 2, "0")).join("");

type DatePart = Identified & { value: number };
interface DateField {
  order: Part[];
  parts: Map<Part, DatePart>;
}

/** The field's parts as they are now; undefined when it does not show all three. */
export async function readDateField(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  element: Identified,
): Promise<DateField | undefined> {
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  const { raw, mapped } = await readWindow(ctx, call, window, limits, undefined, {
    freshScan: true,
  });
  const token = verifyAtActionTime(element.facts, mapped.facts)?.token;
  const area = token ? raw.elements.find((e) => e.token === token) : undefined;
  if (!area) return undefined;
  const parts: DateField["parts"] = new Map();
  for (const e of raw.elements) {
    if (e.parentIndex !== area.index || e.role !== "AXIncrementor" || !e.token) continue;
    const part = partOf(e.label);
    const facts = mapped.facts.get(e.token);
    if (part && facts && !parts.has(part))
      parts.set(part, { token: e.token, facts, value: Number(e.value) || 0 });
  }
  return parts.size === 3 ? { order: [...parts.keys()], parts } : undefined;
}

const reached = (field: DateField, date: DateParts) =>
  PART.every(([part]) => field.parts.get(part)?.value === date[part]);

/** Arrow presses one part may take: a year of birth is within reach, a runaway is not. */
const MAX_PRESSES = 150;
/**
 * A part too far off to count to is emptied first: the next press then starts it near today. A
 * year of 1, left by digits the field took one at a time, was counted up to 1995 press by press.
 */
const stepFor = (value: number, wanted: number, left: number) => {
  const distance = wanted - value;
  if (value !== 0 && Math.abs(distance) > left) return { combo: ["delete"], repeat: 1 };
  return {
    combo: [value === 0 || distance > 0 ? "up" : "down"],
    repeat: value === 0 ? 1 : Math.min(50, left, Math.abs(distance)),
  };
};

/** What a step leads to, for the read after it. An emptied or empty part gives no number to expect. */
const after = (was: number, { combo, repeat }: { combo: string[]; repeat: number }) => ({
  was,
  ...(was === 0 || combo[0] === "delete"
    ? {}
    : { aim: combo[0] === "up" ? was + repeat : was - repeat }),
  once: repeat === 1,
});

/** One part of a date or time field: a stepper inside the field's area. */
export const datePartOf = (
  facts: Identified["facts"],
  known: Map<string, Identified["facts"]>,
): Identified | undefined => {
  const area = facts.parent ? known.get(facts.parent) : undefined;
  return facts.role === "AXIncrementor" && facts.parent && area?.role === "AXDateTimeArea"
    ? { token: facts.parent, facts: area }
    : undefined;
};

/** Steps one part to a number and says what it reads afterwards. */
export async function stepDatePart(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  part: Identified,
  wanted: number,
): Promise<number | undefined> {
  const read = async () => {
    const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
    const { raw, mapped } = await readWindow(ctx, call, window, limits, undefined, {
      freshScan: true,
    });
    const token = verifyAtActionTime(part.facts, mapped.facts)?.token;
    const e = token ? raw.elements.find((at) => at.token === token) : undefined;
    return e?.token ? { token: e.token, value: Number(e.value) || 0 } : undefined;
  };
  let now = await read();
  let left = MAX_PRESSES;
  for (let round = 0; round < 6 && now && now.value !== wanted && left > 0; round++) {
    const step = stepFor(now.value, wanted, left);
    left -= step.repeat;
    await ctx.driver.keys(
      window,
      { elementToken: now.token, ...step, delivery: "auto" },
      call.signal,
    );
    const next = await afterKeys(read, (seen) => seen?.value, after(now.value, step), call.signal);
    if (next?.value === now.value) return next.value;
    now = next;
  }
  return now?.value;
}

/**
 * Steps each part to its value with the arrow keys, the way a slider is set, and reads the field
 * after every step. An empty part has no number to count from, so one press gives it one.
 * True only when the field reads back as the date asked for.
 */
export async function stepDate(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  element: Identified,
  first: DateField,
  date: DateParts,
): Promise<boolean> {
  let field: DateField | undefined = first;
  // The day last but one: a month can shorten what days there are, so the day follows it.
  for (const part of ["month", "day", "year"] as const) {
    let left = MAX_PRESSES;
    for (let round = 0; round < 6 && left > 0; round++) {
      const now: DatePart | undefined = field?.parts.get(part);
      if (!now) return false;
      const distance = date[part] - now.value;
      if (distance === 0) break;
      const step = stepFor(now.value, date[part], left);
      left -= step.repeat;
      await ctx.driver.keys(
        window,
        {
          elementToken: now.token,
          ...step,
          delivery: "auto",
        },
        call.signal,
      );
      field = await afterKeys(
        () => readDateField(ctx, call, window, element),
        (seen) => seen?.parts.get(part)?.value,
        after(now.value, step),
        call.signal,
      );
      // The part ignored its arrow key: nothing here works in the background.
      if (field?.parts.get(part)?.value === now.value) return false;
    }
  }
  return !!field && reached(field, date);
}
