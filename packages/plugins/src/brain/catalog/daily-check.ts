import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const StateSchema = z.strictObject({ next: z.iso.datetime() });

/**
 * Looks for withdrawn library apps without being asked: at most once a day plus up to an hour,
 * and only while an app from the library is installed. The time of the next look is saved before
 * the request, so neither a restart nor a failed look adds another one.
 */
export function startDailyCheck(deps: {
  /** Where the time of the next look is kept. */
  file: string;
  signal: AbortSignal;
  /** Whether an app from the library is installed. */
  wanted(): boolean;
  check(): Promise<void>;
  failed(): void;
  now?(): number;
  random?(): number;
}): { tick(): Promise<void> } {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const plan = async () => {
    const next = new Date(now() + DAY_MS + random() * HOUR_MS).toISOString();
    await mkdir(dirname(deps.file), { recursive: true, mode: 0o700 });
    const temporary = `${deps.file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify({ next }), { mode: 0o600 });
    await rename(temporary, deps.file);
  };
  const tick = async () => {
    if (!deps.wanted()) return;
    let next: number | undefined;
    try {
      next = Date.parse(StateSchema.parse(JSON.parse(await readFile(deps.file, "utf8"))).next);
    } catch {
      // Installing an app has just read the library, so the first look is a day away.
      return plan();
    }
    // Further ahead than this ever plans: the clock was wrong when it was saved.
    const misplaced = next > now() + DAY_MS + HOUR_MS;
    if (now() < next && !misplaced) return;
    await plan();
    await deps.check();
  };
  // A timer for the whole day would stand still while the computer sleeps; this reads the clock.
  let timer: ReturnType<typeof setTimeout>;
  const schedule = (delay: number) => {
    timer = setTimeout(() => {
      void tick()
        .catch(() => {
          if (!deps.signal.aborted) deps.failed();
        })
        .finally(() => {
          if (!deps.signal.aborted) schedule(HOUR_MS / 2);
        });
    }, delay);
    timer.unref();
  };
  if (!deps.signal.aborted) {
    // Not part of starting up, and not the same moment on every computer.
    schedule((1 + random() * 4) * 60_000);
    deps.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }
  return { tick };
}
