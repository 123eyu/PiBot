import { setTimeout } from "node:timers/promises";
import { isValue, tookValue } from "@pibot/protocol-base";
import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import type { Platform, Point, Rect, WindowInfo } from "../core/types.ts";
import { focusValue } from "./focus-value.ts";
import type { Identified } from "./reidentify.ts";
import { TEXT_ROLE } from "./secure-input.ts";
import { type ElementFacts, identityKey } from "./tree.ts";
import { bare } from "./typed-text.ts";
import { readBack } from "./value-steps.ts";

/** Longer texts come cut from the driver. */
const WHOLE = 2000;
const READS = 3;
const READ_EVERY_MS = 150;

export const nearFrame = (a: Rect, b: Rect) =>
  Math.max(
    Math.abs(a.x - b.x),
    Math.abs(a.y - b.y),
    Math.abs(a.width - b.width),
    Math.abs(a.height - b.height),
  ) <= 2;

const contains = (r: Rect, at: Point) =>
  at.x >= r.x && at.y >= r.y && at.x <= r.x + r.width && at.y <= r.y + r.height;

/**
 * What the engine needs to find a field by its place and to prove it. Nothing on Linux when that
 * place proves nothing: a toolkit that does not tell where its elements are gives several fields
 * one frame, and the text went into the first of them. The driver then finds the field by its id.
 */
export function placeOf(
  platform: Platform,
  { token, facts }: Identified,
  known: ReadonlyMap<string, ElementFacts>,
  held: string | undefined,
  replace: boolean,
) {
  const { frame } = facts;
  if (!frame) return {};
  const at = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  const takesText = (its: ElementFacts) => TEXT_ROLE.test(its.role) || !!its.editor;
  if (!takesText(facts)) return { at };
  if (platform !== "linux") return { at, meant: { frame, replace } };
  const within = (from: ElementFacts, outer: string) => {
    let at = from.parent;
    for (let i = 0; at !== undefined && i < 64; i++) {
      if (at === outer) return true;
      at = known.get(at)?.parent;
    }
    return false;
  };
  for (const [other, its] of known)
    if (
      other !== token &&
      takesText(its) &&
      its.frame &&
      nearFrame(its.frame, frame) &&
      !within(its, token) &&
      !within(facts, other)
    )
      return {};
  return {
    at,
    // An empty text can also be one that was not told.
    meant: { frame, replace, ...(held && held.length < WHOLE ? { text: held } : {}) },
  };
}

/**
 * What the named field holds after a text went out to it in the background. The keyboard may be in
 * another field of the window, whose text says nothing about this one. Undefined when it cannot be
 * read; the text may still be on its way into a slow app.
 */
export async function namedValue(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  field: Identified,
  text: string,
  was: string | undefined,
): Promise<string | undefined> {
  const { frame, role } = field.facts;
  const arrived = (now: string) => tookValue(text, now) && now !== was;
  const shown = await focusValue(ctx, call, window);
  if (shown?.value !== undefined && frame && nearFrame(shown.frame, frame) && arrived(shown.value))
    return shown.value;
  for (let read = 1; ; read++) {
    const now = await readBack(ctx, call, window, field).catch(() => undefined);
    call.signal.throwIfAborted();
    if (!now || now.unread) return undefined;
    // Linux names a text that it could not read; without a word the field is empty.
    const value =
      now.value ?? (ctx.driver.platform === "linux" && TEXT_ROLE.test(role) ? "" : undefined);
    if (value === undefined || arrived(value) || read === READS) return value;
    await setTimeout(READ_EVERY_MS, undefined, { signal: call.signal });
  }
}

/**
 * Whether a text sent to a field is in it: "missing" when the field holds what it held before,
 * which says that the text went elsewhere or nowhere. Undefined where that cannot be told: the
 * same text over itself, a text that comes cut, and off Linux a field that reads empty before and
 * after, since an editor that never tells its text reads the same.
 */
export function textIn(
  platform: Platform,
  text: string,
  now: string | undefined,
  was: string | undefined,
  alone: boolean,
): "in" | "missing" | undefined {
  if (now === undefined) return undefined;
  const took = (alone ? isValue : tookValue)(text, now);
  if (was === undefined || now.trimEnd() !== was.trimEnd()) return took ? "in" : undefined;
  if (took || !text.trim() || now.length >= WHOLE) return undefined;
  return now.trim() || platform === "linux" ? "missing" : undefined;
}

/**
 * Whether this run selected what a text into this field is to go over. A field also keeps what the
 * app selected as its window opened, and text put over that took the old text away.
 */
export async function selectedHere(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
): Promise<boolean> {
  const last = ctx.selectedIn;
  if (last?.runId !== call.scope.runId || last.window !== windowKey(window)) return false;
  const { frame } = facts;
  const here = last.points
    ? !!frame && last.points.every((at) => contains(frame, at))
    : last.field !== undefined
      ? last.field === identityKey(facts)
      : !!frame && !!last.frame && nearFrame(last.frame, frame);
  if (!here || last.at === undefined) return false;
  // The person may have selected something else since.
  const { hidIdleSeconds } = await ctx.driver.session(call.signal);
  ctx.activity.observe(call.scope.runId, hidIdleSeconds);
  const person = ctx.activity.lastUser(call.scope.runId);
  return person === undefined || person <= last.at;
}

/** The last keys of this run selected something, and nothing tells in which field. */
export const selectedSomewhere = (ctx: ServiceContext, call: Call, window: WindowInfo) => {
  const last = ctx.selectedIn;
  return (
    last?.runId === call.scope.runId &&
    last.window === windowKey(window) &&
    !last.field &&
    !last.frame &&
    !last.points
  );
};

/**
 * Whether all of the old text still stands around the one typed into it; the app may have added
 * something of its own. Undefined where that cannot be told: the field was empty, or it holds more
 * than is read of it.
 */
export function keepsOld(text: string, now: string | undefined, was: string | undefined) {
  if (now === undefined || !was?.trim() || !text.trim() || now.length >= WHOLE) return undefined;
  // It was longer than what is there now.
  if (was.length >= WHOLE) return false;
  const words = [text, now, was].map(bare);
  // Signs alone leave nothing to compare but themselves.
  const [typed, held, old] = (
    words.every(Boolean) ? words : [text, now, was].map((t) => t.trim())
  ) as [string, string, string];
  for (let at = held.indexOf(typed); at >= 0; at = held.indexOf(typed, at + 1))
    if ((held.slice(0, at) + held.slice(at + typed.length)).includes(old)) return true;
  // The app wrote the new text in its own way, so what is beside it cannot be told.
  return !held.includes(typed) && held.includes(old) ? undefined : false;
}
