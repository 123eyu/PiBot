import { setTimeout as sleep } from "node:timers/promises";
import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { notDelivered } from "../core/errors.ts";
import type { Rect, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";
import { listHasKeyboard, near, TEXT_ROLE } from "./secure-input.ts";

/**
 * A menu command or a shortcut can open a field for a name in a list: a new folder, a new group, a
 * rename. It opens a moment later, and until then the list still has the keyboard.
 */
export const OPENS_MS = 1000;
/** For a text the list itself could take, to find an entry by how it starts. */
const OPENS_SHORT_MS = 400;
export const POLL_MS = 30;

const time = (ctx: ServiceContext) => ctx.now?.() ?? Date.now();

export const isCommand = (combo: readonly string[] | undefined) =>
  normalizedKeys(combo ?? []).some((key) => /^(?:cmd|ctrl|alt|meta|super|win)$/.test(key));

/** What went out last; only a command can open such a field. */
export function noteCommand(ctx: ServiceContext, window: WindowInfo, command: boolean) {
  ctx.commandSent = command ? { window: windowKey(window), at: time(ctx) } : undefined;
}

/** Where the text fields of the last read of this window are; "unknown" without a read. */
export function knownFields(ctx: ServiceContext, window: WindowInfo): Rect[] | "unknown" {
  const seen = ctx.elements.get(windowKey(window));
  if (!seen) return "unknown";
  return [...seen.facts.values()].flatMap(({ role, frame }) =>
    frame && TEXT_ROLE.test(role) ? [frame] : [],
  );
}

/**
 * A field the window already had is not the one the command opened: the file name in a save panel
 * would be typed over. Without a read from before the command nobody can tell, and nothing is typed.
 */
export const wasAmong = (fields: Rect[] | "unknown", focus: { frame: Rect }) =>
  fields === "unknown" || fields.some((frame) => near(frame, focus.frame));

/** Whether a list takes the text about to be typed, after the time such a field needs to open. */
export async function listKeepsKeyboard(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  listTakesIt: boolean,
) {
  if (!(await listHasKeyboard(ctx, call, window))) return false;
  const sent = ctx.commandSent;
  if (sent?.window !== windowKey(window)) return true;
  const until = sent.at + (listTakesIt ? OPENS_SHORT_MS : OPENS_MS);
  while (time(ctx) < until) {
    await sleep(POLL_MS, undefined, { signal: call.signal });
    const focus = await ctx.driver.focusedInput?.(window.pid, call.signal).catch(() => null);
    // On the way from the list to the field nothing has the keyboard.
    if (!focus || (await listHasKeyboard(ctx, call, window))) continue;
    if (wasAmong(knownFields(ctx, window), focus))
      throw notDelivered("unsupported", "list_takes_no_text");
    return false;
  }
  return true;
}
