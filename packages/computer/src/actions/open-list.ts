import { setTimeout as sleep } from "node:timers/promises";
import type { Call, ServiceContext } from "../core/context.ts";
import { ComputerError, deliveryUnknown, notDelivered } from "../core/errors.ts";
import type { RawElement, Rect, WindowInfo } from "../core/types.ts";
import { type Identified, verifyAtActionTime } from "./reidentify.ts";
import { near } from "./secure-input.ts";
import type { ElementFacts } from "./tree.ts";

/**
 * Lists the bot opened from a popup button: choosing in them by keys, and closing them again.
 *
 * Typing an option's title let the page pick another one ("Row 47" chose "Row 2"), and the page
 * acted on it. In the open list every move only highlights, and the tree names the highlighted
 * option, so return goes out for exactly the option asked for or not at all.
 *
 * A list left open swallows the next keys and hides what is under it. It is closed with escape,
 * which would close a dialog or stop a page if the list were gone, so it goes only to a list that
 * was seen open just before and is the one the bot opened.
 */
export interface OpenList {
  runId: string;
  botId: string;
  window: WindowInfo;
  popup: ElementFacts;
  /** Its options at the time it opened. A page may change them while it is open. */
  options: string;
  /** Where the popup button is, when the system named it as the focused control. */
  at?: Rect;
}

interface Option {
  label: string;
  enabled: boolean;
  highlighted: boolean;
}

const POPUP = /^AX(?:PopUpButton|MenuButton)$/;
export const opensList = (facts: ElementFacts) => POPUP.test(facts.role);

/** A page's list hangs off the window itself: a shallow read finds it without reading the page. */
const SHALLOW = { maxNodes: 400, maxDepth: 6 };
const DEEP = { maxNodes: 4000, maxDepth: 64 };
const POLL_MS = 40;
const OPENS_MS = 1000;
const MOVES_MS = 400;
const CLOSES_MS = 500;
/** Longer bursts could not be stopped in time when the person takes over. */
const BURST = 20;
const MAX_MOVES = 60;
/** From this far on, home or end is tried first. */
const JUMP_FROM = 20;
const CLOSE_LIMIT_MS = 2500;
const PERSON_IDLE_MS = 1000;
const CHOICES = 40;

const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();
/** The same option, spaces aside. Case counts: a list can hold both spellings. */
export const sameChoice = (a: string, b: string) => squeeze(a) === squeeze(b);

const signature = (options: Option[]) =>
  JSON.stringify(options.map((option) => [option.label, option.enabled]));

/** The popup button that has the focus, as it does while its list is open. */
async function focusedPopup(ctx: ServiceContext, window: WindowInfo, signal: AbortSignal) {
  const focus = await ctx.driver.focusedInput?.(window.pid, signal).catch(() => null);
  return focus && POPUP.test(focus.role) ? focus.frame : undefined;
}

/**
 * Whether the open list is the one on the button the bot pressed. The button decides, since the
 * page can change the options; without its place, only the same options do.
 */
async function sameList(
  ctx: ServiceContext,
  list: OpenList,
  options: Option[],
  signal: AbortSignal,
) {
  const on = list.at && (await focusedPopup(ctx, list.window, signal));
  if (list.at && on) return near(list.at, on);
  return signature(options) === list.options;
}

/** The options of the open list, or undefined when none is open. */
export function optionsIn(elements: RawElement[]): Option[] | undefined {
  const byIndex = new Map(elements.map((e) => [e.index, e]));
  const inMenuBar = (e: RawElement) => {
    for (let at: RawElement | undefined = e; at; ) {
      if (/^AXMenuBar/.test(at.role)) return true;
      at = at.parentIndex === undefined ? undefined : byIndex.get(at.parentIndex);
    }
    return false;
  };
  const menus = elements.filter((e) => e.role === "AXMenu" && !inMenuBar(e));
  // Two at once are a submenu or something else that the keys below are not made for.
  const [menu] = menus;
  if (!menu || menus.length > 1) return undefined;
  return elements
    .filter((e) => e.parentIndex === menu.index)
    .map((e) => ({
      label: e.label ?? "",
      enabled: e.enabled !== false,
      highlighted: !!e.selected,
    }));
}

