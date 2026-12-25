import { type Call, noteActed, type ServiceContext } from "../core/context.ts";
import type { RawElement, Rect, WindowInfo } from "../core/types.ts";
import { offscreenDetail } from "../core/window-visibility.ts";
import { noteLookedAt } from "./command-window.ts";

/**
 * The operated window for the overlay: where it is, its id to stack the overlay on, and whether
 * it is out of sight (minimized, on another Space, hidden). Stacking on a window of another
 * Space silently does nothing and would leave the overlay over the person's app, so it hides.
 */
export function actedWindow(ctx: ServiceContext, window: WindowInfo) {
  const onScreen = ctx.driver.windowOnScreen?.bind(ctx.driver);
  return {
    window: window.bounds,
    windowId: window.id,
    ...(offscreenDetail(window) ? { hidden: true } : {}),
    ...(onScreen ? { visible: () => onScreen(window, AbortSignal.timeout(2_000)) } : {}),
  };
}

/** Sets the shown cursor on its way to an element while the step is still being checked. */
export function aimAt(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  frame: Rect | undefined,
) {
  if (frame)
    noteActed(ctx, call, {
      ...actedWindow(ctx, window),
      at: center(frame),
      kind: "click",
      aim: true,
    });
}

/**
 * A window the grant covers is being read: the glow goes there, and the cursor waits in it until
 * the first step. Costs no read of its own; without `read` only the glow shows.
 */
export function noteLooking(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  read?: { elements: RawElement[]; truncated: boolean },
) {
  if (call.signal.aborted) return;
  noteLookedAt(ctx, call, window);
  const rest = read && restingPlace(window.bounds, read);
  noteActed(ctx, call, {
    ...actedWindow(ctx, window),
    kind: "click",
    aim: true,
    ...(rest ? { rest } : {}),
  });
}

const center = (frame: Rect) => ({
  x: frame.x + frame.width / 2,
  y: frame.y + frame.height / 2,
});

/** These only hold other elements; anything else could look as if it were about to be clicked. */
const HOLDER =
  /^AX(?:Window|Group|SplitGroup|ScrollArea|Toolbar|Outline|Table|List|LayoutArea|WebArea|Unknown)$/;
/** The arrow around its tip, with some air. */
const ARROW = { left: 8, top: 6, width: 34, height: 32 };

/** The selected row, or a spot in the title area or the middle that holds nothing. */
function restingPlace(window: Rect, read: { elements: RawElement[]; truncated: boolean }) {
  const within = (at: { x: number; y: number }) =>
    at.x > window.x &&
    at.y > window.y &&
    at.x < window.x + window.width &&
    at.y < window.y + window.height;
  // A sidebar has a selected row as well; the list beside it is the wider one.
  const row = read.elements
    .flatMap((e) => (e.role === "AXRow" && e.selected && e.frame ? [e.frame] : []))
    .filter((frame) => within(center(frame)))
    .sort((a, b) => b.width - a.width)[0];
  if (row) return center(row);
  // What a cut-off read left out could be anywhere.
  if (read.truncated) return undefined;
  // A page can make any group clickable.
  const holds = (e: RawElement) =>
    HOLDER.test(e.role) && !e.actions.some((action) => /press|click|open|pick/i.test(action));
  const taken = read.elements.flatMap((e) => (e.frame && !holds(e) ? [e.frame] : []));
  const free = ({ x, y }: { x: number; y: number }) =>
    !taken.some(
      (f) =>
        f.x < x - ARROW.left + ARROW.width &&
        f.x + f.width > x - ARROW.left &&
        f.y < y - ARROW.top + ARROW.height &&
        f.y + f.height > y - ARROW.top,
    );
  return [window.y + 10, window.y + window.height / 2]
    .flatMap((y) =>
      [0.5, 0.35, 0.65, 0.2, 0.8].map((part) => ({ x: window.x + window.width * part, y })),
    )
    .find((at) => within(at) && free(at));
}
