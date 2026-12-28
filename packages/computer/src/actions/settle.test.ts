import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WindowInfo } from "../core/types.ts";
import { settleBetweenSteps } from "./settle.ts";

const target = { id: "8", pid: 9 } as WindowInfo;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
it("keeps ordinary spacing without a usable capture and never adds a second wait", async () => {
  for (const driver of [
    {},
    { waitForSettle: async () => false },
    {
      waitForSettle: async () => {
        throw Error("unsupported");
      },
    },
  ]) {
    const done = vi.fn();
    const ready = settleBetweenSteps(driver, target, new AbortController().signal).then(done);
    await vi.advanceTimersByTimeAsync(99);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await ready;
    expect(done).toHaveBeenCalledOnce();
  }
});
it("takes a fresh reaction early and waits out later animation with a deadline", async () => {
  for (const [at, stable, expected] of [
    [52, true, 52],
    [170, true, 170],
    [250, false, 250],
    [999, true, 300],
  ] as const) {
    const done = vi.fn();
    const waitForSettle = vi.fn(
      () => new Promise<boolean>((ok) => setTimeout(() => ok(stable), at)),
    );
    const ready = settleBetweenSteps({ waitForSettle }, target, new AbortController().signal).then(
      done,
    );
    expect(waitForSettle).toHaveBeenCalledWith(target);
    await vi.advanceTimersByTimeAsync(expected - 1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await ready;
    expect(done).toHaveBeenCalledOnce();
  }
});
it("aborts while the native wait is outstanding and ignores its late result", async () => {
  const ctrl = new AbortController();
  const ready = settleBetweenSteps(
    { waitForSettle: () => new Promise((ok) => setTimeout(() => ok(false), 200)) },
    target,
    ctrl.signal,
  );
  ctrl.abort();
  await expect(ready).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(200);
  expect(vi.getTimerCount()).toBe(0);
});