/** `cut`: the read ended before the list did, so an option may be missing from it. */
async function lookFor(
  ctx: ServiceContext,
  window: WindowInfo,
  signal: AbortSignal,
  deep: boolean,
): Promise<{ options: Option[]; cut: boolean } | undefined> {
  for (const limits of deep ? [SHALLOW, DEEP] : [SHALLOW]) {
    const { elements } = await ctx.driver.readTree(window, limits, signal);
    const options = optionsIn(elements);
    const cut = elements.length >= limits.maxNodes;
    if (options && (!cut || limits === DEEP)) return { options, cut };
    if (options) deep = true;
  }
  return undefined;
}

const runKey = (scope: { botId: string; runId: string }) => `${scope.botId}\u0000${scope.runId}`;

/** Whether a list is open now, for a step that must not take the person's for its own. */
export const listOpen = async (ctx: ServiceContext, call: Call, window: WindowInfo) =>
  !!(await lookFor(ctx, window, call.signal, true));

/** After a press on a popup button with no list open before: remembers the list it opened. */
export async function noteList(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  popup: ElementFacts,
): Promise<OpenList | undefined> {
  const since = performance.now();
  for (;;) {
    const waited = performance.now() - since;
    const seen = await lookFor(ctx, window, call.signal, waited > OPENS_MS / 2);
    if (seen?.options.length) {
      const on = await focusedPopup(ctx, window, call.signal);
      const list: OpenList = {
        ...(on && popup.frame && near(on, popup.frame) ? { at: on } : {}),
        runId: call.scope.runId,
        botId: call.scope.botId,
        window,
        popup,
        options: signature(seen.options),
      };
      ctx.openLists ??= new Map();
      ctx.openLists.set(runKey(call.scope), list);
      return list;
    }
    if (waited > OPENS_MS) return undefined;
    await sleep(POLL_MS, undefined, { signal: call.signal });
  }
}

/**
 * An app busy with the list it just opened may not answer the press in time, or answers it with an
 * error. Looking for the list is safe then; pressing again could choose something or close it.
 */
const mayHaveOpened = (error: unknown) =>
  error instanceof ComputerError &&
  error.disposition?.delivered === "unknown" &&
  /^(?:action_reported_error_may_have_worked|app_not_responding_ax_cannot_complete|element_attribute_unsupported)$/.test(
    error.detail ?? "",
  );

/** `noteList` after a press that failed; undefined also when the window cannot be read. */
export async function noteListAfter(
  error: unknown,
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  popup: ElementFacts,
): Promise<OpenList | undefined> {
  if (!mayHaveOpened(error)) return undefined;
  const list = await noteList(ctx, call, window, popup).catch(() => undefined);
  call.signal.throwIfAborted();
  return list;
}

const press = (ctx: ServiceContext, window: WindowInfo, key: string, signal: AbortSignal, n = 1) =>
  ctx.driver.keys(
    window,
    { combo: [key], ...(n > 1 ? { repeat: n } : {}), delivery: "auto" },
    signal,
  );

/** Whether the person has let go of keyboard and mouse; waits for it only briefly. */
async function personIdle(ctx: ServiceContext, runId: string, signal: AbortSignal) {
  const until = performance.now() + PERSON_IDLE_MS + 200;
  for (;;) {
    const state = await ctx.driver.session(signal);
    if (state.locked) return false;
    const left = PERSON_IDLE_MS - ctx.activity.observe(runId, state.hidIdleSeconds) * 1000;
    if (left <= 0) return true;
    if (performance.now() + left > until) return false;
    await sleep(left + 20, undefined, { signal });
  }
}

export type ListClosed = "none" | "closed" | "gone" | "left";

/**
 * Closes the list this run opened, if it is still open and still the same one. Has its own time
 * limit, since it also runs after the run was stopped. `left`: it stayed open, because the person
 * is at the computer or the list did not react.
 */
