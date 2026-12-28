import { afterEach, expect, it, vi } from "vitest";
import { VoiceRoster } from "./voice-roster.ts";

const text = "交给小树整理材料";
const bots = [
  { id: "1", name: "小数" },
  { id: "2", name: "小莹" },
];
afterEach(() => {
  vi.useRealTimers();
});

it("does no work for ordinary captions and shares one local read across partial transcripts", async () => {
  const r = new VoiceRoster();
  const load = vi.fn(async () => bots);
  r.preview("你好", load);
  r.preview("复述交给小树整理材料", load);
  expect(load).not.toHaveBeenCalled();
  r.preview("交给小树", load);
  r.preview(text, load);
  await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledWith();
  expect((await r.read(text, load, false)).suggestion?.corrected).toBe("交给小数整理材料");
  expect(load).toHaveBeenCalledTimes(1);
  await r.read(text, load, false);
  expect(load).toHaveBeenCalledTimes(2);
});

it("matches only the final words, including a different bot, a negation and ambiguous names", async () => {
  const r = new VoiceRoster();
  const load = async () => bots;
  for (const final of ["交给小莹整理材料", "不要交给小树整理材料", "请复述交给小树整理材料"]) {
    r.preview(text, load);
    await new Promise<void>((ok) => queueMicrotask(ok));
    expect((await r.read(final, load, false)).suggestion).toBeUndefined();
  }
  r.preview(text, async () => [...bots, { id: "3", name: "小舒" }]);
  expect((await r.read(text, load, false)).suggestion).toBeUndefined();
});

it("discards late answers across a roster change and reads again for a review", async () => {
  const r = new VoiceRoster();
  const earlier = Promise.withResolvers<typeof bots>();
  const next = vi.fn(async () => bots.slice(1));
  r.preview(text, () => earlier.promise);
  const pending = r.read(text, next, false);
  r.clear();
  earlier.resolve(bots);
  expect((await pending).names).toEqual(["小莹"]);
  r.preview(text, async () => bots);
  expect((await r.read(text, next, true)).names).toEqual(["小莹"]);
  expect(next).toHaveBeenCalledTimes(2);
});

it("falls back after failed or expired preparation", async () => {
  vi.useFakeTimers();
  const r = new VoiceRoster(),
    fresh = vi.fn(async () => bots);
  r.preview(text, async () => {
    throw Error("unavailable");
  });
  expect((await r.read(text, fresh, false)).names).toHaveLength(2);
  r.preview(text, async () => []);
  vi.advanceTimersByTime(15100);
  expect((await r.read(text, fresh, false)).names).toHaveLength(2);
  expect(fresh).toHaveBeenCalledTimes(2);
});

it("warms the roster without trial captions and discards previous words on the next onset", async () => {
  const r = new VoiceRoster();
  const load = vi.fn(async () => bots);
  r.begin(load);
  expect(load).toHaveBeenCalledOnce();
  r.preview("第一项", load);
  r.preview(text, load);
  r.preview("不用了", load);
  expect(load).toHaveBeenCalledOnce();
  r.begin(load);
  const result = await r.read("让小莹写草稿", load, false);
  expect(result.suggestion).toBeUndefined();
  expect(result.names).toEqual(["小数", "小莹"]);
  expect(load).toHaveBeenCalledTimes(2);
});
