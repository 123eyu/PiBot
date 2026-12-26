import { setTimeout } from "node:timers/promises";
import type { HostComputerParams } from "@pibot/protocol-base";
import {
  type Call,
  forgetRunningApps,
  forgetWindows,
  keysWindow,
  resolveApp,
  resolveWindow,
  type ServiceContext,
  usableWindows,
} from "../core/context.ts";
import { ComputerError, notDelivered } from "../core/errors.ts";
import { type AppInfo, isWindowLayer, type WindowInfo } from "../core/types.ts";
import { offscreenDetail } from "../core/window-visibility.ts";
import { isBlockedWindow } from "../guard/blocklist.ts";
import { meantWindow } from "./command-window.ts";

const ELSEWHERE = "window_on_other_space_or_full_screen";

/**
 * Bringing a window forward from another Space switches the person's desktop, or, when the app has
 * a window here as well, only brings the app forward and takes the keyboard. The permission for a
 * foreground step says neither, so on macOS such a step is refused before anything is activated.
 * The card that names the other desktop comes with its own reason and is carried out. A window
 * that is just opening is listed as being elsewhere for a moment, hence the further looks.
 */
async function assertOnThisSpace(
  ctx: ServiceContext,
  window: WindowInfo,
  pid: number,
  signal: AbortSignal,
) {
  if (ctx.driver.platform !== "darwin") return;
  let current: WindowInfo | undefined = window;
  for (let looks = 0; current && offscreenDetail(current) === ELSEWHERE; looks++) {
    if (looks === 3) throw notDelivered("window_not_found", ELSEWHERE);
    await setTimeout(150, undefined, { signal });
    current = (await ctx.driver.windows(pid, signal)).find((w) => w.id === window.id);
  }
}