export async function closeList(
  ctx: ServiceContext,
  scope: { botId: string; runId: string },
): Promise<ListClosed> {
  const key = runKey(scope);
  const list = ctx.openLists?.get(key);
  if (!list) return "none";
  const signal = AbortSignal.timeout(CLOSE_LIMIT_MS);
  const forget = () => {
    if (ctx.openLists?.get(key) === list) ctx.openLists.delete(key);
  };
  const open = async () => {
    const seen = await lookFor(ctx, list.window, signal, true);
    return !!seen && (await sameList(ctx, list, seen.options, signal));
  };
  try {
    if (!(await open())) {
      forget();
      return "gone";
    }
    if (!(await personIdle(ctx, scope.runId, signal))) return "left";
    // The wait above can have been long enough for the person to close it.
    if (!(await open())) {
      forget();
      return "gone";
    }
    await press(ctx, list.window, "escape", signal);
    const since = performance.now();
    while (await open()) {
      if (performance.now() - since > CLOSES_MS) return "left";
      await sleep(POLL_MS, undefined, { signal });
    }
    forget();
    return "closed";
  } catch (error) {
    if (error instanceof ComputerError && error.code === "window_not_found") {
      forget();
      return "gone";
    }
    return "left";
  }
}

export const forgetList = (ctx: ServiceContext, scope: { botId: string; runId: string }) =>
  void ctx.openLists?.delete(runKey(scope));

/** The runs with an open list that `by` speaks of. */
export function runsWithList(
  ctx: ServiceContext,
  by?: { runId: string } | { botId: string },
): { botId: string; runId: string }[] {
  return [...(ctx.openLists?.values() ?? [])].filter(
    (list) => !by || ("runId" in by ? list.runId === by.runId : list.botId === by.botId),
  );
}

/** Options that share a word with the one asked for come first: only some of a long list fit. */
function namesOf(options: Option[], wanted: string) {
  const words = squeeze(wanted).toLowerCase().split(" ").filter(Boolean);
  const alike = (label: string) => words.some((word) => label.toLowerCase().includes(word));
  const labels = [
    ...new Set(options.filter((o) => o.enabled && o.label.trim()).map((o) => squeeze(o.label))),
  ];
  return [...labels.filter(alike), ...labels.filter((label) => !alike(label))].slice(0, CHOICES);
}

/**
 * Opens the popup's list, moves to the option and presses return on it. Resolves once return has
 * gone out; what the popup holds then is read by the caller. Everything that fails before that
 * chose nothing, and the list is closed again.
 */
