import { useEffect, useState } from "react";
import { dayKey } from "./personal-todo-calendar-date.ts";

const MIN_MIDNIGHT_DELAY_MS = 50;
// A fall-back DST day can last 25 hours; keep the post-midnight safety margin intact.
const MAX_MIDNIGHT_DELAY_MS = 25 * 60 * 60 * 1000 + MIN_MIDNIGHT_DELAY_MS;

/** Milliseconds until just after the next local midnight (00:00:00.050). */
export function msUntilNextLocalMidnight(now = new Date()): number {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50);
  const delay = nextMidnight.getTime() - now.getTime();
  return Math.max(MIN_MIDNIGHT_DELAY_MS, Math.min(delay, MAX_MIDNIGHT_DELAY_MS));
}

/**
 * Tracks the current local calendar day (`YYYY-MM-DD`) and refreshes across local midnight as well
 * as window focus / visibility changes after system sleep.
 */
export function useCurrentDay(enabled = true): string {
  const [today, setToday] = useState(() => dayKey(new Date()));

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Sample one timestamp per cycle so state update and next-midnight delay never straddle midnight.
    const refreshAndSchedule = () => {
      const now = new Date();
      const next = dayKey(now);
      setToday((prev) => (prev === next ? prev : next));
      clearTimeout(timer);
      timer = setTimeout(refreshAndSchedule, msUntilNextLocalMidnight(now));
    };
    const onResume = () => {
      if (document.visibilityState === "hidden") return;
      refreshAndSchedule();
    };
    refreshAndSchedule();
    // A time zone change, or sleep that keeps the window in front, sends no event: look every minute.
    const minute = setInterval(refreshAndSchedule, 60_000);
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      clearTimeout(timer);
      clearInterval(minute);
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [enabled]);

  return today;
}
