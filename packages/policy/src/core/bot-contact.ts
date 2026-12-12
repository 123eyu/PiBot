import { deny } from "./deny.ts";
import type { PolicyTrace } from "./explain.ts";
import { effectiveLevel } from "./levels.ts";
import type { EvaluationInput, PolicyResult } from "./types.ts";

/**
 * Reason of the card a Bot shows the first time it messages, or reads the direct chats of, another
 * Bot. YOLO never answers it: what one Bot may see of another is the person's choice per pair.
 */
export const BOT_CONTACT_CONFIRM = "bot_contact_confirmation";

/**
 * One Bot reaches another Bot: a message whose reply comes back (`message`) or a read of its
 * direct chats (`read`). The two are separate allowances, remembered per pair (`bot_pair` grant on
 * the caller). The level is the Bot's master switch: "never" refuses; any other level still asks
 * for each new pair, because "always" for every Bot would let any Bot read every other Bot's chats.
 * The recipient then works under its own permissions and model; nothing of the caller's carries over.
 */
export function botContactPolicy(input: EvaluationInput, trace: PolicyTrace): PolicyResult {
  const request = input.request;
  const result: PolicyResult = {
    decision: "ask",
    reason: BOT_CONTACT_CONFIRM,
    risk: "normal",
    category: "bot_contact",
    facts: [],
    canRemember: false,
    explanation: [],
  };
  if (request.category !== "bot_contact" || request.target === input.botId)
    return deny(result, "bot_contact_invalid", trace);
  const level = effectiveLevel(input.settings.levels.bot_contact, input.botOverrides?.bot_contact);
  trace.step("level", "permission_level", "info", {
    level,
    source:
      input.permissionSources?.bot_contact ??
      (input.botOverrides?.bot_contact === undefined ? "default" : "bot"),
  });
  if (level === "never") return deny(result, "permission_never", trace, "level");
  const scope = {
    kind: "bot_pair" as const,
    botId: request.target,
    access: request.operation,
  };
  // The scope stays on the result whether or not a grant answers it, like every other grant
  // category: the call is re-judged after its card and again right before it runs, and a scope
  // that vanished once "allow" / "always allow" was stored read as a changed call and was refused.
  result.canRemember = true;
  result.grantScope = scope;
  // Only the Bot's own direct-chat grants count: a pair allowance never comes from a group.
  const held = (grants: EvaluationInput["grants"]) =>
    !!grants?.some(
      (grant) =>
        grant.revokedAt === null &&
        !grant.groupId &&
        grant.botId === input.botId &&
        grant.category === "bot_contact" &&
        grant.scope.kind === "bot_pair" &&
        grant.scope.botId === scope.botId &&
        grant.scope.access === scope.access,
    );
  if (held(input.grants)) {
    result.decision = "allow";
    result.reason = "bot_contact_remembered";
  } else if (held(input.runGrants)) {
    // Allowed once on a card earlier in this turn.
    result.decision = "allow";
    result.reason = "run_grant_matched";
  }
  return trace.result(result, "grant");
}
