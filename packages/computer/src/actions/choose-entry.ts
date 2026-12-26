import { setTimeout as sleep } from "node:timers/promises";
import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { ComputerError, PRESS_DISABLED } from "../core/errors.ts";
import type { WindowInfo } from "../core/types.ts";
import { assertNotTheirsSince, heldNow } from "./field-guard.ts";
import { sameChoice } from "./open-list.ts";
import { type Identified, verifyAtActionTime } from "./reidentify.ts";
import { DEFAULT_TREE_LIMITS, readWindow } from "./tree-read.ts";

const LOOKS = 5;
const LOOK_MS = 100;
const CLOSE_LIMIT_MS = 3_000;

/** The box as it is now, with its value and the entries it shows while it is open. */
async function lookAt(ctx: ServiceContext, call: Call, window: WindowInfo, box: Identified) {
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  // A reused scan withholds values, and what the box holds decides here.
  const read = await readWindow(ctx, call, window, limits, undefined, { freshScan: true });
  const known = read.mapped.facts;
  const now = verifyAtActionTime(box.facts, known);
  if (!now) return undefined;
  const raw = read.raw.elements.find((e) => e.token === now.token);
  const inBox = (parent: string | undefined) => {
    if (parent === undefined || parent === now.token) return parent !== undefined;
    const list = known.get(parent);
    return list?.role === "List" && list.parent === now.token;
  };
  return {
    token: now.token,
    facts: now.facts,
    value: raw?.value ?? raw?.valueDescription,
    entries: [...known.values()].filter((e) => e.role === "ListItem" && inBox(e.parent)),
    cut: read.raw.truncated && !read.raw.whole,
  };
}

/**
 * Chooses the entry of that name in a box one chooses from, for a box that ignores a written value
 * (a browser's, on Windows): the box is opened and the entry selected, all in the background.
 * "none" when nothing was chosen: not exactly one entry has that name, or it cannot be selected.
 * Otherwise the caller reads what the box holds. A choice the person made since `was` stays, and a
 * list opened here does not stay open over the page.
 */
export async function chooseEntry(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  box: Identified,
  asked: { wanted: string; was: string; personSince: number | undefined },
): Promise<"none" | "sent" | "sent_in_front"> {
  const select = ctx.driver.selectElement?.bind(ctx.driver);
  if (ctx.driver.platform !== "win32" || !select) return "none";
  let opened = false;
  try {
    for (let look = 0; look < LOOKS; look++) {
      if (look > 1) await sleep(LOOK_MS, undefined, { signal: call.signal });
      call.signal.throwIfAborted();
      const seen = await lookAt(ctx, call, window, box);
      if (seen?.value === undefined) return "none";
      if (sameChoice(seen.value, asked.wanted)) return "sent";
      if (!sameChoice(seen.value, asked.was))
        throw heldNow(ctx, call, window, seen.facts, seen.value);
      // In a read that was cut short another entry of that name may be missing.
      if (seen.cut) return "none";
      if (!seen.entries.length) {
        if (opened) continue;
        opened = true;
        try {
          await ctx.driver.uiAction(window, seen.token, "press", undefined, call.signal);
        } catch (error) {
          // The value written before this went out, so the step as a whole is not "never sent".
          if (error instanceof ComputerError && error.detail === PRESS_DISABLED) return "none";
          throw error;
        }
        continue;
      }
      const [entry, another] = seen.entries.filter((e) => sameChoice(e.label ?? "", asked.wanted));
      if (!entry?.frame || another) return "none";
      if (entry.enabled === false || !entry.actions.includes("select")) return "none";
      assertNotTheirsSince(ctx, call, window, asked.personSince);
      const answer = await select(window, entry.frame, call.signal);
      if (answer === "unsupported") return "none";
      // "unknown" too: it may have been chosen before the answer got lost.
      return answer === "selected_foreground" ? "sent_in_front" : "sent";
    }
    return "none";
  } finally {
    if (opened) await closeAgain(ctx, call, window, box);
  }
}

/** Also after an error or a stop; only while the list is still seen open. */
async function closeAgain(ctx: ServiceContext, call: Call, window: WindowInfo, box: Identified) {
  const signal = AbortSignal.timeout(CLOSE_LIMIT_MS);
  try {
    const seen = await lookAt(ctx, { ...call, signal }, window, box);
    if (seen?.entries.length)
      await ctx.driver.uiAction(window, seen.token, "press", undefined, signal);
  } catch {
    // What became of the step is known already, and that is what the caller has to hear.
  }
}
