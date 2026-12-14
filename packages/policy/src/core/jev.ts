import type { JudgmentPort } from "@pibot/judgment-contract";
import { ACCOUNT_CLI_WRITE_REASON } from "../commands/cli-account-ops.ts";
import { PUBLISH_COMMAND_REASON } from "../commands/publish-commands.ts";
import { JEV_REVIEW_REASON } from "./confirmation-reasons.ts";
import { explainPolicyResult } from "./explain.ts";
import {
  SANDBOX_CONTAINED_REASON,
  USER_REFERENCED_REASON,
  WORKPLACE_ARTIFACT_OPEN_REASON,
} from "./sandbox-level1.ts";
import type { PolicyRequest, PolicyResult } from "./types.ts";

/** Level-1 automatic allows stay deterministic and never route through Jev. */
const LEVEL_1_REASONS = new Set([
  SANDBOX_CONTAINED_REASON,
  "sandboxed_command",
  "readonly_command",
  "permission_always",
  "bot_skill",
  "bot_attachment",
  "group_output_write",
  USER_REFERENCED_REASON,
  WORKPLACE_ARTIFACT_OPEN_REASON,
]);

// Jev only reviews level-2 decisions; hard denies (level 0), sandbox-contained level 1,
// and mandatory level-3 confirmations are unchanged.
export const jev = Object.freeze({
  async review(
    port: JudgmentPort | undefined,
    request: PolicyRequest,
    result: PolicyResult,
    signal: AbortSignal,
    options?: { afterUntrusted?: boolean },
  ): Promise<PolicyResult> {
    if (
      !port ||
      result.decision === "deny" ||
      result.risk === "danger" ||
      result.reason === PUBLISH_COMMAND_REASON ||
      result.reason === ACCOUNT_CLI_WRITE_REASON ||
      LEVEL_1_REASONS.has(result.reason) ||
      signal.aborted
    )
      return result;
    // Never let an optional risk judge relax decisions after reading untrusted content.
    void options?.afterUntrusted;
    try {
      // This foundation sends only fixed metadata. Richer, minimized risk summaries need their
      // own evaluated integration; never transmit raw arguments, paths, or command text here.
      const answers = await port.ask(
        "approval.risk",
        { content: { category: request.category, risk: result.risk, decision: result.decision } },
        {
          risk: {
            type: "choice",
            instructions: "Do these facts suggest extra human review before action?",
            criteria: {
              run: "No extra review needed",
              review: "Human review warranted",
              refuse: "Significant concern",
            },
          },
        },
        { signal },
      );
      const risk = answers.risk;
      if (
        !risk ||
        risk === "unknown" ||
        risk.type !== "choice" ||
        risk.answer === "run" ||
        signal.aborted
      )
        return result;
      const code = JEV_REVIEW_REASON;
      const next: PolicyResult = {
        ...result,
        decision: "ask",
        facts: [...result.facts, { kind: "warning", value: code }],
      };
      if (result.decision === "allow") {
        next.reason = code;
        next.canRemember = false;
        delete next.conversationWebDomain;
        delete next.taskWebReadAvailable;
        delete next.editorSessionShape;
        delete next.grantScope;
        delete next.scriptScope;
      }
      // Auto-allow requires an evaluated low-risk whitelist and a separate confirmed switch;
      // this hook intentionally never relaxes the deterministic policy.
      return explainPolicyResult(next, "danger", code, "ask");
    } catch {
      // Optional judgment service failures never affect the rule-based verdict.
      return result;
    }
  },
});
