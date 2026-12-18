import { mapAgentError } from "../../packages/agent/src/core/errors.ts";
import { resolveGroupMentions } from "../../packages/protocol-base/src/groups/mentions.ts";
import type { Label, Sample } from "./types.ts";

/** These projections specify their limits: the old system has no semantic oracle for most tasks. */
export const baselineSources: Record<string, string> = {
  "preflight/tools":
    "Core tools remain active without an intent preflight; always-tool availability proxy, not a semantic classifier (agent/extensions/tool-loadout.ts).",
  "preflight/group_*":
    "Cold grouped run with no history and a general role: no extra groups initially loaded (agent/extensions/tool-loadout.ts reset). Later discovery is not timed here.",
  "group-dispatch/member":
    "Actual resolveGroupMentions; explicit mentions only, otherwise abstains (coordinator model would handle the rest).",
  "group-stall/stall":
    "Existing default automatic-round brake: rounds >= roundLimit (orchestration/conversations/groups/group-tools.ts), assuming free interaction and not already held.",
  "approval/risk":
    "Actual existing jev.review hook, always ask mapped to review; not the full policy decision.",
  "outbound-draft/equal":
    "Exact content comparison as in brain/conversations/drafts/draft-resolution.ts; semantic equivalence is not available.",
  "plain-error/error":
    "Actual mapAgentError with synthetic text and status (agent/core/errors.ts).",
  "mcp-preselect/*":
    "Ordinary turn without an explicit connection command: no direct MCP aliases selected initially (brain/runtime/tools/local-run.ts); later discovery is not timed here.",
  "phone-fallback/*":
    "Without Jev, phone offline routing falls back to the phone's own model prompt without pre-triaging capability gaps.",
  "screenshot-ui/*":
    "No visual screenshot classifier exists without Jev; accessibility tree and title rules only.",
  "screenshot-result/*": "No visual before/after screenshot confirmation exists without Jev.",
};

export function baseline(sample: Sample, question: string): Label | undefined {
  switch (sample.batch) {
    case "preflight":
      if (question === "tools") return true;
      if (question.startsWith("group_")) return false;
      return undefined;
    case "group-dispatch": {
      if (question !== "member" && question !== "someone") return undefined;
      const mentions = resolveGroupMentions(
        ["design", "analyst", "organizer"].map((id) => ({ id, name: id })),
        String(sample.state.message),
      );
      return mentions.length === 1 ? (question === "someone" ? true : mentions[0]) : undefined;
    }
    case "group-stall":
      return Number(sample.state.rounds) >= Number(sample.state.roundLimit);
    case "approval":
      // Without Jev enabled, policy defaults to asking the user (mapped to "review").
      return question === "risk" ? "review" : undefined;
    case "outbound-draft":
      return question === "equal" ? sample.state.approved === sample.state.outgoing : undefined;
    case "plain-error":
      return mapAgentError(
        String(sample.state.message),
        typeof sample.state.status === "number" ? sample.state.status : undefined,
      );
    case "mcp-preselect":
      return false;
    default:
      return undefined;
  }
}
