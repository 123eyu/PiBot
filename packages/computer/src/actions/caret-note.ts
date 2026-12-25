import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import type { Point, Rect, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";
import { comboEffect, isMovementChord, isNavigationCombo } from "../guard/key-sequence.ts";
import { takesFreeText } from "./last-field.ts";
import { type ElementFacts, identityKey } from "./tree.ts";

/**
 * Linux: behind another window, a field in a web page can say neither where its caret is nor what
 * is selected, and a text then goes to its end. "big" meant for the middle stood last, and a word
 * selected to be replaced stayed. Brought forward again, the field still told no place until its caret
 * moved. So where the place matters, only real keys go in, and those need the window in front; a
 * text that only goes on with the field may be added at the end, and that is said.
 */

export const CARET_UNKNOWN = "caret_unknown_in_background";

export interface CaretNote {
  /** When the step began, and the window that was in front then. */
  at: number;
  front: string | undefined;
  /** This run put the caret somewhere, selected something, or edited at a place of its own. */
  placed: boolean;
}

export interface CaretState {
  key: string;
  front: string | undefined;
  inFront: boolean;
  /** The keys are meant for one place in the field. */
  meant: boolean;
}

type Keys = { text?: string | undefined; combo?: readonly string[] | undefined };

const KEPT = 50;
/** How far the person's last input, told as an idle time, can lie off; the same as the tracker's. */
const CLOCK_MS = 20;

const contains = (r: Rect, at: Point) =>
  at.x >= r.x && at.y >= r.y && at.x <= r.x + r.width && at.y <= r.y + r.height;

const inPage = (facts: ElementFacts) =>
  !!facts.chain?.some((ancestor) => /^document web\b/.test(ancestor));

/**
 * The apps measured to tell no caret. Nothing an element reports shows it: the place is given, and
 * is wrong. One that does tell it needs none of this, and would ask for the front for nothing.
 */
const TELLS_NO_CARET = /(?:^|[._/-])firefox(?:$|[._-])/i;

const applies = (ctx: ServiceContext, app: string, facts: ElementFacts) =>
  ctx.driver.platform === "linux" &&
  TELLS_NO_CARET.test(app) &&
  !!ctx.driver.frontWindow &&
  takesFreeText(facts) &&
  inPage(facts);

const keyOf = (call: Call, window: WindowInfo, facts: ElementFacts) =>
  JSON.stringify([call.scope.runId, windowKey(window), identityKey(facts) ?? ""]);

const plainKeys = (combo: readonly string[] | undefined) =>
  normalizedKeys(combo ?? []).filter((key) => !/^(?:ctrl|alt|shift|cmd|super)$/.test(key));

const deletes = (combo: readonly string[] | undefined) =>
  plainKeys(combo).some((key) => /^(?:backspace|delete|del)$/.test(key));

async function frontNow(ctx: ServiceContext, call: Call) {
  const front = await ctx.driver.frontWindow?.(call.signal).catch(() => undefined);
  call.signal.throwIfAborted();
  return front?.windowId;
}

export const stillInFront = async (ctx: ServiceContext, call: Call, window: WindowInfo) =>
  (await frontNow(ctx, call)) === window.id;

/**
 * The person used mouse or keyboard since then, and not only in the window that was in front then
 * and is now. Where that cannot be told they may have been in this field.
 */
async function personWasThere(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  note: CaretNote,
  front: string | undefined,
) {
  const { hidIdleSeconds } = await ctx.driver.session(call.signal);
  ctx.activity.observe(call.scope.runId, hidIdleSeconds);
  const person = ctx.activity.lastUser(call.scope.runId);
  if (person === undefined || person <= note.at - CLOCK_MS) return false;
  return front === undefined || front !== note.front || front === window.id;
}

/** Undefined where the caret is no question: another system, no page, or nothing to go astray. */
export async function caretFor(
  ctx: ServiceContext,
  call: Call,
  app: string,
  window: WindowInfo,
  facts: ElementFacts,
  /** What the field holds; undefined when that was not told. */
  value: string | undefined,
  keys: Keys,
): Promise<CaretState | undefined> {
  if (!applies(ctx, app, facts)) return undefined;
  const key = keyOf(call, window, facts);
  const front = await frontNow(ctx, call);
  const edits = keys.text !== undefined || comboEffect("linux", keys.combo) === "edit";
  const note = ctx.carets?.get(key);
  const meant =
    edits &&
    value !== "" &&
    (deletes(keys.combo) ||
      (!!note && (note.placed || (await personWasThere(ctx, call, window, note, front)))));
  return { key, front, inFront: front === window.id, meant };
}

function keep(ctx: ServiceContext, key: string, note: CaretNote) {
  ctx.carets ??= new Map();
  ctx.carets.delete(key);
  ctx.carets.set(key, note);
  while (ctx.carets.size > KEPT) ctx.carets.delete(ctx.carets.keys().next().value as string);
}

/** Whether the caret is at a place of its own after these keys. */
function placedBy(keys: Keys, value: string | undefined, before: boolean) {
  const { combo } = keys;
  if (!combo) return before;
  const last = plainKeys(combo).at(-1);
  const held = normalizedKeys(combo);
  const moves = isNavigationCombo(combo) || isMovementChord("linux", combo);
  if (moves && last === "end" && !held.includes("shift")) {
    // Alone it goes to the end of the line, which is the end of the text while there is only one.
    if (held.includes("ctrl") || (value !== undefined && !value.includes("\n"))) return false;
    return true;
  }
  if (moves) return /^(?:tab|esc|escape|return|enter|space)$/.test(last ?? "") ? before : true;
  return comboEffect("linux", combo) === "none" ? before : true;
}

/** The keys went out, or may have. */
export function noteCaretKeys(
  ctx: ServiceContext,
  state: CaretState | undefined,
  keys: Keys,
  value: string | undefined,
  at: number,
) {
  if (!state) return;
  const before = state.meant || !!ctx.carets?.get(state.key)?.placed;
  const placed = value === "" && !keys.combo ? false : placedBy(keys, value, before);
  keep(ctx, state.key, { at, front: state.front, placed });
}

/** A click or drag puts the caret where it went; what else lies there makes no difference. */
export async function noteCaretClick(
  ctx: ServiceContext,
  call: Call,
  app: string,
  window: WindowInfo,
  points: readonly Point[],
  at: number,
) {
  if (ctx.driver.platform !== "linux") return;
  const facts = ctx.elements.get(windowKey(window))?.facts.values() ?? [];
  const fields = [...facts].filter(
    (f) => applies(ctx, app, f) && points.some((p) => f.frame && contains(f.frame, p)),
  );
  if (!fields.length) return;
  const front = await frontNow(ctx, call);
  for (const f of fields) keep(ctx, keyOf(call, window, f), { at, front, placed: true });
}

/** The whole value was written: what this run had done in the field before counts no more. */
export async function noteCaretWrite(
  ctx: ServiceContext,
  call: Call,
  app: string,
  window: WindowInfo,
  facts: ElementFacts,
  at: number,
) {
  if (!applies(ctx, app, facts)) return;
  const front = await frontNow(ctx, call);
  keep(ctx, keyOf(call, window, facts), { at, front, placed: false });
}
