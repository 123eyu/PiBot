import { setTimeout as sleep } from "node:timers/promises";
import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { ComputerError } from "../core/errors.ts";
import type { AppInfo, WindowInfo } from "../core/types.ts";
import { afterKeys } from "./late-read.ts";
import { sameChoice } from "./open-list.ts";
import { type Identified, verifyAtActionTime } from "./reidentify.ts";
import { DEFAULT_TREE_LIMITS, readWindow } from "./tree-read.ts";

type Effect = "confirmed" | "unverified";

/**
 * Values the driver sets in one call where the app ignores a plain value write. Each re-reads
 * the element by identity (tokens change with every read) and reports "confirmed" only when the
 * value read back is the one asked for.
 */

/** The element's current token and value, from a fresh read. */
export async function readBack(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  element: Identified,
): Promise<{ token: string; value: string | undefined; unread: boolean; thumb: boolean }> {
  const snapshot = ctx.elements.get(windowKey(window));
  // A fresh scan: a reused one withholds values, and the value is the whole point here.
  const fresh = await readWindow(
    ctx,
    call,
    window,
    snapshot?.limits ?? DEFAULT_TREE_LIMITS,
    undefined,
    {
      freshScan: true,
    },
  );
  const now = verifyAtActionTime(element.facts, fresh.mapped.facts);
  // Input already went in: the model must look, not repeat.
  if (!now)
    throw new ComputerError(
      "stale_element",
      "element_changed_read_ui_tree_again",
      undefined,
      undefined,
      undefined,
      { delivered: "yes", retry: "unsafe" },
    );
  const raw = fresh.raw.elements.find((e) => e.token === now.token);
  return {
    token: now.token,
    value: raw?.value ?? raw?.valueDescription,
    unread: raw?.valueUnread === true,
    thumb:
      !!raw &&
      fresh.raw.elements.some((e) => e.parentIndex === raw.index && e.role === "AXValueIndicator"),
  };
}

