import { AgentError } from "@pibot/agent";
import type { ComputerRunContext } from "./port.ts";

/**
 * A tool refusal alone cannot stop an SDK tool loop, so the requests after the stop are closed at
 * their boundary, all but one: the request that carries the stopping result back. The model
 * reads there that it must stop and why, and tells the person; computer tools refuse in it
 * (computer-run.ts). Closing that request too ended every stalled run with -32603 and no word to
 * the person (F2, F3 of a bench batch). A further request means the model went on calling tools.
 */
export function assertComputerProgress(context: ComputerRunContext, at: "request" | "reply") {
  const progress = context.computerProgress;
  if (!progress?.stopped) return;
  if (at === "request" && !progress.finalRequest) {
    progress.finalRequest = true;
    return;
  }
  // A reply that came back finished the final request: the model has said what happened.
  if (at === "reply" && progress.finalRequest) return;
  throw new AgentError("computer_stalled");
}

export function computerReadingWindow(context: ComputerRunContext) {
  return (context.computerProgress?.reads ?? 0) >= 6 && !context.computerProgress?.stopped;
}