/** Raise only an existing window of the granted app; never launch or switch to another app. */
export async function bringToFront(
  ctx: ServiceContext,
  call: Call,
  p: HostComputerParams["host.computer.bringToFront"],
  callerSignal?: AbortSignal,
) {
  // Resolving, raising and re-reading are several driver round trips; a slow Windows VM spent
  // 5.97 s on a success and timed out at 6 s on a window it had in fact restored. Later, under
  // load, the app lookup (~5 s) plus a cold PowerShell activation (~20 s) overran 15 s and left
  // the window restored but not in front. The user asked for this step, so it may take longer;
  // the driver's own activation script still stops at 30 s.
  const signal = AbortSignal.any([
    call.signal,
    AbortSignal.timeout(45_000),
    ...(callerSignal ? [callerSignal] : []),
  ]);
  const active = { ...call, signal };
  try {
    forgetRunningApps(ctx);
    const app = await resolveApp(ctx, active, p.app);
    forgetWindows(ctx, app.pid);
    if (p.reason === "asked") return await showAsked(ctx, active, app, p.window);
    let target = p.screenshotId ? p.window : await keysWindow(ctx, active, app, p.window, true);
    if (p.screenshotId) {
      const frame = ctx.frames.get(p.screenshotId, call.grantKey);
      const shown = frame?.kind === "display" ? frame.aimed : frame;
      if (shown?.pid !== app.pid || !shown.windowId)
        throw notDelivered("stale_screenshot", "take_a_new_screenshot");
      target = shown.windowId;
    }
    // A command that named no window was refused for one the call could not know.
    if (!target && p.reason === "foreground_step") target = meantWindow(ctx, active, app.pid);
    const window = await resolveWindow(ctx, active, app, target);
    if (target && (p.screenshotId || /^\d+$/.test(target)) && window.id !== target) {
      // A panel is brought forward with the window it hangs on; the id of one is still in the list.
      const panel = p.screenshotId
        ? undefined
        : (await usableWindows(ctx, active, app)).find((w) => w.id === target);
      if (panel?.pid !== window.pid) throw new ComputerError("window_not_found", "no_such_window");
    }
    if (!ctx.driver.bringToFront)
      throw new ComputerError("unsupported", "window_activation_unsupported");
    if ((await ctx.driver.session(signal)).locked) throw new ComputerError("screen_locked");
    signal.throwIfAborted();
    if (p.reason === "foreground_step") await assertOnThisSpace(ctx, window, app.pid, signal);
    // The pointer or keys step that follows borrows the foreground itself and gives it back, so
    // the person's app stays in front until the step really runs (and comes back after it).
    if (
      p.reason === "foreground_step" &&
      p.borrow &&
      (await ctx.driver.borrowsForeground?.(window, signal))
    )
      return { ok: true as const, window: window.id };
    // Counted from before that look: whoever does something during it keeps the focus.
    const start = performance.now();
    const earlier = await inFront(ctx, signal).catch(() => undefined);
    await ctx.driver.bringToFront(window, signal);
    // Spaces/Stage Manager animate. Re-read the exact window; a different front window is not success.
    // Polled every 50 ms up to the same ~2 s ceiling as before (10 x 200 ms): the driver now
    // answers as soon as it has asked for the window, so the condition usually holds at the
    // first or second look and a coarse poll only added waiting.
    let visible = false;
    const deadline = performance.now() + 2_000;
    for (;;) {
      signal.throwIfAborted();
      if ((await ctx.driver.session(signal)).locked) throw new ComputerError("screen_locked");
      const current = (await ctx.driver.windows(app.pid, signal)).find((w) => w.id === window.id);
      const front = await inFront(ctx, signal);
      visible = !!current && !offscreenDetail(current);
      const isFront =
        (front?.pid === app.pid ||
          (window.hostPid !== undefined && front?.pid === window.hostPid)) &&
        (p.reason !== "foreground_step" ||
          front?.windowId === undefined ||
          front.windowId === window.id);
      if (visible && isFront) return { ok: true as const, window: window.id };
      if (performance.now() >= deadline) break;
      await setTimeout(50, undefined, { signal });
    }
    await giveBack(ctx, earlier, app.pid, window.id, start, signal);
    if (p.reason === "foreground_step" && visible)
      throw notDelivered("target_moved", "target_app_not_frontmost");
    throw new ComputerError("window_not_found", "window_still_offscreen");
  } catch (error) {
    // Do not turn an unconfirmed driver shutdown into a normal timeout receipt.
    if (
      error instanceof ComputerError &&
      /drain_unconfirmed|client_retired/.test(error.detail ?? "")
    )
      throw error;
    if (call.signal.aborted || callerSignal?.aborted)
      throw new ComputerError("cancelled", "window_activation");
    if (signal.aborted) throw new ComputerError("timeout", "window_activation");
    throw error;
  } finally {
    forgetRunningApps(ctx);
    forgetWindows(ctx);
  }
}

/** Going to another desktop or a full-screen window is animated. */
const SWITCH_MS = 4_000;

/**
 * The person asked to see the app: its window may be anywhere, so their desktop may change. Without
 * a name any window of the app will do, and macOS itself knows which one was used last: two
 * full-screen windows look the same from here. Only what is really on top at the end counts.
 */
