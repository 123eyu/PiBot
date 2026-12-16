import type { ResumablePathSession } from "@pibot/link";

/**
 * Keeps a phone marked online across a short network drop (up to 15 s) so brief hiccups do not
 * abort an active run, while still reporting real disconnects (30 s+) instead of waiting for the
 * 10-minute resume TTL.
 */
export const RESUMABLE_OFFLINE_GRACE_MS = 15_000;

export function watchResumablePresence(
  resumable: ResumablePathSession,
  listener: (online: boolean) => void,
  graceMs = RESUMABLE_OFFLINE_GRACE_MS,
) {
  let reported = !resumable.closed.aborted && !resumable.pathState().suspended;
  let offlineTimer: ReturnType<typeof setTimeout> | undefined;
  const clearOffline = () => {
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
  };
  const setReported = (next: boolean) => {
    if (reported === next) return;
    reported = next;
    listener(next);
  };
  listener(reported);
  const offState = resumable.onPathState((state) => {
    if (resumable.closed.aborted) {
      clearOffline();
      setReported(false);
      return;
    }
    if (!state.suspended) {
      clearOffline();
      setReported(true);
      return;
    }
    if (state.stale) {
      clearOffline();
      setReported(false);
      return;
    }
    if (!reported || offlineTimer !== undefined) return;
    offlineTimer = setTimeout(() => {
      offlineTimer = undefined;
      if (!resumable.closed.aborted && resumable.pathState().suspended) setReported(false);
    }, graceMs);
    offlineTimer.unref?.();
  });
  const onAbort = () => {
    clearOffline();
    setReported(false);
  };
  resumable.closed.addEventListener("abort", onAbort, { once: true });
  return () => {
    clearOffline();
    offState();
    resumable.closed.removeEventListener("abort", onAbort);
  };
}
