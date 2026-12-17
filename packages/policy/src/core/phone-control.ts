import type { ApprovalFact } from "@pibot/protocol-base";
import { createPolicyTrace, type PolicyTrace } from "./explain.ts";
import type { EvaluationInput, PolicyResult, PolicyStep } from "./types.ts";

/** Commitments a phone step can make; the remote capability recognises them on the screen. */
export const PHONE_CONTROL_RISKS = [
  "send",
  "pay",
  "order",
  "delete",
  "call",
  "install",
  "link",
  "settings",
] as const;
export type PhoneControlRisk = (typeof PHONE_CONTROL_RISKS)[number];
/** Reason of a phone step that always needs the person, whatever the level or YOLO. */
export const PHONE_COMMIT_CONFIRMATION = "phone_commit_confirmation";

type PhoneControlRequest = Extract<EvaluationInput["request"], { category: "phone_control" }>;

/**
 * Operating a phone, judged like operating the computer: "never" refuses, "ask" asks (the card's
 * "allow in this conversation" then covers this Bot's ordinary steps on this phone), "always" lets
 * ordinary steps through.
 * Banking / wallet / password apps, password and code fields and unsafe links are refused at
 * every level. A step that sends, pays, orders, deletes, calls, installs, follows a link out of
 * the app or changes settings is dangerous: it asks every time, and neither YOLO, the
 * conversation consent nor a remembered answer covers it.
 */
export function phoneControlPolicy(
  input: EvaluationInput & { request: PhoneControlRequest },
  trace: PolicyTrace = createPolicyTrace(),
): PolicyResult {
  if (!trace.steps.length) trace.step("category", "phone_control", "info");
  const request = input.request;
  const facts: ApprovalFact[] = (request.risks ?? []).map((risk) => ({
    kind: "warning",
    value: `phone_risk_${risk}`,
    risk: "danger",
  }));
  const result = (
    decision: PolicyResult["decision"],
    reason: string,
    axis: PolicyStep["axis"],
    risk: PolicyResult["risk"] = "normal",
  ): PolicyResult =>
    trace.result(
      { decision, reason, risk, facts, canRemember: false, category: "phone_control" },
      axis,
    );
  if (request.blocked) return result("deny", `phone_${request.blocked}`, "boundary");
  const level = input.botOverrides?.phone_control ?? input.settings.levels.phone_control;
  trace.step("level", "permission_level", "info", {
    level,
    source:
      input.permissionSources?.phone_control ??
      (input.botOverrides?.phone_control === undefined ? "default" : "bot"),
  });
  if (level === "never") return result("deny", "permission_never", "level");
  if (request.operation !== "screen" && request.risks?.length)
    return result("ask", PHONE_COMMIT_CONFIRMATION, "boundary", "danger");
  if (level === "always") return result("allow", "permission_always", "level");
  return Object.assign(
    result("ask", "permission_ask", "level"),
    request.phone ? { phone: request.phone } : {},
  );
}
