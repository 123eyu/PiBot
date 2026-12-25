import type { Call, ServiceContext } from "../core/context.ts";
import { windowKey } from "../core/context.ts";
import type { WindowInfo } from "../core/types.ts";

/**
 * A step that may have opened the browser's calendar for a date field (`web-date.ts`), remembered for
 * a few seconds to explain an empty read of that window, never for anything the person has open.
 */

/** How long an empty read is put down to a calendar this run may have opened. */
const CALENDAR_MS = 10_000;
/**
 * How long after the step input still counts as its own. The system's idle clock may only know whole
 * seconds, which makes our own click look up to a second newer than it was.
 */
const OURS_MS = 1300;
const time = (ctx: ServiceContext) => ctx.now?.() ?? Date.now();

/**
 * A new step: what an earlier one may have opened only explains the reads this step makes before it
 * sends anything itself (`noteActing` ends that).
 */
export function startStep(ctx: ServiceContext, call: Call, escapes = false) {
  call.calendar = escapes ? undefined : ctx.calendarIn;
  ctx.calendarIn = undefined;
}

export const isEscape = (combo: readonly string[] | undefined) => {
  const [key, ...more] = combo ?? [];
  return !more.length && /^esc(?:ape)?$/i.test(key ?? "");
};

/**
 * Called right before a step goes out that may open a calendar after all. `sent` is called once it
 * went out, `notSent` takes the note back. `sure`: the step was aimed at the browser's own button, or its keys
 * at the field. Anything else may have opened something of the page, or loaded another one.
 */
export function noteCalendar(ctx: ServiceContext, call: Call, window: WindowInfo, sure: boolean) {
  const note = { window: windowKey(window), run: call.scope.runId, at: time(ctx), sure };
  ctx.calendarIn = note;
  return {
    sent() {
      note.at = time(ctx);
    },
    notSent() {
      if (ctx.calendarIn === note) ctx.calendarIn = undefined;
    },
  };
}

/**
 * What an empty read of this window is put down to; undefined when this run opened no calendar there
 * just now, or when the person has used mouse or keyboard since.
 */
export async function calendarOpen(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const note = ctx.calendarIn ?? call.calendar;
  if (!note || note.window !== windowKey(window) || note.run !== call.scope.runId) return undefined;
  if (time(ctx) - note.at > CALENDAR_MS) return undefined;
  const session = await ctx.driver.session(call.signal).catch(() => undefined);
  call.signal.throwIfAborted();
  if (session?.hidIdleSeconds === undefined) return undefined;
  ctx.activity.observe(call.scope.runId, session.hidIdleSeconds);
  if ((ctx.activity.lastUser(call.scope.runId) ?? 0) > note.at + OURS_MS) return undefined;
  return note.sure ? "web_calendar_open" : "web_calendar_maybe";
}
