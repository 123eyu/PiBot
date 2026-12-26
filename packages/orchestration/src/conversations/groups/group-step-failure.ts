import type { Run } from "@pibot/protocol-base";
import { MessagesRepo, ToolCallsRepo } from "@pibot/storage";
import type { GroupService } from "./group-service.ts";

/**
 * The run ended its turn because what it read no longer fit its context (three compactions in a
 * row without progress). Returns the redacted files it was reading ("" when none were recorded),
 * or undefined for any other ending.
 */
export function contextFullReading(service: GroupService, run: Run | undefined) {
  if (run?.status !== "done") return undefined;
  const usage = new MessagesRepo(service.deps.db).get(run.messageId)?.usage;
  const pause =
    usage && typeof usage === "object" && !Array.isArray(usage) ? usage.executionPause : undefined;
  if (!pause || typeof pause !== "object" || Array.isArray(pause)) return undefined;
  if (pause.observation !== "compaction_no_progress") return undefined;
  return typeof pause.reads === "string"
    ? service.deps.redactor.redact(pause.reads).slice(0, 300)
    : "";
}

function hasTransientAuthCheckFailure(service: GroupService, run: Run): boolean {
  const rows = service.deps.db
    .prepare(
      "SELECT detail FROM audit_log WHERE run_id=? AND kind='policy.denied' ORDER BY id DESC LIMIT 10",
    )
    .all(run.id) as { detail?: unknown }[];
  return rows.some((row) => {
    const text = String(row.detail ?? "");
    return (
      text.includes("policyTimeout") ||
      text.includes("policy_timeout") ||
      text.includes("permission check took too long") ||
      text.includes("权限检查超时") ||
      text.includes("execution check required for authorization did not complete") ||
      text.includes("授权所需的执行端检查未完成")
    );
  });
}

/** A policy denial is a step blocker, not evidence that the shared cost ledger is exhausted. */
export function stepFailureReason(service: GroupService, run: Run | undefined, fallback: string) {
  if (!run) return fallback;
  if (run.status === "error" && run.errorCode === "budget_exhausted") return "budget_exhausted";
  if (run.status === "error" && run.errorCode === "permission_denied") return "permission_denied";
  // The member's own loop stopped only its run; the step names it instead of "interrupted".
  if (run.status === "error" && run.errorCode === "repeated_operation") return "repeated_operation";
  // The request itself no longer fit the model's window: the same overflow as three compactions
  // without progress, so it gets the same plain explanation and the narrower retry.
  if (run.status === "error" && run.errorCode === "context_too_large") return "context_full";
  if (
    run.status === "error" &&
    [
      "agent_auth_failed",
      "agent_login_required",
      "agent_unavailable",
      "agent_unconfirmed",
      "agent_external_request",
      "agent_folder_required",
      "agent_wsl_path_unsupported",
      "agent_version_incompatible",
      "agent_quota",
      "agent_rate_limited",
      "agent_model_unavailable",
      "agent_failed",
    ].includes(run.errorCode ?? "")
  )
    return run.errorCode ?? fallback;
  if (run.status !== "done") return fallback;
  // Retrying the same brief only repeats the same overflow; the card offers a narrower retry.
  if (contextFullReading(service, run) !== undefined) return "context_full";
  const rows = new ToolCallsRepo(service.deps.db).list(run.messageId, { limit: 10 });
  if (
    rows.some((row) => row.status === "error" || row.status === "blocked") &&
    hasTransientAuthCheckFailure(service, run)
  )
    return "policy_timeout";
  return rows[0]?.status === "blocked" ? "permission_denied" : fallback;
}