async function showAsked(ctx: ServiceContext, call: Call, app: AppInfo, named: string | undefined) {
  const { signal } = call;
  const window = await resolveWindow(ctx, call, app, await keysWindow(ctx, call, app, named, true));
  if (!ctx.driver.bringToFront)
    throw new ComputerError("unsupported", "window_activation_unsupported");
  if ((await ctx.driver.session(signal)).locked) throw new ComputerError("screen_locked");
  const away = offscreenDetail(window) === ELSEWHERE;
  const start = performance.now();
  const earlier = await inFront(ctx, signal).catch(() => undefined);
  signal.throwIfAborted();
  // An app that is active already does not make the system switch: then the window itself is raised.
  let byApp = away && named === undefined && !!ctx.driver.activateApp;
  if (byApp) await ctx.driver.activateApp?.(app.pid, signal);
  else await ctx.driver.bringToFront(window, signal);
  const deadline = start + (away ? SWITCH_MS : 2_000);
  let shown: WindowInfo | undefined;
  for (;;) {
    signal.throwIfAborted();
    if ((await ctx.driver.session(signal)).locked) throw new ComputerError("screen_locked");
    shown = await topWindow(ctx, app, signal);
    if (shown && (named === undefined || shown.id === window.id))
      return { ok: true as const, window: shown.id, title: shown.title.slice(0, 200) };
    if (performance.now() >= deadline) break;
    if (byApp && performance.now() - start > 1_500) {
      byApp = false;
      // Whoever has touched the keyboard or the mouse since the first try keeps the focus, and an
      // input clock that can't be read counts as touched. The first try may still get there.
      if (await untouchedSince(ctx, start, signal)) await ctx.driver.bringToFront(window, signal);
    }
    await setTimeout(50, undefined, { signal });
  }
  const left = (await ctx.driver.windows(app.pid, signal)).find((w) => w.id === window.id);
  const state = left && offscreenDetail(left);
  await giveBack(ctx, earlier, app.pid, window.id, start, signal);
  throw new ComputerError(
    "window_not_found",
    shown
      ? "another_window_in_front"
      : state === ELSEWHERE
        ? "desktop_not_switched"
        : (state ?? "window_still_offscreen"),
    undefined,
    undefined,
    shown ? { windows: [{ id: shown.id, title: shown.title.slice(0, 200) }] } : undefined,
  );
}

/** The app's own window on top of its others, while the app is in front; else undefined. */
async function topWindow(ctx: ServiceContext, app: AppInfo, signal: AbortSignal) {
  const front = await inFront(ctx, signal);
  const own = (await ctx.driver.windows(app.pid, signal)).filter(
    // Not the strips and bubbles an app keeps as windows of their own.
    (w) =>
      isWindowLayer(w) && !offscreenDetail(w) && w.bounds.width >= 120 && w.bounds.height >= 80,
  );
  if (!front || !own.some((w) => front.pid === w.pid || front.pid === w.hostPid)) return undefined;
  const titled = own.some((w) => w.title) ? own.filter((w) => w.title) : own;
  if (front.windowId !== undefined) return titled.find((w) => w.id === front.windowId);
  const order = (await ctx.driver.onScreenWindows(signal)).map((w) => w.id);
  return titled
    .filter((w) => order.includes(w.id) && !isBlockedWindow(app, w))
    .sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id))[0];
}

/** What is in front: the app, and the window itself where the driver knows it. */
type Front = { pid: number; windowId?: string };

async function inFront(ctx: ServiceContext, signal: AbortSignal): Promise<Front | undefined> {
  if (ctx.driver.frontWindow) return ctx.driver.frontWindow(signal);
  const app = await ctx.driver.frontmostApp(signal);
  return app ? { pid: app.pid } : undefined;
}

/** Nobody has used the keyboard or the mouse since then. A clock that can't be read says no. */
async function untouchedSince(ctx: ServiceContext, start: number, signal: AbortSignal) {
  const person = await ctx.driver.session(signal).catch(() => undefined);
  signal.throwIfAborted();
  return !!person && !person.locked && person.hidIdleSeconds * 1000 >= performance.now() - start;
}

/**
 * The window did not come forward, but its app may have: the app that was in front goes back there,
 * so a step that did nothing leaves the screen as it was. Not when somebody has switched since, or
 * has done anything at all: then the focus is theirs.
 */
async function giveBack(
  ctx: ServiceContext,
  earlier: Front | undefined,
  asked: number,
  wanted: string,
  start: number,
  signal: AbortSignal,
) {
  if (
    !earlier ||
    (earlier.windowId === undefined ? earlier.pid === asked : earlier.windowId === wanted)
  )
    return;
  try {
    const top = (await ctx.driver.windows(earlier.pid, signal)).find(
      (w) => (earlier.windowId === undefined || w.id === earlier.windowId) && !offscreenDetail(w),
    );
    if (!top) return;
    const now = await inFront(ctx, signal);
    if (now?.pid !== asked || (now.windowId !== undefined && now.windowId === earlier.windowId))
      return;
    if (await untouchedSince(ctx, start, signal)) await ctx.driver.bringToFront?.(top, signal);
  } catch {
    signal.throwIfAborted();
  }
}
