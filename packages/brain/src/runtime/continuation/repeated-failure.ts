import { AgentError } from "@pibot/agent";
import { REPEATED_FAILURE_CONTINUATION_LIMIT } from "./continuation-limits.ts";
import { repeatedFailureContinuation } from "./continuation-prompts.ts";

/**
 * The session cuts a prompt when the very same tool call has failed for the third time. That
 * ended the run in the middle of the work: the person saw an error, and no word on what was done
 * and what was not. The run now goes on, told not to make that call again; if it is cut once
 * more it is asked for the answer alone, and only after that does the run end with the error.
 */
export function pastRepeatedFailure<Reply>(
  send: (text: string) => Promise<Reply>,
  /**
   * "words": something was refused in this run. A refusal is no failure to work around, so only the
   * answer is asked for. "no": stopped, waiting for the person, or work others judge by its end.
   */
  mayGoOn: () => "yes" | "words" | "no",
  told: (time: number) => void,
) {
  let times = 0;
  return async (first: () => Promise<Reply>): Promise<Reply> => {
    for (let next = first; ; ) {
      try {
        return await next();
      } catch (error) {
        if (
          !(error instanceof AgentError) ||
          error.code !== "repeated_tool_failure" ||
          times >= REPEATED_FAILURE_CONTINUATION_LIMIT
        )
          throw error;
        const how = mayGoOn();
        if (how === "no") throw error;
        times = how === "words" ? REPEATED_FAILURE_CONTINUATION_LIMIT : times + 1;
        told(times);
        const last = times === REPEATED_FAILURE_CONTINUATION_LIMIT;
        next = () => send(repeatedFailureContinuation(last));
      }
    }
  };
}