const number = (value: string | undefined) => {
  const n = Number.parseFloat((value ?? "").replace(/[^\d.+-]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

// More presses than any range input needs; bounds a slider that ignores its keys.
const MAX_SLIDER_PRESSES = 200;
// From this many arrow presses on, a page key is tried first. A page is a tenth of the range, so
// only a slider of more than 200 steps can be taken past a target this far away.
const PAGE_FROM_PRESSES = 20;
const MAX_SLIDER_PAGES = 10;

export interface SliderTrack {
  /** The value at the last read. */
  at?: number;
  /** Keys went in, so the slider may have moved whatever happened afterwards. */
  pressed?: boolean;
}

/**
 * A slider set to a number. Safari's range inputs accept an AXValue write without moving
 * (B5: "sent", value unchanged), and the model then nudged the slider one key per turn, twelve
 * turns for two sliders. Here the value write is tried first; if it did not take, one arrow press
 * measures the step and the rest of the distance is pressed in one go, then checked once more.
 *
 * A long way goes by page keys first (`pages`: the app's web pages are WebKit's). Each press costs
 * about 24 ms, so 50 arrows made up 1.2 of the 1.4 s one slider took (B5). Only a page's own
 * <input type=range> gets them: it always takes the key, while a script-made slider or an AppKit
 * one may leave it to the page, which would then scroll. WebKit gives only the former a thumb
 * (AXValueIndicator) inside a web area.
 */
export async function sliderTo(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  element: Identified,
  target: number,
  pages = false,
  /** Filled while it runs, so that a step that stops half way still says where the slider is. */
  track: SliderTrack = {},
): Promise<Effect> {
  let now: Awaited<ReturnType<typeof readBack>> = {
    token: element.token,
    value: undefined,
    unread: false,
    thumb: false,
  };
  const read = async () => {
    now = await readBack(ctx, call, window, element);
    const at = number(now.value);
    if (at !== undefined) track.at = at;
    return at;
  };
  await ctx.driver.uiAction(window, element.token, "setValue", String(target), call.signal);
  let value = await read();
  if (value === undefined) return "unverified";
  if (value === target) return "confirmed";
  const press = async (
    key: "right" | "left" | "pageup" | "pagedown",
    repeat: number,
    was: number,
    by?: number,
  ) => {
    track.pressed = true;
    await ctx.driver.keys(
      window,
      { elementToken: now.token, combo: [key], repeat, delivery: "auto" },
      call.signal,
    );
    const up = key === "right" || key === "pageup";
    const aim = by === undefined ? undefined : was + (up ? by : -by) * repeat;
    return afterKeys(read, (seen) => seen, { was, aim, once: repeat === 1 }, call.signal);
  };
  const first = await press(value < target ? "right" : "left", 1, value);
  if (first === undefined) return "unverified";
  const step = Math.abs(first - value);
  // The slider did not move for its arrow key: leave it to the model's other routes.
  if (step === 0) return "unverified";
  value = first;
  if (
    pages &&
    now.thumb &&
    element.facts.chain?.some((ancestor) => ancestor.startsWith("AXWebArea")) &&
    Math.abs(target - value) / step >= PAGE_FROM_PRESSES
  ) {
    const up = target > value;
    const key = up ? "pageup" : "pagedown";
    const paged = await press(key, 1, value);
    if (paged === undefined) return "unverified";
    const page = up ? paged - value : value - paged;
    value = paged;
    // Whole pages that still end before the target; the arrows below do the rest.
    const left = up ? target - value : value - target;
    const more = page > 0 ? Math.min(MAX_SLIDER_PAGES, Math.floor(left / page)) : 0;
    if (more > 0) {
      const moved = await press(key, more, value, page);
      if (moved === undefined) return "unverified";
      value = moved;
    }
  }
  for (let round = 0; round < 2 && value !== target; round++) {
    const presses = Math.min(MAX_SLIDER_PRESSES, Math.round(Math.abs(target - value) / step));
    if (presses === 0) break;
    const moved = await press(
      value < target ? "right" : "left",
      Math.min(50, presses),
      value,
      step,
    );
    if (moved === undefined) return "unverified";
    if (moved === value) break;
    value = moved;
  }
  // Only the value asked for (give or take float noise): a slider that has no such stop is at the
  // nearest one, and the caller says which.
  return Math.abs(value - target) <= step / 1000 ? "confirmed" : "unverified";
}

const WEBKIT_BROWSERS = new Set(["com.apple.safari", "com.apple.safaritechnologypreview"]);

/** Whether the app's web pages are WebKit's, whose <select> Cua sets through Apple Events. */
export function isWebKitBrowser(app: AppInfo) {
  return WEBKIT_BROWSERS.has(app.id.toLowerCase());
}

/** How long a list may take to show the option asked for, and a restless one to settle. */
const CHOICE_MS = 400;
const CHOICE_LIMIT_MS = 1500;
const CHOICE_POLL_MS = 60;

/**
 * What a choice in a list led to, once two reads in a row agree. Only the option asked for is
 * "confirmed"; another one is named (`now`), because the page has already acted on it.
 */
export async function checkChoice(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  element: Identified,
  before: string | undefined,
  wanted: string,
): Promise<{ effect: Effect; now?: string }> {
  const since = performance.now();
  let last: string | undefined;
  for (;;) {
    let now: string | undefined;
    try {
      now = (await readBack(ctx, call, window, element)).value;
    } catch (error) {
      call.signal.throwIfAborted();
      if (!(error instanceof ComputerError) || error.code !== "stale_element")
        return { effect: "unverified" };
      // The list is gone: the page loaded anew or sent the form because of the choice.
      throw new ComputerError(
        "stale_element",
        "page_changed_after_choice",
        undefined,
        undefined,
        undefined,
        { delivered: "yes", retry: "unsafe" },
      );
    }
    if (now === undefined) return { effect: "unverified" };
    const waited = performance.now() - since;
    const steady = now === last;
    if (steady && sameChoice(now, wanted)) return { effect: "confirmed" };
    if ((steady && waited >= CHOICE_MS) || waited >= CHOICE_LIMIT_MS) {
      if (before === undefined || !sameChoice(now, before)) return { effect: "unverified", now };
      throw new ComputerError(
        "unsupported",
        "choice_not_changed",
        undefined,
        undefined,
        undefined,
        { delivered: "unknown", retry: "after_check" },
      );
    }
    last = now;
    await sleep(CHOICE_POLL_MS, undefined, { signal: call.signal });
  }
}
