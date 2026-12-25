import { tookValue } from "@pibot/protocol-base";
import { ComputerError } from "../core/errors.ts";
import type { RawElement } from "../core/types.ts";
import type { FieldPlace, FieldRecord } from "./field-ledger.ts";

/**
 * What the bot put into the fields of a form that has not gone out yet, held against every read.
 * A platform can answer every write with success while the page takes none of them: six fields
 * were "filled in" that way, the empty form was submitted, and the person was told that it held
 * everything. So before a button that sends the form, each field has to show what was written, or
 * the write must have been confirmed when it was made.
 *
 * The texts are the bot's own, kept in memory until the form goes out. A value of the person's is
 * never stored here.
 */
export interface Filled {
  window: string;
  /** The field's identity in the ledger, as of the newest read that listed it. */
  key: string;
  role: string;
  label: string;
  wrote: string;
  /** What the field held before; absent when unknown. */
  before?: string;
  /** A control with a choice: what it shows for a value is up to the page. */
  choice: boolean;
  /** One number of a date or time; an empty one shows a single "0", midnight and the full hour "00". */
  exact?: boolean;
  /**
   * A write was refused since the part counts as the person's: showing no number, it is missing all
   * the same. With an empty `wrote` nothing of the bot's was ever in it, and a number there stands.
   */
  refused?: boolean;
  /**
   * When a date was refused because its parts cannot be read, and the name of its field. The person
   * was asked to fill it in, so the form waits for them: their next message, or that they used the
   * computer since. What the field holds stays unknown even then.
   */
  unreadable?: { at: number; field: string };
  /** Read back from the control itself right after the write. */
  confirmed?: boolean;
  /** A read of the window has shown it since. */
  shown?: boolean;
  /** Its text stood elsewhere on the page before the write, so finding it there proves nothing. */
  echoed: boolean;
  /** The newest read of the window. */
  last?: { listed: boolean; value?: string; withheld: boolean; unbroken: boolean; turned: boolean };
  /** The run that held a press back for it; the person has heard of it since. */
  toldIn?: string;
}

const TEXT_BOX = /text(?:field|area)|searchfield|combo ?box|^(?:edit|entry|text|document)$/i;
/** Whether the page shows the text outside its fields, as a tag or a recipient does. */
export const showsText = (elements: RawElement[], text: string) => {
  const wanted = text.trim();
  return (
    [...wanted].length > 1 &&
    elements.some(
      (e) =>
        !e.secure &&
        !(TEXT_BOX.test(e.role) && e.role !== "Text") &&
        [e.value, e.label].some((said) => said?.includes(wanted)),
    )
  );
};

export function noteFormRead(
  filled: Filled[],
  window: string,
  read: { elements: RawElement[]; withheld: boolean; unbroken: boolean },
  seen: Array<{ key: string; value: string | undefined; where: FieldPlace }>,
) {
  for (const entry of filled) {
    if (entry.window !== window) continue;
    const alike = seen.filter(
      ({ where }) => where.role === entry.role && where.label === entry.label,
    );
    // A page that redraws gives its fields new identities; the only one of its name is still it.
    const found =
      alike.find(({ key }) => key === entry.key) ?? (alike.length === 1 ? alike[0] : undefined);
    if (found) entry.key = found.key;
    const value = read.withheld ? undefined : found?.value;
    entry.last = {
      listed: !!found,
      ...(value !== undefined ? { value } : {}),
      withheld: read.withheld,
      unbroken: read.unbroken,
      turned: !value?.trim() && !entry.echoed && showsText(read.elements, entry.wrote),
    };
    if (value !== undefined && tookValue(entry.wrote, value)) entry.shown = true;
  }
}

/** A date part that could not be read when it was refused, is there and shows nothing yet. */
const stillUnread = ({ unreadable, last }: Filled) =>
  !!unreadable && last?.value === undefined && !(last && !last.listed && last.unbroken);

type Doubt = "empty" | "other" | "unread";

/** Why this field speaks against sending the form; undefined when it does not. */
function doubt(entry: Filled, record: FieldRecord | undefined, person = 0): Doubt | undefined {
  const { last } = entry;
  if (stillUnread(entry))
    return entry.unreadable && person > entry.unreadable.at ? undefined : "unread";
  // An empty part shows "0", or nothing where the driver says so.
  if (entry.refused && /^0?$/.test(last?.value?.trim() ?? "-")) return "empty";
  if (entry.refused && !entry.wrote) return undefined;
  const proven = entry.confirmed || entry.shown;
  if (!last || last.withheld) return proven ? undefined : "unread";
  // An earlier step of a form that shows one step at a time.
  if (!last.listed) return proven || last.unbroken ? undefined : "unread";
  const now = last.value;
  if (entry.exact && now?.trim() === "0") return record?.held ? undefined : "empty";
  if (now?.trim()) {
    if (tookValue(entry.wrote, now)) return undefined;
    if (entry.before !== undefined && now.trim() === entry.before.trim()) return "other";
    if (entry.choice) return undefined;
    // Only part of it arrived; a person's own change is not a piece of the bot's text.
    if (!entry.shown && entry.wrote.includes(now.trim())) return "other";
    // Theirs, or the page's own: the ledger cannot tell, and either way it stands.
    return record?.held ? undefined : "other";
  }
  if (record?.held || last.turned) return undefined;
  // A read that leaves out an empty value and one that cannot get it look alike.
  if (now !== undefined || entry.shown) return "empty";
  return entry.confirmed ? undefined : "unread";
}

/** The dates of this window that nobody could read, by the name of their field. */
export const unreadDates = (filled: readonly Filled[], window: string) => [
  ...new Set(
    filled.flatMap((entry) =>
      entry.window === window && entry.unreadable && stillUnread(entry)
        ? [entry.unreadable.field]
        : [],
    ),
  ),
];

const NAMED = 8;
const DETAIL = {
  empty: "form_field_empty",
  other: "form_field_not_as_written",
  unread: "form_field_unproven",
} as const;

/** Refuses to send a form whose fields do not hold what the bot wrote. Nothing has gone out yet. */
export function assertFormFilled(
  filled: Filled[],
  window: string,
  runId: string,
  recordOf: (key: string) => FieldRecord | undefined,
  /** When the person last used the computer. */
  person?: number,
) {
  const wrong = filled.flatMap((entry) => {
    if (entry.window !== window) return [];
    const why = doubt(entry, recordOf(entry.key), person);
    // Named to the person at the end of an earlier message, and they had the bot go on.
    if (!why || (entry.toldIn !== undefined && entry.toldIn !== runId)) return [];
    entry.toldIn = runId;
    return [{ name: entry.label, why, date: !!entry.unreadable }];
  });
  // The plainest finding names the refusal; every field comes with its own.
  const worst = (["empty", "other", "unread"] as const).find((why) =>
    wrong.some((field) => field.why === why),
  );
  if (!worst) return;
  throw new ComputerError(
    "unsupported",
    worst === "unread" && wrong.some((field) => field.date)
      ? "web_date_not_readable"
      : DETAIL[worst],
    undefined,
    undefined,
    {
      unfilled: wrong.slice(0, NAMED).map(({ name, why }) => ({ name: name.slice(0, 100), why })),
    },
    { delivered: "no", retry: "after_check" },
  );
}
