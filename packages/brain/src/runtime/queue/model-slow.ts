import type { SessionEvent } from "@pibot/agent";

/**
 * Why the open model request looks stuck: the model itself, a request that failed and had to be
 * sent again, or one that got no answer at all and was sent again ("resent").
 */
export type ModelSlow = "model" | "network" | "resent";

// No first token, or no new token / tool-argument byte, for this long reads as "slow" to a person
// watching; shorter would flag ordinary long thinking.
const SLOW_AFTER_MS = 8_000;

type Phase = "waiting_model" | "preparing_tool" | "executing_tool" | "clear";

/**
 * Watches the open model request and says when it has gone quiet: no first token, or no stream
 * progress, for 8 s → "model"; a request that was retried → "network" or "resent" right away.
 * Progress clears it. Only the model's own wait counts: a running tool (a five-minute wait for the
 * person, a long command) is not the model being slow. Its own module so the stream path keeps
 * one call per event.
 */
export function createModelSlowWatch(report: (slow: ModelSlow) => void, afterMs = SLOW_AFTER_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retried: ModelSlow | undefined;
  let slow: ModelSlow | undefined;
  let stopped = false;
  const disarm = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const flag = (value: ModelSlow) => {
    if (stopped || slow === value) return;
    slow = value;
    report(value);
  };
  const arm = () => {
    disarm();
    if (stopped) return;
    timer = setTimeout(() => {
      timer = undefined;
      flag(retried ?? "model");
    }, afterMs);
  };
  return {
    /** Every activity the chat publishes, before it is sent. */
    activity(phase: Phase, progressed: boolean) {
      if (phase === "waiting_model" || phase === "preparing_tool") {
        // A new or progressing request; one that only repeats its phase keeps its clock.
        if (progressed || !timer) {
          if (progressed) {
            slow = undefined;
            retried = undefined;
          }
          arm();
        }
      } else {
        slow = undefined;
        // Text streaming clears the row; the delta that follows re-arms the watch.
        disarm();
      }
    },
    /** The session's own events: text progress, retries, the end of a reply. */
    event(event: SessionEvent) {
      if (event.type === "delta") {
        slow = undefined;
        retried = undefined;
        arm();
      } else if (event.type === "reconnect" && event.phase === "start") {
        retried = event.reason === "no_answer" ? "resent" : "network";
        flag(retried);
      } else if (event.type === "replyEnd") {
        disarm();
      }
    },
    stop() {
      stopped = true;
      disarm();
    },
  };
}
