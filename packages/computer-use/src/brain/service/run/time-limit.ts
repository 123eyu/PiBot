/**
 * How long a step or a call may take before Pi Bot stops waiting for it and says so. Only its own
 * time counts: while the person is asked, has paused the run or is using the computer, the clock
 * stands still. A call once held a run for 144 s, and the model learned nothing from it.
 */
export const STEP_MS = 45_000;
/** The least a step gets, however late in a plan it starts. */
export const STEP_LEAST_MS = 15_000;
/** The least that is left once the person has answered: what waits for them comes late in a step. */
export const AFTER_PERSON_MS = 15_000;
/** The look and the checks at the end of a plan. */
export const CLOSING_MS = 15_000;
/** A whole call; a plan ends by its own limits before this. */
export const CALL_MS = 100_000;
/** For the work to end by itself once it was cancelled; after that nobody waits for it. */
const GRACE_MS = 1_000;
const TICK_MS = 250;

export class TookTooLong extends Error {
  readonly seconds: number;
  constructor(seconds: number) {
    super(`not finished after ${seconds} s`);
    this.seconds = seconds;
    this.name = "TookTooLong";
  }
}

const waiting = new Map<string, { count: number; since: number }>();
const ends = new WeakMap<AbortSignal, () => number>();
/** What every running clock does when its run no longer waits for the person. */
const resumes = new Map<string, Set<() => void>>();

/**
 * When this step stops being waited for (epoch ms). A press goes to the host with it: one that is
 * still queued there by then must not go out on top of what was done instead.
 */
export const endOf = (signal: AbortSignal) => ends.get(signal)?.();

/** Runs something that waits for the person: no limit of the run counts this time. */
export async function forPerson<T>(runId: string, wait: () => Promise<T>): Promise<T> {
  const now = waiting.get(runId) ?? { count: 0, since: performance.now() };
  now.count += 1;
  waiting.set(runId, now);
  try {
    return await wait();
  } finally {
    now.count -= 1;
    if (!now.count) {
      waiting.delete(runId);
      // Most calls find nothing to wait for and return at once: those give a step no more time.
      if (performance.now() - now.since > TICK_MS)
        for (const resume of resumes.get(runId) ?? []) resume();
    }
  }
}

/** `expired` rejects when the time is up; the signal is cancelled first, so that work can end. */
export function countdown(runId: string, ms: number, outer: AbortSignal) {
  const limit = new AbortController();
  let reject: (error: TookTooLong) => void = () => {};
  const expired = new Promise<never>((_resolve, no) => {
    reject = no;
  });
  expired.catch(() => {});
  let used = 0;
  let last = performance.now();
  let grace: ReturnType<typeof setTimeout> | undefined;
  const timer = setInterval(() => {
    const now = performance.now();
    // A computer that slept did not work in that time.
    if (!waiting.has(runId)) used += Math.min(now - last, 4 * TICK_MS);
    last = now;
    if (used < ms) return;
    clearInterval(timer);
    const error = new TookTooLong(Math.round(ms / 1000));
    limit.abort(error);
    grace = setTimeout(() => reject(error), GRACE_MS);
  }, TICK_MS);
  const resume = () => {
    last = performance.now();
    if (!limit.signal.aborted) used = Math.min(used, Math.max(0, ms - AFTER_PERSON_MS));
  };
  const clocks = resumes.get(runId) ?? new Set();
  resumes.set(runId, clocks.add(resume));
  const signal = AbortSignal.any([outer, limit.signal]);
  ends.set(signal, () => Math.floor(Date.now() + Math.max(0, ms - used)));
  return {
    signal,
    expired,
    over: () => limit.signal.aborted,
    stop() {
      clearInterval(timer);
      clearTimeout(grace);
      clocks.delete(resume);
      if (!clocks.size && resumes.get(runId) === clocks) resumes.delete(runId);
    },
  };
}

/** The work's own end, or `TookTooLong`. What goes on after that finds its signal cancelled. */
export async function within<T>(
  runId: string,
  ms: number,
  outer: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const clock = countdown(runId, ms, outer);
  const running = work(clock.signal);
  running.catch(() => {});
  try {
    return await Promise.race([running, clock.expired]);
  } catch (error) {
    // Work that was cancelled fails in its own words.
    if (clock.over() && !outer.aborted) throw new TookTooLong(Math.round(ms / 1000));
    throw error;
  } finally {
    clock.stop();
  }
}
