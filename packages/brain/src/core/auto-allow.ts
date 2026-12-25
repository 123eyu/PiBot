import { randomUUID } from "node:crypto";
import type { LocalToolCall } from "@pibot/agent";
import {
  DOCKER_PROJECT_SAFE_REASON,
  EDITOR_SESSION_REASON,
  EDITOR_TERMINAL_READONLY_REASON,
  LANGUAGE_PACK_CONFIRM,
  OUTSIDE_FILE_READ_REASON,
  OUTSIDE_LOOK_REASON,
  OUTSIDE_READ_OFFLINE_REASON,
  PERSONAL_FILE_READ_CONFIRM,
  type PolicyResult,
  PROJECT_TRUST_REASON,
  SANDBOX_CONTAINED_REASON,
  SETTINGS_SECURITY_CONFIRM,
  TASK_PREFLIGHT_REASON,
  USER_REFERENCED_REASON,
  WINDOWS_READ_ONLY,
  WORKPLACE_ARTIFACT_OPEN_REASON,
} from "@pibot/policy";
import type { Grant } from "@pibot/protocol-base";
import { BotsRepo } from "@pibot/storage";
import type { LocalService } from "../local-service.ts";
import { auditText, auditToolFields } from "./audit-fields.ts";
import type { ToolRunContext } from "./local-types.ts";
import { toolPermissionCategory } from "./tool-category.ts";

/**
 * Policy reasons that allow a step which used to show a card. Each is audited as an
 * automatic approval (rule 6), with the reason code saying why no one was asked; this includes
 * ACP editor-terminal commands and commands confined to the execution sandbox. The paid image
 * reasons (owner decision 2026-10-23) are a remembered paid_image grant and a routine's paid
 * pre-approval; the second is decided by the image gate, not by policy.
 */
const AUTO_ALLOW_REASONS = new Set([
  "readonly_command",
  WINDOWS_READ_ONLY,
  "sandboxed_command",
  SANDBOX_CONTAINED_REASON,
  OUTSIDE_READ_OFFLINE_REASON,
  OUTSIDE_FILE_READ_REASON,
  USER_REFERENCED_REASON,
  TASK_PREFLIGHT_REASON,
  PROJECT_TRUST_REASON,
  OUTSIDE_LOOK_REASON,
  WORKPLACE_ARTIFACT_OPEN_REASON,
  DOCKER_PROJECT_SAFE_REASON,
  EDITOR_TERMINAL_READONLY_REASON,
  EDITOR_SESSION_REASON,
  "public_web_read",
  "conversation_web_read",
  "run_grant_matched",
  "paid_grant_matched",
  "routine_paid_preapproved",
  "project_notes_reviewed",
  "jev_auto_allowed",
]);

export function isAutoAllowed(result: PolicyResult): boolean {
  if (
    result.reason === SETTINGS_SECURITY_CONFIRM ||
    result.reason === LANGUAGE_PACK_CONFIRM ||
    result.explanation?.some(
      (step) => step.code === SETTINGS_SECURITY_CONFIRM || step.code === LANGUAGE_PACK_CONFIRM,
    )
  )
    return false;
  return result.decision === "allow" && AUTO_ALLOW_REASONS.has(result.reason);
}

/** Same record as a YOLO-resolved card (`auditYolo`), with the policy reason as `reasonCode`. */
export function auditAutoAllow(
  local: LocalService,
  context: ToolRunContext,
  call: Pick<LocalToolCall, "id" | "tool" | "input">,
  result: PolicyResult,
) {
  const { redactor } = local.deps;
  const reviewedImport = result.reason === "project_notes_reviewed";
  const jevAutoAllowed = result.reason === "jev_auto_allowed";
  const jevProbability = jevAutoAllowed
    ? (result as { jevAutoAllowProbability?: number }).jevAutoAllowProbability
    : undefined;
  local.approvals.audit.append({
    botId: context.botId,
    runId: context.runId,
    kind: "approval.resolved",
    summary: reviewedImport
      ? "Allowed in import preview / 已在导入预览中允许"
      : jevAutoAllowed
        ? "Allowed automatically by Jev / Jev 自动允许"
        : "Allowed automatically / 自动允许",
    detail: {
      ...auditToolFields(call, redactor, result, local.deps.capabilityTools),
      botName: auditText(new BotsRepo(local.deps.db).get(context.botId)?.name ?? "Bot", redactor),
      source: context.routineSource ?? context.auditSource ?? "chat",
      ...(context.routineRunId ? { routineRunId: context.routineRunId } : {}),
      toolCallId: call.id,
      decision: "allow",
      remember: false,
      actor: reviewedImport ? "user" : "automatic",
      reasonCode: result.reason,
      ...(typeof jevProbability === "number" &&
      Number.isFinite(jevProbability) &&
      jevProbability >= 0 &&
      jevProbability <= 1
        ? { jevProbability }
        : {}),
      risk: result.risk,
      ...(context.groupId ? { groupId: context.groupId } : {}),
    },
  });
}

/**
 * The user allowed a read or listing outside the workplace on a card. The same folder
 * (and its subfolders) is then allowed for the rest of this run, so one material folder costs
 * one card, not one per file. Reading covers listing; listing never covers reading.
 */
export function allowFolderForRun(
  local: LocalService,
  context: ToolRunContext,
  tool: string,
  result: PolicyResult,
) {
  const scope = result.grantScope;
  const category = result.category ?? toolPermissionCategory(tool, local.deps.capabilityTools);
  // A Bot-to-Bot card allowed once covers the same pair and access for the rest of this run, so
  // listing topics and reading pages of them costs one card, not one per call.
  if (result.canRemember && scope?.kind === "bot_pair" && category === "bot_contact") {
    context.runGrants = [
      ...(context.runGrants ?? []),
      {
        id: randomUUID(),
        botId: context.botId,
        category,
        scope,
        createdAt: new Date().toISOString(),
        revokedAt: null,
      },
    ];
    return;
  }
  // Without "always allow this folder", the next file in a personal folder is a new question.
  if (result.reason === PERSONAL_FILE_READ_CONFIRM) return;
  // Only outside the workplace: inside it, "ask" is the user's own level and stays per call.
  if (!result.canRemember || scope?.kind !== "folder" || result.path?.root) return;
  if (category !== "read_file" && category !== "list_dir") return;
  const createdAt = new Date().toISOString();
  const grants: Grant[] = (category === "read_file" ? ["read_file", "list_dir"] : ["list_dir"]).map(
    (item) => ({
      id: randomUUID(),
      botId: context.botId,
      category: item as Grant["category"],
      scope,
      createdAt,
      revokedAt: null,
    }),
  );
  context.runGrants = [...(context.runGrants ?? []), ...grants];
}
