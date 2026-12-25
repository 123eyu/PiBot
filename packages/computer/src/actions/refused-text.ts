import { setTimeout as sleep } from "node:timers/promises";
import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { notDelivered } from "../core/errors.ts";
import type { Platform, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";
import { comboEffect } from "../guard/key-sequence.ts";
import { knownFields, OPENS_MS, POLL_MS, wasAmong } from "./list-focus.ts";
import { isOldField } from "./opened-field.ts";
import { TEXT_ROLE } from "./secure-input.ts";
import type { ElementFacts } from "./tree.ts";

/**
 * What must not follow a text that did not go in, and where a text never goes. The next keys were
 * meant for that text; without it they act on whatever is selected: return opens or renames a file,
 * select all and delete throw a folder's files away.
 */

/**
 * A text was refused before anything was sent. When a list had the keyboard after a command
 * (`onList`), the text was for a field that command was to open, so not for one the window already
 * had. Those are noted at the first refusal: a later read may hold the new field too.
 */
export function noteRefusedText(
  ctx: ServiceContext,
  window: WindowInfo,
  onList: boolean,
  noField = false,
) {
  const key = windowKey(window);
  const last = ctx.refusedText?.window === key ? ctx.refusedText : undefined;
  const before = last?.notFor;
  const asked = onList && ctx.commandSent?.window === key;
  ctx.refusedText = {
    window: key,
    notFor: before ?? (asked ? knownFields(ctx, window) : undefined),
    // An earlier text that a field was to take keeps the keys back as before.
    noField: noField && (!last || last.noField === true),
  };
}

/**
 * An element action, a menu command or a click that worked in that window: the next keys are about
 * it. A step that was refused did nothing, and moving or scrolling selects nothing.
 */
export async function clearsRefusedText<T>(
  ctx: ServiceContext,
  call: Call,
  kind: string,
  step: Promise<T>,
): Promise<T> {
  const selected = ctx.selectedIn;
  const done = await step;
  if (/^(?:move|scroll|scrollTo)$/.test(kind)) return done;
  if (call.actedIn === ctx.refusedText?.window) ctx.refusedText = undefined;
  // One that this very step made stays.
  if (ctx.selectedIn === selected && call.actedIn === selected?.window) ctx.selectedIn = undefined;
  return done;
}

/** Keys that open, change, remove or replace the selection, or select everything. */
function actsOnSelection(platform: Platform, combo: readonly string[] | undefined) {
  // Characters, space, delete, cut, paste, undo and select all.
  if (comboEffect(platform, combo) !== "none") return true;
  const keys = normalizedKeys(combo ?? []);
  if (keys.some((key) => /^(?:return|enter|del|delete|backspace|insert)$/.test(key))) return true;
  // Open and duplicate; Explorer's ctrl+D deletes, and the Finder opens with cmd+down.
  return platform === "darwin"
    ? keys.includes("cmd") && keys.some((key) => /^(?:o|d|down|arrowdown)$/.test(key))
    : keys.includes("ctrl") && keys.some((key) => /^(?:o|d)$/.test(key));
}

/** Whether a text field of this window is known to have the keyboard. Linux cannot tell. */
async function fieldHasKeyboard(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const { driver } = ctx;
  if (driver.platform === "darwin") {
    const focus = await driver.focusedInput?.(window.pid, call.signal).catch(() => null);
    call.signal.throwIfAborted();
    if (!focus || focus.secure || focus.nativeList) return false;
    // The field a new one was to take over from is not the one the text was meant for.
    const { notFor } = ctx.refusedText ?? {};
    if (isOldField(ctx, window, focus) || (notFor && wasAmong(notFor, focus))) return false;
    return (
      focus.inlineEditor === true || (TEXT_ROLE.test(focus.role) && focus.role !== "AXStaticText")
    );
  }
  if (driver.platform !== "win32") return false;
  // Without a point the driver answers for the control that has the keyboard, and "false" only for
  // an edit field of this window; a list or a button is "unknown".
  const secure = await driver
    .secureFocus(window.pid, undefined, call.signal, window.id)
    .catch(() => "unknown" as const);
  call.signal.throwIfAborted();
  return secure === false;
}

/** A command sent since may still be opening the field. */
async function opensAfterAll(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const sent = ctx.commandSent;
  if (sent?.window !== windowKey(window)) return false;
  while ((ctx.now?.() ?? Date.now()) < sent.at + OPENS_MS) {
    await sleep(POLL_MS, undefined, { signal: call.signal });
    if (await fieldHasKeyboard(ctx, call, window)) return true;
  }
  return false;
}

/**
 * After a refused text, keys that act on the selection stay back, and so does a text with a line
 * break, which is a return too. They go out when aimed at a field (`toField`) or when one has the
 * keyboard. Other keys (escape, arrows, F2) go out and leave the mark: they do not say what is
 * selected. True when these keys go into a field, so that a text that goes in settles the matter.
 * After a text for a button or a menu the key itself was often meant: named with its element
 * (`named`) it goes out, and the mark stays.
 */
export async function assertNotForRefusedText(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  keys: { text?: string | undefined; combo?: readonly string[] | undefined },
  toField: boolean,
  named: boolean,
) {
  if (ctx.refusedText?.window !== windowKey(window)) return false;
  if (toField || (await fieldHasKeyboard(ctx, call, window))) return true;
  if (named && keys.text === undefined && ctx.refusedText.noField) return false;
  // The same text again would go where the first one must not. Only a new field takes it; the time
  // that passes settles nothing.
  if (keys.text !== undefined && ctx.refusedText.notFor) {
    if (await opensAfterAll(ctx, call, window)) return true;
    throw notDelivered("unsupported", "no_new_field_opened");
  }
  if (/[\r\n]/.test(keys.text ?? "") || actsOnSelection(ctx.driver.platform, keys.combo))
    throw notDelivered("unsupported", "selection_key_after_refused_text");
  return false;
}

/** Lists and what is in them, by AT-SPI role name. */
const LIST_PART =
  /^(?:list|list box|list item|icon|layered pane|tree|tree item|tree table|table|table row|table cell)$/i;

/**
 * Linux: a list of an app's own takes letters as a search and selects another entry by them. A text
 * aimed at a row, or at something in it, is not typed. Inside a document (a web page, a sheet) the
 * same roles hold content, which may well take text.
 */
export function assertNotListRow(ctx: ServiceContext, facts: ElementFacts | undefined) {
  if (ctx.driver.platform !== "linux" || !facts) return;
  const roles = [facts.role, ...(facts.chain ?? []).map((part) => part.split("\u0000")[0] ?? "")];
  if (roles.some((role) => /^document\b/i.test(role))) return;
  if (roles.some((role) => LIST_PART.test(role)))
    throw notDelivered("unsupported", "row_takes_no_text");
}

/** Menus and what is in them, by their AX, UIA and AT-SPI roles. */
const MENU = /^(?:AX)?(?:check |radio |popup )?menu(?: ?bar)?(?: ?item)?$/i;
/** Never holds a text, in an app or on a page. */
const NO_TEXT =
  /^(?:AX)?(?:check ?box|radio ?button|switch|scroll ?bar|progress ?(?:bar|indicator)|separator|title ?bar)$/i;
/**
 * Holds none either, unless it says that it can be edited. A tab is not among them: sheets and
 * terminals are renamed in place, and the field for it may not be in the tree.
 */
const PRESSED = /^(?:AX)?(?:(?:push |toggle |split ?)?button|(?:hyper)?link)$/i;
const EDITED = /^(?:set_value|text)$/;
export const PAGE = /^(?:AXWebArea|document\b.*)$/i;

/**
 * A text for something that takes none is not typed: the driver sends it to the window, and it
 * lands in whatever field has the keyboard. "escape", meant as the key and addressed to an open
 * menu, stood in the person's document that way. On a page anything can be made editable without
 * its role saying so, and an unknown role says nothing; both are left as they are.
 */
export function assertTakesText(facts: ElementFacts, text: string) {
  const { role } = facts;
  // A typed space presses a button or ticks a box, as the key does; a line break is return.
  if (!text.trim() && !MENU.test(role)) return;
  const around = facts.chain?.map((part) => part.split("\u0000")[0] ?? "");
  // The same tab on macOS.
  if (role === "AXRadioButton" && around?.includes("AXTabGroup")) return;
  const inPage = !around || around.some((up) => PAGE.test(up));
  const none =
    MENU.test(role) ||
    NO_TEXT.test(role) ||
    (PRESSED.test(role) && !inPage && !facts.actions.some((action) => EDITED.test(action)));
  if (none) throw notDelivered("unsupported", "element_takes_no_text");
}
