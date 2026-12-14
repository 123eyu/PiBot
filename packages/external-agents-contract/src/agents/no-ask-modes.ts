import type { ExternalAgentId } from "./catalog.ts";

/**
 * Modes in which an agent edits files or runs commands without sending a permission request, so
 * Pi Bot's policy and approval cards no longer see those actions. Choosing one needs the user's
 * confirmation. Claude's bypass mode is not listed: Pi Bot starts Claude with
 * `allowDangerouslySkipPermissions: false`, so it is never offered.
 */
const KNOWN: Partial<Record<ExternalAgentId, readonly string[]>> = {
  // claude-agent-acp 0.107.0 `buildAvailableModes`: edits accepted unasked; a classifier decides.
  claude: ["acceptEdits", "auto", "bypassPermissions"],
  // codex-acp: full access never asks.
  codex: ["agent-full-access"],
  copilot: ["autopilot"],
  kimi: ["auto", "yolo"],
  qwen: ["auto", "auto-edit", "autoEdit", "yolo"],
  // Goose exposes full and conditional automatic approvals under these short mode ids.
  custom: ["auto", "smart_approve", "smart-approve", "autopilot"],
};

/** Names other agents (and custom ones) use for the same thing. */
const PATTERN =
  /bypass|full[-_ ]?access|yolo|danger|accept[-_ ]?(all|edits)|auto[-_ ]?(approve|accept|run)|skip[-_ ]?permission|no[-_ ]?ask|dont[-_ ]?ask/i;

export function isNoAskMode(
  agentId: ExternalAgentId,
  mode: { id: string; name?: string } | string,
): boolean {
  const { id, name = "" } = typeof mode === "string" ? { id: mode } : mode;
  if (KNOWN[agentId]?.includes(id)) return true;
  // Claude's "dontAsk" refuses whatever is not pre-approved: stricter, not no-ask.
  if (agentId === "claude") return false;
  return PATTERN.test(id) || PATTERN.test(name);
}
