import { setTimeout as sleep } from "node:timers/promises";
import type { Call, ServiceContext } from "../core/context.ts";
import type { WindowInfo } from "../core/types.ts";
import type { ElementFacts } from "./tree.ts";

/** A folder opened from Finder's sidebar showed 0.6 to 1.2 s after the click. */
const SHOWS_MS = 1500;
const POLL_MS = 100;

/**
 * Whether this is a row of a sidebar, where choosing an entry goes there. Selecting such a row
 * through accessibility only marks it; a click does what a person's click does. The system names
 * a sidebar and a list of files alike, so it is told by its form: one column and no header.
 */
export async function inSourceList(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
): Promise<boolean> {
  if (!ctx.driver.sourceListAt || !facts.frame) return false;
  // What can be pressed is pressed: a button in a row, or the triangle that opens a group.
  if (facts.actions.includes("AXPress") || !/^AX(?:Row|Cell|StaticText|Image)$/.test(facts.role))
    return false;
  const { x, y, width, height } = facts.frame;
  const found = await ctx.driver
    .sourceListAt(window, { x: x + width / 2, y: y + height / 2 }, call.signal)
    .catch(() => false);
  call.signal.throwIfAborted();
  return found;
}

/** Whether the window shows something else than before within the time such a list needs. */
export async function goesThere(call: Call, changed: () => Promise<boolean>): Promise<boolean> {
  const until = Date.now() + SHOWS_MS;
  do {
    await sleep(POLL_MS, undefined, { signal: call.signal });
    if (await changed()) return true;
  } while (Date.now() < until);
  return false;
}
