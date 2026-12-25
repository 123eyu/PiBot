import {
  type Call,
  isUsableWindow,
  type ServiceContext,
  windowKey,
  windowsOf,
} from "../core/context.ts";
import { ComputerError } from "../core/errors.ts";
import type { Platform, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";
import { comboEffect, isMovementChord, isNavigationCombo } from "../guard/key-sequence.ts";
import { TEXT_ROLE } from "./secure-input.ts";
import type { ElementFacts } from "./tree.ts";

/**
 * Windows and Linux often cannot say what has the keyboard, so keys without an element were refused
 * even right after this run had typed into a field. Such keys go to that field, as if they named it:
 * every check for a named field applies. Only while nothing else happened since, by this run or by
 * the person, and only for keys that cannot send, remove or close anything.
 */

const time = (ctx: ServiceContext) => ctx.now?.() ?? Date.now();

/** How far the person's last input, told as an idle time, can lie off; the same as the tracker's. */
const CLOCK_MS = 20;

/** When a step began, and the windows known then: what comes while it runs is after it. */
export interface Begun {
  at: number;
  windows: Map<number, Promise<WindowInfo[]>>;
}

export const begin = (ctx: ServiceContext): Begun => ({
  at: time(ctx),
  windows: new Map([...(ctx.windows ?? [])].map(([pid, { list }]) => [pid, list])),
});

/** The step's own window list, before its keys go out; one known earlier stays. */
export function keepWindows(ctx: ServiceContext, begun: Begun | undefined, pid: number) {
  const list = ctx.windows?.get(pid)?.list;
  if (begun && list && !begun.windows.has(pid)) begun.windows.set(pid, list);
}

/** A field for free text; a box with choices takes letters as a choice. */
export const takesFreeText = (facts: Pick<ElementFacts, "role" | "secure" | "enabled">) =>
  !facts.secure &&
  facts.enabled !== false &&
  TEXT_ROLE.test(facts.role) &&
  !/combo/i.test(facts.role) &&
  !/^(?:AXStaticText|Text)$/.test(facts.role);

type Keys = { text?: string | undefined; combo?: readonly string[] | undefined };

const plainText = (keys: Keys) =>
  !!keys.text && keys.combo === undefined && !/[\r\n\t]/.test(keys.text);

/** Keys that may go to the last field without naming it: plain text, and save. */
export function mayFollow(keys: Keys & { repeat?: number | undefined }) {
  if (plainText(keys)) return true;
  const pressed = normalizedKeys(keys.combo ?? []).sort();
  return keys.text === undefined && (keys.repeat ?? 1) === 1 && pressed.join("+") === "ctrl+s";
}

/** Keys after which the same field still has the keyboard: text, moving in it, select all, copy. */
function staysInField(platform: Platform, keys: Keys) {
  if (plainText(keys)) return true;
  if (keys.text !== undefined) return false;
  const pressed = normalizedKeys(keys.combo ?? []);
  if (comboEffect(platform, keys.combo) === "select") return true;
  if (pressed.length === 2 && pressed.includes("ctrl") && pressed.includes("c")) return true;
  return (
    isMovementChord(platform, keys.combo) ||
    (isNavigationCombo(keys.combo) &&
      !pressed.some((key) => /^(?:tab|esc|escape|return|enter|space)$/.test(key)))
  );
}

/** Keys went out: to the field `elementId`, or to whatever had the keyboard. */
export function noteKeysField(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  elementId: string | undefined,
  keys: Keys,
  from: Begun,
) {
  ctx.lastField = undefined;
  if (elementId && staysInField(ctx.driver.platform, keys))
    noteField(ctx, call, windowKey(window), elementId, from);
}

function noteField(
  ctx: ServiceContext,
  call: Call,
  window: string,
  elementId: string,
  from: Begun,
) {
  if (ctx.driver.focusedInput) return;
  const read = ctx.elements.get(window);
  const facts = read?.issued?.get(elementId) ?? read?.facts.get(elementId);
  const pid = Number(window.split(":")[0]);
  keepWindows(ctx, from, pid);
  if (facts && takesFreeText(facts))
    ctx.lastField = {
      runId: call.scope.runId,
      window,
      elementId,
      at: from.at,
      windows: from.windows.get(pid),
    };
}

/**
 * On Linux a field can say it took the keyboard while a dialog of the app keeps it. So a window
 * that was not there when the field was used ends it, and so does not knowing.
 */
async function newWindow(
  ctx: ServiceContext,
  call: Call,
  pid: number,
  then: Promise<WindowInfo[]> | undefined,
) {
  if (ctx.driver.platform !== "linux") return false;
  const before = await then?.catch(() => undefined);
  if (!before) return true;
  const known = new Set(before.map((w) => w.id));
  const now = await windowsOf(ctx, call.signal, pid, true);
  return now.some((w) => isUsableWindow(w) && !known.has(w.id));
}

/** An element action, click or menu command: afterwards only the field it was for counts. */
export async function tracksField<T>(
  ctx: ServiceContext,
  call: Call,
  step: { kind: string; elementId?: string | undefined },
  done: Promise<T>,
): Promise<T> {
  if (/^(?:move|scroll|scrollTo)$/.test(step.kind)) return done;
  ctx.lastField = undefined;
  const from = begin(ctx);
  try {
    const result = await done;
    if (step.elementId && call.actedIn && /^(?:setValue|focus|press)$/.test(step.kind))
      noteField(ctx, call, call.actedIn, step.elementId, from);
    return result;
  } catch (error) {
    ctx.lastField = undefined;
    throw error;
  }
}

/**
 * The field such keys may go to, or undefined: then they are judged as before. The caller still has
 * to find it in a fresh read. When the system does know what has the keyboard, that decides.
 */
export async function lastField(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  keys: Parameters<typeof mayFollow>[0],
): Promise<string | undefined> {
  const last = ctx.lastField;
  const { driver } = ctx;
  if (!last || driver.focusedInput || !mayFollow(keys)) return undefined;
  const key = windowKey(window);
  if (last.runId !== call.scope.runId || last.window !== key) return undefined;
  if (ctx.elements.get(key)?.secureScanIncomplete) return undefined;
  try {
    const known = await driver.secureFocus(window.pid, undefined, call.signal, window.id);
    if (known !== "unknown") return undefined;
    const { hidIdleSeconds } = await driver.session(call.signal);
    ctx.activity.observe(call.scope.runId, hidIdleSeconds);
    if (await newWindow(ctx, call, window.pid, last.windows)) {
      ctx.lastField = undefined;
      return undefined;
    }
  } catch (error) {
    call.signal.throwIfAborted();
    if (error instanceof ComputerError) return undefined;
    throw error;
  }
  // They may have put the keyboard somewhere else. Input too close to the start of the step to
  // tell which came first counts as after it.
  const person = ctx.activity.lastUser(call.scope.runId);
  if (person !== undefined && person > last.at - CLOCK_MS) {
    ctx.lastField = undefined;
    return undefined;
  }
  return last.elementId;
}
