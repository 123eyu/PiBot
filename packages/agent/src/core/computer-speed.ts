/**
 * What makes a desktop task start and end sooner. On by default on macOS, where they were
 * measured, but for STREAM; `PIBOT_COMPUTER_<name>=0` turns one off for a comparison, `=1` turns
 * it on elsewhere. One place decides, so an installed app cannot run without what a measured one
 * had.
 *
 * FIRST_VIEW: the windows of a desktop task go into its first request.
 * ASK_FIRST: an app the message names and the person has not allowed yet is asked about before
 * that request.
 * CLOSING: a plan may carry the sentence the person reads when it worked, shown without another
 * model call only when the program could verify it.
 * STREAM: a plan's steps may start while the model still writes it. Off on every system: when
 * such a plan is refused in the end and sent again corrected, its first step can run twice.
 * INSTANT: a message that is one fixed command ("scroll down", "open Notes") needs no model.
 */
export const COMPUTER_SPEED_UPS = [
  "FIRST_VIEW",
  "ASK_FIRST",
  "CLOSING",
  "STREAM",
  "INSTANT",
] as const;
export type ComputerSpeedUp = (typeof COMPUTER_SPEED_UPS)[number];

export function computerSpeedUp(name: ComputerSpeedUp): boolean {
  const set = process.env[`PIBOT_COMPUTER_${name}`];
  if (set === "0" || set === "1") return set === "1";
  return process.platform === "darwin" && name !== "STREAM";
}
