// Two deliveries (reaction, then idle) can fit in a 100 ms input gap at 20 fps.
// Keep the normal rate between batches. A rate request never starts a stream.
export const CAPTURE_FPS = 10;
interface Feedback {
  ongoingMotion?(): boolean;
  requestFrameRate?(fps: number): void;
  waitForSettle?(): Promise<boolean>;
}

export function capturePacing(session: Feedback) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rate = (fps: number) => {
    try {
      session.requestFrameRate?.(fps);
    } catch {
      // A hint only. We still need a fresh change and an idle delivery.
    }
  };
  const reset = () => {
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
        return false;
      }
      if (session.requestFrameRate) {
        if (!timer) rate(20);
        clearTimeout(timer);
        timer = setTimeout(reset, 750);
      }
      return session.waitForSettle();
    },
  };
}
