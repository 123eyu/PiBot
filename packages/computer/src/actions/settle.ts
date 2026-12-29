import type { ComputerDriver, WindowInfo } from "../core/types.ts";

// Cua returns on delivery. Keep its usual spacing without a live hint and cap
// animation waits. The following step still re-reads the tree and verifies grants.
const USUAL_MS = 100;
const LIMIT_MS = 300;

export function settleBetweenSteps(
  driver: Pick<ComputerDriver, "waitForSettle">,
  window: WindowInfo,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const start = performance.now();
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = () => {
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    };
    const fallback = () => {
      if (done) return;
      clearTimeout(timer);
      const left = USUAL_MS - (performance.now() - start);
      if (left <= 0) finish();
      else timer = setTimeout(finish, left);
    };
    signal.addEventListener("abort", finish, { once: true });
    timer = setTimeout(finish, LIMIT_MS);
    if (!driver.waitForSettle) return fallback();
    void driver.waitForSettle(window).then((stable) => (stable ? finish() : fallback()), fallback);
  });
}
