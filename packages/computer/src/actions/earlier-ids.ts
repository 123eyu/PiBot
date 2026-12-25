import type { Call, EarlierIds, ServiceContext } from "../core/context.ts";
import { ownerOf } from "./field-guard.ts";
import { type Identified, verifyAtActionTime } from "./reidentify.ts";
import { near } from "./secure-input.ts";
import { type ElementFacts, identityKey } from "./tree.ts";

/**
 * The ids a conversation was shown before its last message. The driver is let go between two
 * messages and with it every token, yet the model still has the ids in front of it and plans with
 * them: such a plan stopped at its first step, only to be sent again with new ids. An old id is
 * not a token any more, and a restarted driver may give the same one to another element, so it
 * only says what to look for: the element of the same role, name, ancestors and place in the same
 * window, in a read taken now. Anything less is a stale id, as before.
 */

/** Windows remembered at once, and ids per window. */
const WINDOWS = 32;
const IDS = 2048;
const SEP = "\u0000";

/** Called when the driver is let go: the ids that were handed out become descriptions. */
export function keepEarlierIds(ctx: ServiceContext) {
  for (const [window, { issued, issuedTo, limits }] of ctx.elements) {
    // Ids that went to two conversations at once are not told apart.
    const [owner] = issuedTo ?? [];
    if (!issued?.size || !owner || issuedTo?.size !== 1) continue;
    ctx.earlier ??= new Map();
    const key = `${owner}${SEP}${window}`;
    const ids = ctx.earlier.get(key)?.ids ?? new Map<string, ElementFacts>();
    for (const [id, facts] of issued) {
      ids.delete(id);
      // What its row showed belongs to that message.
      const { row: _row, ...kept } = facts;
      ids.set(id, kept);
    }
    while (ids.size > IDS) ids.delete(ids.keys().next().value as string);
    ctx.earlier.delete(key);
    ctx.earlier.set(key, { ids, ...(limits ? { limits } : {}) });
    while (ctx.earlier.size > WINDOWS)
      ctx.earlier.delete(ctx.earlier.keys().next().value as string);
  }
}

/** What an id of an earlier message stood for in this window. */
export function earlierId(
  ctx: ServiceContext,
  call: Call,
  window: string,
  id: string,
): { facts: ElementFacts; limits: EarlierIds["limits"] } | undefined {
  const held = ctx.earlier?.get(`${ownerOf(call)}${SEP}${window}`);
  const facts = held?.ids.get(id);
  return facts ? { facts, limits: held?.limits } : undefined;
}

/** An id that was not found again: the ones shown with it are no better. */
export const forgetEarlierIds = (ctx: ServiceContext, call: Call, window: string) =>
  ctx.earlier?.delete(`${ownerOf(call)}${SEP}${window}`);

/** Whether an id given out since then stands for the same element. */
export const sameElement = (was: ElementFacts, now: ElementFacts) => {
  const key = identityKey(was);
  return key !== undefined && key === identityKey(now);
};

/**
 * The element an earlier id stood for. Between two messages there is time for a page to be
 * replaced by a similar one, so its place counts too; within one message it may have moved.
 */
export function findEarlier(
  was: ElementFacts,
  current: Map<string, ElementFacts>,
): Identified | undefined {
  const found = verifyAtActionTime(was, current);
  const frame = found?.facts.frame;
  return was.frame && frame && near(was.frame, frame) ? found : undefined;
}

/** The one window of an app (`prefix`: its key up to the window id) an earlier id belonged to. */
export function earlierWindow(ctx: ServiceContext, call: Call, prefix: string, id: string) {
  const start = `${ownerOf(call)}${SEP}${prefix}`;
  const windows = [...(ctx.earlier ?? [])].filter(
    ([key, { ids }]) => key.startsWith(start) && ids.has(id),
  );
  return windows.length === 1 ? windows[0]?.[0].slice(start.length) : undefined;
}