export async function chooseInList(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  popup: Identified,
  wanted: string,
  before: {
    /** A list was open in the read this step was checked against; undefined when that was cut. */
    open: boolean | undefined;
    known: Map<string, ElementFacts>;
    /** The popup's token from a read taken now. */
    refresh(): Promise<string>;
  },
): Promise<void> {
  const { signal } = call;
  let token = popup.token;
  let open = before.open;
  if (open === undefined) {
    open = !!(await lookFor(ctx, window, signal, false));
    token = await before.refresh();
  }
  let list = ctx.openLists?.get(runKey(call.scope));
  const ownPopup =
    !!list &&
    list.window.id === window.id &&
    verifyAtActionTime(list.popup, before.known)?.token === popup.token;
  if (list && !(open && ownPopup)) {
    if ((await closeList(ctx, call.scope)) === "left")
      throw notDelivered("unsupported", "list_still_open");
    token = await before.refresh();
    list = undefined;
  } else if (open) {
    const seen = await lookFor(ctx, window, signal, true);
    if (!list || !seen || !(await sameList(ctx, list, seen.options, signal)))
      throw notDelivered("unsupported", "list_open_not_ours");
  }
  if (!list) {
    await ctx.driver.readyForList?.(window, signal);
    try {
      await ctx.driver.uiAction(window, token, "press", undefined, signal);
      list = await noteList(ctx, call, window, popup.facts);
    } catch (error) {
      list = await noteListAfter(error, ctx, call, window, popup.facts);
      if (!list) throw error;
    }
    // Opening it chooses nothing, but it may still come up late.
    if (!list) throw deliveryUnknown("unsupported", "list_did_not_open");
  }
  const own = list;
  let sent = false;
  try {
    const first = await lookFor(ctx, window, signal, true);
    if (!first) throw notDelivered("unsupported", "list_changed");
    const { options, cut } = first;
    // The place found below only holds for these options.
    const planned = signature(options);
    const read = async () => {
      const seen = await lookFor(ctx, window, signal, true);
      if (!seen || signature(seen.options) !== planned)
        throw notDelivered("unsupported", "list_changed");
      return seen;
    };
    const matches = options.flatMap((o, i) => (sameChoice(o.label, wanted) ? [i] : []));
    const usable = matches.filter((i) => options[i]?.enabled);
    const refuse = (detail: string) =>
      new ComputerError("unsupported", detail, undefined, namesOf(options, wanted), undefined, {
        delivered: "no",
        retry: "safe",
      });
    // An option further down could have the same text.
    if (cut) throw notDelivered("unsupported", "list_too_long");
    if (!matches.length) throw refuse("option_not_in_list");
    if (!usable.length) throw refuse("option_disabled");
    // Nothing in the text says which of them is meant, and the page may treat them differently.
    if (usable.length > 1) throw refuse("option_twice_in_list");
    const [target = 0] = usable;
    const lit = (seen: Option[]) => seen.findIndex((o) => o.highlighted);
    let at = lit(options);
    /** Where the highlight is once it has moved and two reads agree. No key is sent meanwhile. */
    const settled = async (was: number) => {
      const since = performance.now();
      let last = was;
      for (;;) {
        const now = lit((await read()).options);
        if (now === target || (now !== was && now === last)) return now;
        if (performance.now() - since > MOVES_MS) return now;
        last = now;
        await sleep(POLL_MS, undefined, { signal });
      }
    };
    const jumps = new Set(["home", "end"]);
    let still = 0;
    /** A burst ended somewhere else than counted: this app's arrows skip entries. */
    let single = false;
    for (let moves = 0; at !== target; moves++) {
      // Arrow keys stop on separators and disabled options too in Safari; other apps may skip
      // them, and then a long burst runs past the end and starts over. The count is only a guess
      // at the way, the highlight read back decides.
      if (moves >= MAX_MOVES || still >= 2)
        throw notDelivered("unsupported", "highlight_not_moving");
      const way = Math.abs(target - at);
      const end = target < options.length / 2 ? "home" : "end";
      const rest = end === "home" ? target : options.length - 1 - target;
      const jump = at >= 0 && way >= JUMP_FROM && rest < way && jumps.delete(end);
      const n = at < 0 || single ? 1 : Math.min(BURST, way);
      if (jump) await press(ctx, window, end, signal);
      else await press(ctx, window, target > at ? "down" : "up", signal, n);
      const now = await settled(at);
      still = now === at && !jump && n === 1 ? still + 1 : 0;
      if (!jump && n > 1 && now !== at + (target > at ? n : -n)) single = true;
      at = now;
    }
    // Once more right before it counts: the pointer passing over the list moves the highlight.
    const last = (await read()).options;
    const [only, ...others] = last.filter((o) => o.highlighted);
    if (!only || others.length || lit(last) !== target || !sameChoice(only.label, wanted))
      throw notDelivered("unsupported", "highlight_moved_away");
    signal.throwIfAborted();
    sent = true;
    await press(ctx, window, "return", signal);
    const since = performance.now();
    while (performance.now() - since < CLOSES_MS) {
      const seen = await lookFor(ctx, window, signal, false);
      if (!seen) {
        if (ctx.openLists?.get(runKey(call.scope)) === own)
          ctx.openLists.delete(runKey(call.scope));
        return;
      }
      await sleep(POLL_MS, undefined, { signal });
    }
  } catch (error) {
    // A stopped run closes it on its way out, in `revoke`.
    if (!sent && !signal.aborted) await closeList(ctx, call.scope);
    throw error;
  }
}
