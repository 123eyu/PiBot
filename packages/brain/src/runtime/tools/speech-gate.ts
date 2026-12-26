import type { ToolEffectClass } from "@pibot/agent";

/**
 * The changing tools that go on although the person said something nobody understood. Every other
 * tool that does not only read waits for them, so a new one waits until it is put here.
 */
const GOES_ON: Readonly<Record<string, string>> = {
  todo_update: "the Bot's own plan in its chat; starts nothing",
  todo_pause: "ends the Bot's work until the person answers",
  review_finding: "a note in the review the person asked for",
  delivery_evidence: "a note about what was already done",
  declare_needs: "asks the person on a card; nothing is granted by it",
  task_cancel: "stops work the Bot has given away",
  background_command: "can only list, read, wait for and stop its commands; input is write_stdin",
};

/**
 * Whether a call waits for what the person is saying, or has said and nobody understood.
 * Computer and browser tools are asked for each step on its own (`browser-dispatch`, and the
 * computer's run); `browser_login` is one step.
 */
export function waitsForSpeech(tool: string, effect: ToolEffectClass): boolean {
  return effect !== "read" && !Object.hasOwn(GOES_ON, tool);
}
