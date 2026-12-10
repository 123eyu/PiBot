import { createPolicyTrace } from "./explain.ts";
import type { PolicyResult } from "./types.ts";

export type MemoryWriteOrigin = "explicit" | "inferred" | "execution" | "dream";
export type MemoryWriteOperation = "add" | "update" | "remove" | "move" | "project_file";

export interface MemoryWriteFacts {
  text?: string;
  afterUntrusted?: boolean;
  scope?: "user" | "bot" | "group" | "project";
  origin?: MemoryWriteOrigin;
  operation?: MemoryWriteOperation;
  projectFile?: boolean;
  crossScopeMove?: boolean;
  permanentDelete?: boolean;
}

// Bounded deterministic heuristics request consent; they do not classify or retain medical data.
const sensitive = [
  /(?:sk-|gh[pousr]_|github_pat_|AKIA|ASIA)[A-Za-z0-9_-]{12,}/,
  /-----BEGIN (?:[A-Z ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/i,
  /(?:password|passwd|api[ _-]?key|access[ _-]?token|secret|密码|口令|密钥|令牌)\s*(?:is\b|是|为|[:=：])\s*\S+/i,
  /\b\d{17}[\dXx]\b|\b\d{3}-\d{2}-\d{4}\b/,
  /(?:身份证|证件号|护照号|passport(?:\s+(?:number|no\.?))?|social security)\s*(?:是|为|[:=：#])?\s*[A-Za-z0-9-]{5,}/i,
  /(?:诊断|病史|病历|患有|过敏|用药|服药|抑郁症|糖尿病|高血压|怀孕|癌症|HIV|medical history|diagnos(?:is|ed)|allerg(?:y|ic)|medication|diabet(?:es|ic)|pregnan(?:t|cy)|cancer|blood pressure)/i,
];

export function isSensitiveMemoryText(text: string | undefined): boolean {
  return !!text && sensitive.some((pattern) => pattern.test(text));
}

/** A memory the Bot inferred (not the person's words) waits for the person in every mode. */
export const MEMORY_INFERRED_REASON = "memory_inferred_unconfirmed";
/** A memory telling Bots to stop using one of Pi Bot's own capabilities. */
export const MEMORY_CAPABILITY_AVOIDANCE_REASON = "memory_capability_avoidance";

// Pi Bot's own safety and browser machinery. A few timeouts once led a Bot to note "the browser
// extension route fails, don't use it", which every Bot then obeyed: failures belong in
// diagnostics, where they can be fixed, not in memory, where they quietly disable a feature.
const capability = /extension|sandbox|approv|permission|yolo|扩展|沙箱|审批|授权|权限|批准|确认卡/i;
const avoidance =
  /\b(?:do(?:n'?t| not)|never|avoid|stop|skip|no longer)\b|\bfail|\bbroken\b|\bnot work|\bunavailable\b|\btime(?:s|d)? ?out|不要|别再?|避免|不再|禁用|跳过|不能用|用不了|不可用|走不通|失败|超时|坏了|无效/i;

/** Whether a note tells Bots to avoid an extension, the sandbox, approvals or similar. */
export function avoidsPiBotCapability(text: string | undefined): boolean {
  return !!text && capability.test(text) && avoidance.test(text);
}

/**
 * The same decision guards tool dispatch, background extraction, automatic acceptance,
 * cross-scope moves, project-file projection and permanent deletion.
 */
export function memoryWritePolicy(facts: MemoryWriteFacts): PolicyResult {
  const isSensitive = isSensitiveMemoryText(facts.text);
  const inferred =
    facts.origin === "inferred" || facts.origin === "execution" || facts.origin === "dream";
  const warnings: PolicyResult["facts"] = [];
  if (facts.scope === "user") warnings.push({ kind: "warning", value: "memory_scope_user" });
  if (inferred) warnings.push({ kind: "warning", value: "memory_low_confidence" });

  const avoidsCapability =
    facts.operation !== "remove" && !facts.permanentDelete && avoidsPiBotCapability(facts.text);
  // Inferred sensitive material, and an inferred rule against Pi Bot's own capabilities, is
  // never persisted or proposed.
  if (inferred && (isSensitive || avoidsCapability)) {
    return createPolicyTrace().result(
      {
        decision: "deny",
        reason: isSensitive ? "memory_inferred_sensitive" : MEMORY_CAPABILITY_AVOIDANCE_REASON,
        risk: "normal",
        facts: warnings,
        canRemember: false,
      },
      "boundary",
    );
  }

  const reason = facts.afterUntrusted
    ? "memory_after_untrusted"
    : isSensitive
      ? "memory_sensitive"
      : facts.crossScopeMove || facts.operation === "move"
        ? "memory_cross_scope_move"
        : facts.projectFile || facts.operation === "project_file"
          ? "memory_project_file"
          : facts.permanentDelete || facts.operation === "remove"
            ? "memory_permanent_delete"
            : avoidsCapability
              ? MEMORY_CAPABILITY_AVOIDANCE_REASON
              : // Not the person's words: proposed for confirmation, never applied on its own.
                facts.origin === "inferred" || facts.origin === "execution"
                ? MEMORY_INFERRED_REASON
                : "bot_owned_memory";

  return createPolicyTrace().result(
    {
      decision: reason === "bot_owned_memory" ? "allow" : "ask",
      reason,
      risk: "normal",
      facts: warnings,
      canRemember: false,
    },
    "boundary",
  );
}
