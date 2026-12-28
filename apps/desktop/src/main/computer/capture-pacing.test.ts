import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { capturePacing } from "./capture-pacing.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
it("boosts an active batch once and drops back after the last request", async () => {
  const rate = vi.fn();
  const pacing = capturePacing({ requestFrameRate: rate, waitForSettle: async () => false });
  expect(rate).not.toHaveBeenCalled();
  expect(await pacing.wait()).toBe(false);
  vi.advanceTimersByTime(500);
  await pacing.wait();
  vi.advanceTimersByTime(749);
  expect(rate.mock.calls).toEqual([[20]]);
  vi.advanceTimersByTime(1);
  expect(rate.mock.calls).toEqual([[20], [10]]);
});
it("resets on a filter switch and cancels the old timer", async () => {
  const rate = vi.fn();
  const pacing = capturePacing({ requestFrameRate: rate, waitForSettle: async () => true });
  await pacing.wait();
  pacing.reset();
  pacing.reset();
  vi.advanceTimersByTime(1000);
  expect(rate.mock.calls).toEqual([[20], [10]]);
  expect(vi.getTimerCount()).toBe(0);
});
it("does not require a rate API or infer stability from a rate change", async () => {
  const rate = vi.fn(() => {
    throw Error("unsupported");
  });
  expect(await capturePacing({ requestFrameRate: rate }).wait()).toBe(false);
  expect(rate).not.toHaveBeenCalled();
  expect(await capturePacing({ waitForSettle: async () => true }).wait()).toBe(true);
  const pacing = capturePacing({ requestFrameRate: rate, waitForSettle: async () => false });
  expect(await pacing.wait()).toBe(false);
  pacing.reset();
});
it("drops the boost during unrelated motion and resumes observations once quiet", async () => {
  const rate = vi.fn();
  const wait = vi.fn(async () => true);
  let moving = true;
  const pacing = capturePacing({
    ongoingMotion: () => moving,
    requestFrameRate: rate,
    waitForSettle: wait,
  });
  expect(await pacing.wait()).toBe(false);
  expect(rate).not.toHaveBeenCalled();
  moving = false;
  vi.advanceTimersByTime(749);
  expect(await pacing.wait()).toBe(false);
  expect(wait).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(await pacing.wait()).toBe(true);
  moving = true;
  expect(await pacing.wait()).toBe(false);
  expect(wait).toHaveBeenCalledOnce();
  expect(rate.mock.calls).toEqual([[20], [10]]);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not carry animation history into a different capture target", async () => {
  const moving = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const pacing = capturePacing({ ongoingMotion: moving, waitForSettle: async () => true });
  expect(await pacing.wait()).toBe(false);
  pacing.reset();
  expect(await pacing.wait()).toBe(true);
});
