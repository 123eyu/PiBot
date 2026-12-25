import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { ComputerError, notDelivered } from "../core/errors.ts";
import type { AppInfo, Rect, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";

/**
 * Finder's field for a file name. It opens a moment after the command or the return that asks for
 * it, with only the part before the extension selected, and it takes the keyboard from the list.
 */

export const FINDER = "com.apple.finder";

/** How long after such a step the field may still open. */
const OPENS_MS = 1000;
const POLL_MS = 30;

const time = (ctx: ServiceContext) => ctx.now?.() ?? Date.now();
const isFinder = (ctx: ServiceContext, app: AppInfo) =>
  ctx.driver.platform === "darwin" && app.id.toLowerCase() === FINDER;

/** Return on a file, or a new folder (empty, or holding the selection): Finder asks for a name next. */
export function asksForName(combo: readonly string[] | undefined) {
  const keys = normalizedKeys(combo ?? []);
  return (
    keys.some((key) => /^(?:return|enter)$/.test(key)) ||
    /^cmd\+(?:n\+shift|ctrl\+n)$/.test(keys.sort().join("+"))
  );
}

/** A menu command or such a key went out: it may open the field, or close it. */
export function noteMayRename(ctx: ServiceContext, app: AppInfo, window: WindowInfo) {
  if (isFinder(ctx, app)) ctx.mayRename = { window: windowKey(window), at: time(ctx) };
}

/**
 * Finder's list takes letters as a search and selects another file by them, which the next return
 * would open for renaming. So a text never goes there, however short: an entry is selected by name.
 */
export async function assertNotFileList(
  ctx: ServiceContext,
  app: AppInfo,
  onList: () => Promise<boolean>,
) {
  if (isFinder(ctx, app) && (await onList()))
    throw notDelivered("unsupported", "list_takes_no_text");
}

/** The name being edited, once the field is there; nothing when no name is being edited. */
export async function renameField(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: WindowInfo,
  typing: boolean,
) {
  if (!isFinder(ctx, app) || !ctx.driver.focusedInput) return undefined;
  const read = async () => {
    const focus = await ctx.driver.focusedInput?.(window.pid, call.signal).catch(() => null);
    call.signal.throwIfAborted();
    return focus;
  };
  let focus = await read();
  const asked = ctx.mayRename?.window === windowKey(window) ? ctx.mayRename : undefined;
  // Until the field opens the list has the keyboard, or nothing has.
  const pending = () => !focus || (focus.nativeList && !focus.secure);
  if (typing && asked) {
    while (pending() && time(ctx) - asked.at < OPENS_MS) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      focus = await read();
    }
    // A name typed on the list would select some other file, and the next return would rename it.
    if (focus && pending()) throw notDelivered("unsupported", "rename_field_not_open");
  }
  return focus?.inlineEditor ? focus : undefined;
}

const endingOf = (name: string) => /.(\.[^.\s/]+)$/.exec(name)?.[1] ?? "";
/** A version or a date after a dot is part of the name, not a file type. */
const isType = (ending: string) => /^\.(?=.*[a-z])(?!v\d+$)[a-z0-9]{1,10}$/i.test(ending);

/** The name the file is to have: its type stays unless another one was given. */
const wholeName = (old: string, given: string) => {
  const type = endingOf(old);
  return !isType(type) || isType(endingOf(given)) ? given : `${given}${type}`;
};

/** Whether a name says its file type itself, in a field that proposes one with a type. */
export const givesType = (proposed: string | undefined, text: string) =>
  proposed !== undefined && isType(endingOf(proposed)) && isType(endingOf(text));

/** What the field holds when such a name went only over the part before the proposed type. */
export const withBothTypes = (proposed: string, text: string) => `${text}${endingOf(proposed)}`;

/**
 * A name for the box in Windows' File Explorer, which leaves out the file type where Windows hides
 * those: typed there with its type, the file got both, and the list then showed the name asked for.
 * The type is left out when the file has exactly that one. "hidden": it may have another, unseen.
 * `asked`: Explorer was asked, which takes a moment, so the box has to be looked at again.
 */
