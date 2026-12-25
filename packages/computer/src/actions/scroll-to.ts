import type { Call, ServiceContext } from "../core/context.ts";
import { ComputerError } from "../core/errors.ts";
import { NOTCH_LINES, type Rect, type WindowInfo } from "../core/types.ts";
import { inToolbar } from "./field-guard.ts";
import type { Identified } from "./reidentify.ts";

/** Wheel lines of the first step; what they moved tells how many the rest of the way takes. */
const PROBE = 5;
/** Wheel notches of one step; the driver takes no more. */
const MOST = 50;
const STEPS = 20;
/** How much longer than the last one a step may be: what a few lines moved is only a guess for many. */
const GROWTH = 10;
/** Smooth scrolling goes on after the wheel: a place counts once two reads agree on it. */
const READS = 5;
const PAUSE_MS = 70;
/** Steps to the middle for a row that is inside the window but not yet inside the list around it. */
const INTO_LIST = 3;
/** Room for a window's toolbar above the content and a status or scroll bar below it. */
const TOP = 96;
const BOTTOM = 24;

const middle = (frame: Rect) => frame.y + frame.height / 2;
/** The wheel was turned and the element is still not in view. */
const stuck = () =>
  new ComputerError("unsupported", "scroll_to_not_reached", undefined, undefined, undefined, {
    delivered: "yes",
    retry: "after_check",
  });

/**
 * Brings an element into view. The app itself is asked first where the driver can do that; it also
 * scrolls the lists around the element. Whatever the driver says, only a read of the window decides
 * whether the element is in view. Otherwise this turns the wheel over the element's own column, in
 * the background like any scroll, and reads where the element went; one that does not move sits in
 * another list, and the model is told so. "unverified": it is inside the window, but by the last read
 * something around it, such as its list, may hide it. Not refused: a page may draw an element
 * outside the one it belongs to.
 */
export async function scrollIntoView(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  target: Identified,
  locate: () => Promise<Identified | undefined>,
  /** Whether something around the element, such as a list, hides it, as of the last `locate`. */
  hidden: (now: Identified) => boolean,
): Promise<"confirmed" | "unverified"> {
  const { bounds } = window;
  const top = bounds.y + Math.min(TOP, bounds.height / 4);
  const bottom = bounds.y + bounds.height - BOTTOM;
  const center = (top + bottom) / 2;
  const seen = (frame: Rect) =>
    frame.height > bottom - top
      ? middle(frame) > top && middle(frame) < bottom
      : frame.y >= top && frame.y + frame.height <= bottom;
  let found = target;
  const place = async () => {
    const now = await locate();
    call.signal.throwIfAborted();
    if (!now?.facts.frame)
      throw new ComputerError("stale_element", "element_changed_read_ui_tree_again");
    found = now;
    return now.facts.frame;
  };
  const settled = async () => {
    let at = await place();
    for (let i = 1; i < READS; i++) {
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      const next = await place();
      if (Math.abs(next.y - at.y) < 1) return next;
      at = next;
    }
    return at;
  };
  if (!target.facts.frame) throw new ComputerError("unsupported", "scroll_to_use_pointer_scroll");
  if (inToolbar(target.facts)) return "confirmed";
  // The page may have moved since the read this element came from.
  let frame = await place();
  let asked = false;
  if (!seen(frame) || hidden(found)) {
    const revealed = await ctx.driver.scrollToElement?.(window, found.token, call.signal);
    call.signal.throwIfAborted();
    asked = !!revealed;
    if (revealed) frame = revealed.still ? await place() : await settled();
  }
  let perLine = 0;
  let last = PROBE;
  let intoList = 0;
  // The wheel turns what lies at the middle of the window, so a list this has turned shows its row
  // there. Stopping once the row is inside the window would leave it above or below the list.
  const between = () =>
    perLine > 0 &&
    hidden(found) &&
    Math.abs(middle(frame) - center) > perLine / 2 &&
    intoList++ < INTO_LIST;
  for (let i = 0; i < STEPS && (!seen(frame) || between()); i++) {
    const way = middle(frame) - center;
    // A coarse step stops short of the middle. What a list cannot take any more goes on to the
    // page around it, and a list that keeps only its visible rows loses a row that was passed.
    const far = perLine ? (Math.abs(way) - (bottom - top) / 4) / perLine : 0;
    const coarse = ctx.driver.platform === "darwin" && far > 4 * NOTCH_LINES;
    const wanted = coarse
      ? Math.floor(Math.min(far, last * GROWTH) / NOTCH_LINES)
      : perLine
        ? Math.max(1, Math.round(Math.abs(way) / perLine))
        : PROBE;
    const notches = Math.min(MOST, wanted);
    const lines = coarse ? notches * NOTCH_LINES : notches;
    const x = Math.min(
      Math.max(frame.x + frame.width / 2, bounds.x + 20),
      bounds.x + bounds.width - 20,
    );
    const started = performance.now();
    try {
      await ctx.driver.pointer(
        window,
        {
          kind: "scroll",
          at: { x, y: center },
          dx: 0,
          dy: way < 0 ? -notches : notches,
          ...(coarse ? { coarse } : {}),
          delivery: "auto",
          inject: (run) => ctx.activity.injecting(call.scope.runId, run),
        },
        call.signal,
      );
    } catch (error) {
      // Only a wheel step that needs the foreground is the model's to send: that asks the person.
      if (error instanceof ComputerError && error.code === "needs_foreground")
        throw i || asked
          ? stuck()
          : new ComputerError("unsupported", "scroll_to_use_pointer_scroll");
      throw error;
    } finally {
      if (call.treeTiming)
        call.treeTiming.wheelMs = (call.treeTiming.wheelMs ?? 0) + (performance.now() - started);
    }
    const next = await settled();
    const moved = (frame.y - next.y) * Math.sign(way);
    frame = next;
    if (seen(frame) && !hidden(found)) break;
    // The end of the page, or a list of its own that this wheel does not turn.
    if (moved < 1) {
      // A header that stays put while the page moves under it is in view all along.
      if (frame.y >= bounds.y && frame.y + frame.height <= bounds.y + bounds.height) break;
      throw stuck();
    }
    perLine = moved / lines;
    last = lines;
  }
  if (middle(frame) < bounds.y || middle(frame) > bounds.y + bounds.height) throw stuck();
  return hidden(found) ? "unverified" : "confirmed";
}
