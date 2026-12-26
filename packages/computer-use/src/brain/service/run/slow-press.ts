import { setTimeout as sleep } from "node:timers/promises";
import type { ComputerRunContext } from "@pibot/brain/kit";

/** A press nobody has seen an effect of yet, per run. */
interface QuietPress {
  app: string;
  id: string;
  what: string;
  window?: string;
  at: number;
  lines: string[];
}
const quiet = new WeakMap<object, QuietPress>();

/** How long after a press without a visible effect the same press is held back. */
export const SLOW_APP_MS = 6_000;
const POLL_MS = 400;

type Press = Pick<QuietPress, "app" | "id" | "what" | "window">;
/** A button of that name in another window of the app is another button. */
const same = (a: QuietPress, now: Press) =>
  a.app === now.app.toLowerCase() &&
  (a.id === now.id ||
    (now.what !== "" &&
      a.what === now.what &&
      (a.window ?? now.window) === (now.window ?? a.window)));

/**
 * A slow app shows nothing for seconds after a press, and pressing again then sends the message or
 * places the order twice. The same press right after one with no visible effect waits until the
 * window had time to react, and is not sent at all once the window did.
 */
export async function holdRepeat(
  context: ComputerRunContext,
  press: Press,
  look: () => Promise<string[] | undefined>,
  signal: AbortSignal,
  halted: () => boolean,
): Promise<"send" | "changed" | "halted"> {
  const last = quiet.get(context);
  if (!last || !same(last, press)) return "send";
  for (;;) {
    if (halted()) return "halted";
    const now = await look();
    if (now && now.join("\n") !== last.lines.join("\n")) {
      quiet.delete(context);
      return "changed";
    }
    if (performance.now() - last.at >= SLOW_APP_MS) return "send";
    await sleep(POLL_MS, undefined, { signal });
  }
}

/** After a press: remembers it while its window looks as before, forgets it once it reacted. */
export function notePress(
  context: ComputerRunContext,
  press: Press & { at: number },
  before: string[] | undefined,
  after: string[] | undefined,
) {
  if (before && after && before.join("\n") === after.join("\n"))
    quiet.set(context, { ...press, app: press.app.toLowerCase(), lines: after });
  else quiet.delete(context);
}
