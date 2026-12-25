import { setTimeout as sleep } from "node:timers/promises";

/** How long a control may take to show what a key did. */
const SHOWS_MS = 400;
const LOOK_AGAIN_MS = 30;

/**
 * A control after keys, once it shows what they did. An app answers the key before it has handled
 * it, so the first read can still find the old value, half a control, or a number halfway through
 * repeated presses; counting on from that went wrong or gave up. No key is sent meanwhile. When
 * the time is up the last read stands.
 */
export async function afterKeys<T>(
  read: () => Promise<T | undefined>,
  numberIn: (seen: T | undefined) => number | undefined,
  { was, aim, once }: { was: number; aim?: number | undefined; once: boolean },
  signal: AbortSignal,
): Promise<T | undefined> {
  const since = performance.now();
  let last: number | undefined;
  for (;;) {
    const seen = await read();
    const value = numberIn(seen);
    // One press is either there or not; several are there at the number they lead to, or once two
    // reads agree (a control that ends before that).
    const there = value !== undefined && value !== was;
    if (there && (once || value === last || (aim !== undefined && Math.abs(value - aim) < 1e-6)))
      return seen;
    if (performance.now() - since > SHOWS_MS) return seen;
    last = value;
    await sleep(LOOK_AGAIN_MS, undefined, { signal });
  }
}

/** Reads until the control holds what was asked for, or the time is up. */
export async function readUntil<T>(
  read: () => Promise<T>,
  holds: (seen: T) => boolean,
  signal: AbortSignal,
): Promise<T> {
  const since = performance.now();
  for (;;) {
    const seen = await read();
    if (holds(seen) || performance.now() - since > SHOWS_MS) return seen;
    await sleep(LOOK_AGAIN_MS, undefined, { signal });
  }
}
