import { mustAskNow, type PolicyResult, PRIVATE_NETWORK_REASON } from "@pibot/policy";
import type { PreparedTool, ToolRunContext } from "../../core/local-types.ts";
import type { LocalService } from "../../local-service.ts";
import { authorizationUnchanged } from "./local-prepare.ts";

/**
 * Maintainers 2026-11-14: a person answered a card that named local-network targets (browser origins
 * or command hosts); they stay reachable for the rest of this run. Only must-ask cards count:
 * YOLO, grants and routine consent never answer those, so "allowed" here is the person's answer.
 * `current` is the call re-prepared after the answer; it must still be that card, naming the same
 * targets. Returns whether the targets were opened.
 */
export function openPrivateTargets(
  local: LocalService,
  context: Pick<ToolRunContext, "runId">,
  original: PolicyResult,
  current: PolicyResult,
): boolean {
  if (!original.privateTargets?.length || !mustAskNow(original) || !mustAskNow(current))
    return false;
  if (!sameTargets(original, current)) return false;
  local.privateNetwork.approve(context.runId, original.privateTargets);
  return true;
}

/**
 * The person allowed a card whose only question was a local-network target. That card stands in
 * front of everything else the step needs: policy asks it before the visit, login, form
 * submission or upload rules. Once the target is open (for this run, or by the grant "always
 * allow" stored), the step no longer judges to that card, so comparing it with the card always
 * read as "changed". The step is judged again instead, as a fresh call would be: a plain visit
 * or page action is allowed, and a question the card hid gets its own card.
 *
 * `current` is the call re-prepared after the answer, before anything was opened. A refusal, other
 * targets (a host now resolving elsewhere, a page now on another origin) or other authority than
 * the grant just added stay "changed". Returns undefined for any other card.
 */
export function answeredPrivateCard(
  local: LocalService,
  context: Pick<ToolRunContext, "runId">,
  original: PreparedTool,
  current: PreparedTool,
): "rejudge" | "changed" | undefined {
  // A script's card lists every step that asks; see scriptCardCovers.
  if (
    original.result.reason !== PRIVATE_NETWORK_REASON ||
    !mustAskNow(original.result) ||
    original.browserRunApprovals
  )
    return undefined;
  if (
    current.result.decision === "deny" ||
    !sameTargets(original.result, current.result) ||
    !authorizationUnchanged(original.authorization, current.authorization)
  )
    return "changed";
  const opened = openPrivateTargets(local, context, original.result, current.result);
  // Neither opened now nor covered by a stored grant: judging again would only repeat the card.
  if (!opened && current.result.reason === PRIVATE_NETWORK_REASON) return "changed";
  return "rejudge";
}

/**
 * A browser script's card lists every step that asks, local-network addresses among them. Once
 * those are open, a step that asked only for its address no longer asks, so the script judges to
 * other step approvals than the card. `after` (prepared again with the addresses open) is still
 * what the person approved when every step that asks now asks exactly as it did on the card.
 */
export function scriptCardCovers(after: PreparedTool, card: PreparedTool) {
  const shown = card.browserRunApprovals;
  const now = after.browserRunApprovals;
  return (
    !!shown &&
    !!now &&
    now.length === shown.length &&
    now.every((key, index) => key === null || key === shown[index])
  );
}

function sameTargets(original: PolicyResult, current: PolicyResult) {
  return (
    JSON.stringify(original.privateTargets ?? []) === JSON.stringify(current.privateTargets ?? [])
  );
}
