import { type Call, type ServiceContext, windowKey } from "../core/context.ts";
import { ComputerError, notDelivered } from "../core/errors.ts";
import type { PasteField, WindowInfo } from "../core/types.ts";
import { normalizedKeys } from "../guard/foreground.ts";

/**
 * A background paste the driver refused before it pressed anything goes out once more in the
 * foreground, into the same field and over the same text. One that was pressed is never repeated,
 * even when nothing shows: an app can go on answering with the old text while the paste is still
 * waiting, and a text pasted twice is worse than one that has to be looked for.
 */

/** The person counts as active this long after their last input, as for every foreground step. */
const IDLE_SECONDS = 3;

const isPaste = (combo: readonly string[] | undefined) =>
  normalizedKeys(combo ?? [])
    .sort()
    .join("+") === "cmd+v";

const read = (ctx: ServiceContext, call: Call, window: WindowInfo) =>
  Promise.resolve(ctx.driver.pasteField?.(window, call.signal)).catch(() => {
    call.signal.throwIfAborted();
    return null;
  });

/** The same field, holding the same, with the same clipboard. */
const untouched = (was: PasteField, now: PasteField) =>
  was.role === now.role &&
  was.value === now.value &&
  was.start === now.start &&
  was.length === now.length &&
  was.clipboard === now.clipboard &&
  (["x", "y", "width", "height"] as const).every(
    (side) => Math.abs(was.frame[side] - now.frame[side]) <= 2,
  );

/** The app is behind and nobody is at the keyboard: then a foreground step takes nothing away. */
async function nobodyAround(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const front = await ctx.driver.frontmostApp(call.signal).catch(() => null);
  call.signal.throwIfAborted();
  if (!front || front.pid === window.pid || front.pid === window.hostPid) return false;
  const session = await ctx.driver.session(call.signal).catch(() => null);
  call.signal.throwIfAborted();
  return (
    !!session &&
    !session.locked &&
    ctx.activity.observe(call.scope.runId, session.hidIdleSeconds) >= IDLE_SECONDS
  );
}

/**
 * Called before the keys go out; the answer is called with a refusal that says nothing was sent.
 * It throws another refusal where the foreground is not to be tried.
 */
export async function watchPaste(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  keys: { combo?: readonly string[] | undefined; text?: string | undefined; delivery: string },
): Promise<((error: unknown) => Promise<void>) | undefined> {
  const refused = ctx.refusedPaste;
  ctx.refusedPaste = undefined;
  if (keys.text !== undefined || !isPaste(keys.combo) || !ctx.driver.pasteField) return undefined;
  const mine = refused?.grantKey === call.grantKey ? refused : undefined;
  if (keys.delivery === "foreground" && !mine) return undefined;
  const was = await read(ctx, call, window);
  if (keys.delivery === "foreground") {
    // Getting to the foreground can take a while, and the person may have been here meanwhile.
    if (mine?.window !== windowKey(window) || !was || !untouched(mine.field, was))
      throw notDelivered("target_moved", "paste_field_changed");
    return undefined;
  }
  return async (error) => {
    // For any other refusal the person decides about the foreground, and their yes is enough.
    if (
      !(error instanceof ComputerError) ||
      error.code !== "needs_foreground" ||
      error.detail !== "window_not_key"
    )
      return;
    if (!was || !(await nobodyAround(ctx, call, window)))
      throw notDelivered("unsupported", "paste_not_sent", error.diagnostic);
    ctx.refusedPaste = { grantKey: call.grantKey, window: windowKey(window), field: was };
  };
}
