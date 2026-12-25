import { z } from "zod";
import type { MacWorker } from "./mac-worker.ts";

/**
 * Chromium and Electron apps build their accessibility tree only while an assistive app asks for
 * it (AXManualAccessibility, AXEnhancedUserInterface). Cua and the input engine both switch that
 * on, for the granted app they are about to work in, and neither switches it off: a large app
 * then keeps rebuilding its tree for as long as it runs. So the app's own state is noted before
 * the first read and put back when no run needs the computer any more, when Pi Bot quits, and
 * after a crash on the next start, from the notes left on disk.
 */

export const HeldAccessibilitySchema = z.array(
  z.strictObject({
    pid: z.number().int().positive(),
    /** Launch time in whole seconds: a reused process id is another app. */
    started: z.number().int().nonnegative(),
    /** The two switches before Pi Bot; null when the app does not say (Electron). */
    manual: z.boolean().nullable(),
    enhanced: z.boolean().nullable(),
  }),
);
export type HeldAccessibility = z.infer<typeof HeldAccessibilitySchema>[number];

/** Process ids and flags only, no app names or contents. */
export interface AccessibilityNotes {
  load(): unknown;
  save(held: HeldAccessibility[]): void;
}

const StateSchema = z.strictObject({
  started: z.number().int().nonnegative(),
  manual: z.boolean().nullable(),
  enhanced: z.boolean().nullable(),
  assistive: z.boolean(),
});

/** A freshly woken Chromium answers presses with success and drops them for 2.0-2.1 s. */
const WAKE_MS = 2300;

export function createAccessibilityHold(
  worker: Pick<MacWorker, "call">,
  notes?: AccessibilityNotes,
  now: () => number = Date.now,
) {
  const held = new Map<number, HeldAccessibility>();
  const seen = new Set<number>();
  const woken = new Map<number, number>();
  const pending = new Map<number, Promise<void>>();
  const save = () => {
    try {
      notes?.save([...held.values()]);
    } catch {
      // Without the note only a crash leaves the switch on; the run itself is not affected.
    }
  };

  const hold = async (pid: number, signal?: AbortSignal) => {
    const state = StateSchema.safeParse(await worker.call("accessibilityState", { pid }, signal));
    // Somebody uses an assistive app: the switches are theirs, on before Pi Bot and after it.
    if (!state.success || state.data.assistive || state.data.enhanced === true) return;
    const { started, manual, enhanced } = state.data;
    held.set(pid, { pid, started, manual, enhanced });
    save();
    if (manual === true) return;
    const answer = await worker.call<{ woke?: boolean }>("accessibilityWake", { pid }, signal);
    if (answer?.woke) woken.set(pid, now());
  };

  const putBack = async (list: readonly HeldAccessibility[]) => {
    for (const entry of list)
      await worker.call("accessibilityRestore", { ...entry }).catch(() => {});
  };

  // Apps a crashed Pi Bot left switched on; the notes are read before a new one can replace them.
  const recover = async () => {
    let list: HeldAccessibility[] = [];
    try {
      list = HeldAccessibilitySchema.catch([]).parse(notes?.load() ?? []);
    } catch {
      return;
    }
    if (!list.length) return;
    await putBack(list);
    save();
  };
  const recovered = recover();

  return {
    /** Before the first read of a granted app; a failure never stops the read. */
    async before(pid: number, signal?: AbortSignal) {
      if (seen.has(pid)) return pending.get(pid);
      seen.add(pid);
      const run = recovered
        .then(() => hold(pid, signal))
        .catch(() => {
          // Not noted: try again on the next read.
          if (!held.has(pid)) seen.delete(pid);
        })
        .finally(() => pending.delete(pid));
      pending.set(pid, run);
      await run;
      signal?.throwIfAborted();
    },
    /** Waits until the app no longer drops the presses it reports as done. */
    async settled(pid: number, signal?: AbortSignal) {
      const at = woken.get(pid);
      if (at === undefined) return;
      const left = at + WAKE_MS - now();
      if (left > 0)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, left);
          function done() {
            clearTimeout(timer);
            signal?.removeEventListener("abort", done);
            resolve();
          }
          signal?.addEventListener("abort", done, { once: true });
        });
      signal?.throwIfAborted();
      woken.delete(pid);
    },
    /** Puts every app back as it was; call once nothing reads or drives them any more. */
    async restore() {
      await Promise.all([recovered, ...pending.values()]);
      const list = [...held.values()];
      seen.clear();
      woken.clear();
      if (!list.length) return;
      await putBack(list);
      held.clear();
      save();
    },
  };
}
