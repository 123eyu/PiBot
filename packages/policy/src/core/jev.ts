import type { JudgmentPort } from "@pibot/judgment-contract";
import { JEV_REVIEW_REASON } from "./confirmation-reasons.ts";
import { explainPolicyResult } from "./explain.ts";
import type { PolicyRequest, PolicyResult } from "./types.ts";

// Only the final rule-based verdict is eligible for review. Keep hard denials and asks intact.
export const jev = Object.freeze({
  async review(
    port: JudgmentPort | undefined,
    request: PolicyRequest,
    result: PolicyResult,
    signal: AbortSignal,
  ): Promise<PolicyResult> {
    if (!port || result.decision === "deny" || signal.aborted) return result;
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
