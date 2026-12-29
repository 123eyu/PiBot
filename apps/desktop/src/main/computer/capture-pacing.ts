// Two deliveries (reaction, then idle) can fit in a 100 ms input gap at 20 fps.
// Keep the normal rate between batches. A rate request never starts a stream.
export const CAPTURE_FPS = 10;
const BATCH_GAP_MS = 750;
interface Feedback {
  ongoingMotion?(): boolean;
  requestFrameRate?(fps: number): void;
  waitForSettle?(): Promise<boolean>;
}

export function capturePacing(session: Feedback) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ignoreUntil = 0;
  const rate = (fps: number) => {
    try {
      session.requestFrameRate?.(fps);
    } catch {
      // A hint only. We still need a fresh change and an idle delivery.
    }
  };
  const reset = () => {
    ignoreUntil = 0;
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    rate(CAPTURE_FPS);
  };
  return {
    reset,
    wait() {
      if (!session.waitForSettle) return false;
      // A progress indicator that was already moving tells us nothing
      // about the new action. Keep the usual gap and revalidate the target.
      if (session.ongoingMotion?.()) {
        reset();
        // A dropped frame can briefly look like the end of a progress animation.
        // Require a gap in observed motion before allowing a shorter step again.
        ignoreUntil = performance.now() + BATCH_GAP_MS;
        return false;
      }
      if (performance.now() < ignoreUntil) return false;
      if (session.requestFrameRate) {
        if (!timer) rate(20);
        clearTimeout(timer);
        timer = setTimeout(reset, BATCH_GAP_MS);
      }
      return session.waitForSettle();
    },
  };
}