export async function nameWithoutHiddenType(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: WindowInfo,
  box: { held: string | undefined; edited: boolean },
  text: string,
): Promise<{ text: string; fileType?: "left_out" | "hidden"; asked?: true }> {
  const name = text.replace(/[\r\n]+$/, "");
  const type = endingOf(name);
  const held = box.held?.trim();
  if (!ctx.driver.selectedFiles || app.id.toLowerCase() !== "explorer.exe") return { text };
  if (!isType(type) || (!box.edited && (!held || isType(endingOf(held))))) return { text };
  const files = await ctx.driver.selectedFiles(window, call.signal).catch(() => []);
  call.signal.throwIfAborted();
  // An edited box no longer says which file it is; then only a single answer will do.
  const meant = box.edited
    ? files.length === 1
      ? files
      : []
    : files.filter((f) => same(f.shown, held ?? ""));
  if (!meant.length) return { text, fileType: "hidden", asked: true };
  if (meant.every((file) => same(file.shown, file.name))) return { text, asked: true };
  const typed = ({ shown }: { shown: string }) => `${shown}${type}`.toLowerCase();
  return meant.every((file) => same(typed(file), file.name.toLowerCase()))
    ? {
        text: `${name.slice(0, -type.length)}${text.slice(name.length)}`,
        fileType: "left_out",
        asked: true,
      }
    : { text, fileType: "hidden", asked: true };
}

export interface Naming {
  text: string;
  /** The whole name has to be selected first. */
  selectAll: boolean;
  /** What the field holds once the text is in; absent when that depends on somebody's edit. */
  full?: string;
}

/**
 * What to type so that the file ends up with exactly the given name. Typing replaces only what is
 * selected, so "beach.jpg" over the stem of IMG_1.jpg became "beach.jpg.jpg". Which part that is
 * is read, not assumed: a folder's name is selected whole, and so is one whose type is hidden.
 * Any other selection is somebody's edit in progress, and the text then goes in as it is.
 */
export function textForName(
  editing: { name: string; selected: string } | undefined,
  text: string,
): Naming {
  const asIs = { text, selectAll: false };
  if (!editing) return asIs;
  const { name, selected } = editing;
  if (selected === name) return { ...asIs, full: text };
  const rest = name.slice(selected.length);
  if (!selected || !name.startsWith(selected) || !rest.startsWith(".")) return asIs;
  const full = wholeName(name, text);
  return full.length > rest.length && full.endsWith(rest)
    ? { text: full.slice(0, -rest.length), selectAll: false, full }
    : { text: full, selectAll: true, full };
}

const ENTRY = /^AX(?:Row|Cell|Image|Group|StaticText|TextField)$/;
const same = (a: string, b: string) => a.normalize("NFC") === b.normalize("NFC");

/** Whether the element a text is meant for is the entry whose name is open. */
export function isBeingNamed(
  facts: { role: string; label?: string; frame?: Rect },
  field: { frame: Rect; editing?: { name: string } },
): "this" | "other" | "no_entry" {
  if (!ENTRY.test(facts.role)) return "no_entry";
  const { frame, label } = facts;
  const x = field.frame.x + field.frame.width / 2;
  const y = field.frame.y + field.frame.height / 2;
  if (
    frame &&
    x >= frame.x &&
    x <= frame.x + frame.width &&
    y >= frame.y &&
    y <= frame.y + frame.height
  )
    return "this";
  const name = field.editing?.name;
  if (label && name && (same(label, name) || same(label + endingOf(name), name))) return "this";
  // A search field elsewhere in the window is a field of its own.
  return facts.role === "AXTextField" || (!frame && !label) ? "no_entry" : "other";
}

/** How long the field may take to show what was typed. */
const SHOWS_MS = 400;

/** The wanted name once the field holds it, else what it holds after a moment; undefined unread. */
export async function nameShown(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  wanted: string,
): Promise<string | undefined> {
  const since = time(ctx);
  for (;;) {
    const focus = await ctx.driver.focusedInput?.(window.pid, call.signal).catch(() => null);
    call.signal.throwIfAborted();
    const now = focus?.inlineEditor ? focus.editing?.name : undefined;
    if (now !== undefined && same(now, wanted)) return wanted;
    if (time(ctx) - since >= SHOWS_MS) return now;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** Typed, and not what was asked for: the name is told as it is. */
export const nameDiffers = (now: string) =>
  new ComputerError(
    "driver_error",
    "rename_name_differs",
    undefined,
    undefined,
    { nameNow: now },
    { delivered: "yes", retry: "after_check" },
  );

/** A field for the name of a file does not hold the one asked for. */
export const fileNameDiffers = (now: string) =>
  new ComputerError(
    "driver_error",
    "file_name_differs",
    undefined,
    undefined,
    { nameNow: now },
    { delivered: "yes", retry: "after_check" },
  );

/** The whole name has to be selected before it is typed over. */
export async function assertAllSelected(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const focus = await ctx.driver.focusedInput?.(window.pid, call.signal).catch(() => null);
  call.signal.throwIfAborted();
  if (focus?.inlineEditor && focus.editing && focus.editing.selected === focus.editing.name) return;
  throw new ComputerError(
    "unsupported",
    "rename_name_not_selected",
    undefined,
    undefined,
    undefined,
    {
      delivered: "no",
      retry: "after_check",
    },
  );
}
