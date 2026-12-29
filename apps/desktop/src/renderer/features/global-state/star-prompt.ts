import type { RunReceipt } from "@pibot/protocol";

// Profile-local, deliberately not tied to the app version. Retain at most two opaque IDs.
const key = "pibot.githubStar";
type State = string[] | "pending" | "shown" | "opened" | "dismissed";

export function starState(): State {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (value === "pending" || value === "shown" || value === "opened" || value === "dismissed")
      return value;
    if (Array.isArray(value) && value.length < 3 && value.every((id) => typeof id === "string"))
      return [...new Set<string>(value)];
  } catch {
    // Unknown or unavailable persistence must never turn into a recurring prompt.
  }
  return "dismissed";
}

function save(state: State) {
  try {
    localStorage.setItem(key, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

type Receipt = Pick<RunReceipt, "source" | "outcome" | "trigger" | "runId" | "groupId">;
export function countSuccess(receipt: Receipt) {
  if (receipt.source !== "chat" || receipt.outcome !== "done" || receipt.trigger || receipt.groupId)
    return false;
  const current = starState();
  if (!Array.isArray(current) || current.includes(receipt.runId)) return false;
  const next = [...current, receipt.runId];
  return save(next.length === 3 ? "pending" : next) && next.length === 3;
}

// Claim before rendering, even when the user ignores it or quits without clicking.
export const claimStarPrompt = () => starState() === "pending" && save("shown");
export const finishStarPrompt = (action: "opened" | "dismissed") => save(action);
