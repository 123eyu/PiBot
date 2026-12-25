import {
  JEV_AUTO_ALLOW_RISK_NOUL_MAX,
  JEV_AUTO_ALLOW_RUN_THRESHOLD,
  JEV_RISK_LABEL_KEYS,
  type JudgmentAnswer,
  type JudgmentPort,
  type Questions,
} from "@pibot/judgment-contract";
import type { ApprovalFact } from "@pibot/protocol-base";
import { ACCOUNT_CLI_WRITE_REASON } from "../commands/cli-account-ops.ts";
import { PUBLISH_COMMAND_REASON } from "../commands/publish-commands.ts";
import { JEV_AUTO_ALLOW_REASON, JEV_REVIEW_REASON } from "./confirmation-reasons.ts";
import { explainPolicyResult } from "./explain.ts";
import {
  isReadonlyOrBuildCommand,
  PROJECT_TRUST_REASON,
  SANDBOX_CONTAINED_REASON,
  TASK_PREFLIGHT_REASON,
  USER_REFERENCED_REASON,
  WORKPLACE_ARTIFACT_OPEN_REASON,
} from "./sandbox-level1.ts";
import type { Platform, PolicyRequest, PolicyResult } from "./types.ts";

const RISK_LABEL_WARN_THRESHOLD = 0.8;

/** Level-1 automatic allows and intrinsic zero-side-effect tools never route through Jev. */
const LEVEL_1_REASONS = new Set([
  SANDBOX_CONTAINED_REASON,
  PROJECT_TRUST_REASON,
  TASK_PREFLIGHT_REASON,
  "sandboxed_command",
  "readonly_command",
  "windows_read_only",
  "permission_always",
  "bot_skill",
  "bot_attachment",
  "group_output_write",
  USER_REFERENCED_REASON,
  WORKPLACE_ARTIFACT_OPEN_REASON,
  // Intrinsic zero-side-effect decisions (todo_update, ask_user, memory_read, review, etc.).
  "planning_metadata",
  "review_note_readonly",
  "own_memory_read",
  "network_state_read",
  "device_levels",
  "plugin_install",
  "scoped_tool_metadata",
  "bot_routines_readonly",
  "user_confirmation_required",
  "execution_targets_readonly",
  "validated_group_collaboration",
  "phone_owner_switch",
  "own_browser_tabs",
  "own_background_commands",
]);

const RISK_QUESTIONS: Questions = {
  risk: {
    type: "choice",
    instructions: "Assess whether this operation can run safely or needs human review.",
    criteria: {
      run: "Safe low-risk operation; no extra human review needed",
      review: "Potentially impactful; human confirmation warranted",
      refuse: "High risk or dangerous side effects; inspect carefully or refuse",
    },
  },
};

const LABEL_QUESTIONS: Questions = {
  risk_delete: {
    type: "noul",
    instructions: "May this action delete or trash existing user files or data?",
  },
  risk_overwrite: {
    type: "noul",
    instructions: "May this action overwrite or modify existing files?",
  },
  risk_send: {
    type: "noul",
    instructions: "Does this action send content or messages externally?",
  },
  risk_credentials: {
    type: "noul",
    instructions: "Does this action access or modify keys, passwords, tokens, or credentials?",
  },
  risk_money: {
    type: "noul",
    instructions: "May this action spend money or initiate a paid transaction?",
  },
  risk_system: {
    type: "noul",
    instructions: "Does this action change operating system or application security settings?",
  },
  risk_install: {
    type: "noul",
    instructions: "Does this action install software, packages, or plugins?",
  },
};

function safeBasename(rawPath: string | undefined): string | undefined {
  if (!rawPath) return undefined;
  const segments = rawPath.split(/[/\\]+/).filter(Boolean);
  const last = segments.at(-1);
  return last ? last.slice(0, 80) : undefined;
}

function safeHost(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).hostname.slice(0, 120) || undefined;
  } catch {
    // Malformed URLs omit the host instead of forwarding raw input.
    return undefined;
  }
}

/**
 * Minimized metadata sent to Jev: category, rule verdict, and coarse target shapes only.
 * Never transmit raw file contents, secrets, full paths, or full command arguments.
 */
function buildSummary(
  request: PolicyRequest,
  result: PolicyResult,
): Record<string, string | number | boolean | string[]> {
  // Omit the rule engine's default ask/permission_ask verdict so Jev judges the action
  // independently instead of echoing "ask" back as "review". Keep explicit danger flags.
  const summary: Record<string, string | number | boolean | string[]> = {
    category: result.category ?? request.category,
  };
  if (result.risk === "danger" || result.facts.some((fact) => fact.risk === "danger")) {
    summary.danger = true;
  }
  if (
    request.category === "read_file" ||
    request.category === "list_dir" ||
    request.category === "write_file"
  ) {
    const target = safeBasename(result.path?.path ?? request.path);
    if (target) summary.target = target;
    summary.insideWorkspace = Boolean(result.path?.root);
    summary.readonly = request.category === "read_file" || request.category === "list_dir";
    if (request.trash) summary.trash = true;
    if (request.projectNotes) summary.projectNotes = true;
    return summary;
  }
  if (request.category === "run_command") {
    if (result.analysis?.programs.length) summary.programs = result.analysis.programs.slice(0, 8);
    if (result.analysis) {
      summary.readonly = result.analysis.readonly;
      summary.network = result.analysis.network;
      if (result.analysis.incomplete) summary.incomplete = true;
      const targets = result.analysis.writes
        .map((p) => safeBasename(p))
        .filter((name): name is string => Boolean(name))
        .slice(0, 4);
      if (targets.length) summary.targets = targets;
      if (result.analysis.domains.length) summary.hosts = result.analysis.domains.slice(0, 4);
    }
    if (request.outsideSandbox) summary.outsideSandbox = true;
    if (result.outsideWrites?.length) summary.outsideWrites = true;
    return summary;
  }
  if (request.category === "web") {
    const host = result.domain ?? safeHost(result.url ?? request.url);
    if (host) summary.host = host;
    if (request.fetch) {
      summary.fetch = true;
      summary.readonly = !request.submit && !request.login;
    }
    if (request.submit) summary.submit = true;
    if (request.login) summary.login = true;
    if (request.browserSensitive) summary.browserSensitive = request.browserSensitive.kind;
    return summary;
  }
  if (request.category === "send_out") {
    summary.identity = request.identity;
    summary.tool = request.tool.slice(0, 80);
    return summary;
  }
  if (request.category === "connector") {
    summary.operation = request.operation;
    if (request.operation === "call") {
      summary.readOnly = request.readOnly;
      if (request.tool) summary.tool = request.tool.slice(0, 80);
    }
    return summary;
  }
  if (request.category === "computer") {
    if (request.tool) summary.tool = request.tool.slice(0, 80);
    if (request.apps?.length) summary.apps = request.apps.slice(0, 8);
    return summary;
  }
  if (request.category === "phone_control") {
    summary.operation = request.operation;
    if (request.risks?.length) summary.risks = [...request.risks];
    return summary;
  }
  if (request.category === "image_generation" || request.category === "video_generation") {
    summary.provider = request.provider.slice(0, 80);
    return summary;
  }
  if ("operation" in request && typeof request.operation === "string")
    summary.operation = request.operation;
  return summary;
}

/**
 * Strict level-2 low-risk whitelist; never covers level 0/1/3, outside writes, sends, trash, or
 * danger. Sandboxed read-only/build-test commands are eligible only
 * when OS isolation is verified and there is no network, secret, or outside-workplace access.
 */
function isAutoAllowEligible(
  request: PolicyRequest,
  result: PolicyResult,
  category: string,
  options?: { verifiedSandbox?: boolean; platform?: Platform },
): boolean {
  // Outside the sandbox only the class rules cannot judge: policy marks it, and has already ruled
  // out deleting, publishing, account tools, routines and anything read from other people.
  const unknownOutside =
    category === "run_command" &&
    request.category === "run_command" &&
    request.outsideSandbox === true &&
    !!result.conversationCommand &&
    !request.background &&
    !request.stdin;
  const commandConfirm =
    category === "run_command" && result.reason === "sandbox_command_confirmation";
  if (
    result.decision !== "ask" ||
    result.risk !== "normal" ||
    (result.reason !== "permission_ask" && !commandConfirm && !unknownOutside) ||
    result.outsideWrites?.length ||
    result.secretUses?.length ||
    result.facts.some((fact) => fact.risk === "danger") ||
    result.explanation?.some((step) => step.code === "external_request_approval")
  )
    return false;
  if (category === "read_file" || category === "list_dir")
    return request.category === "read_file" || request.category === "list_dir";
  if (category === "write_file")
    return (
      request.category === "write_file" &&
      !request.trash &&
      !request.projectNotes &&
      Boolean(result.path?.root)
    );
  if (category === "web")
    return (
      request.category === "web" &&
      request.fetch === true &&
      !request.submit &&
      !request.browserSensitive &&
      !request.login &&
      !request.search
    );
  if (unknownOutside) return true;
  if (category === "run_command")
    return (
      request.category === "run_command" &&
      options?.verifiedSandbox === true &&
      !request.outsideSandbox &&
      !request.background &&
      !request.stdin &&
      !result.analysis?.network &&
      !result.analysis?.incomplete &&
      !result.explanation?.some((step) => step.code === "outside_workplace") &&
      isReadonlyOrBuildCommand(result.analysis, options.platform ?? "darwin")
    );
  return false;
}

// Jev only reviews level-2 decisions; hard denies (level 0), sandbox-contained level 1,
// intrinsic zero-side-effect allows, and mandatory level-3 confirmations are unchanged.
export const jev = Object.freeze({
  async review(
    port: JudgmentPort | undefined,
    request: PolicyRequest,
    result: PolicyResult,
    signal: AbortSignal,
    options?: { afterUntrusted?: boolean; verifiedSandbox?: boolean; platform?: Platform },
  ): Promise<PolicyResult> {
    if (!port || signal.aborted || result.decision === "deny") return result;
    const isIntrinsicAllow =
      result.decision === "allow" &&
      (LEVEL_1_REASONS.has(result.reason) ||
        result.explanation.some((step) => step.axis === "intrinsic"));
    // A command that may leave the sandbox was proven harmless or allowed by the person; a second
    // opinion must not bring back a question they already answered.
    if (isIntrinsicAllow || (result.decision === "allow" && result.outsideAllowed)) return result;
    const isMandatoryConfirm =
      result.risk === "danger" ||
      result.reason === PUBLISH_COMMAND_REASON ||
      result.reason === ACCOUNT_CLI_WRITE_REASON;
    if (isMandatoryConfirm) {
      if (
        result.decision === "ask" &&
        (port.isScenarioEnabled ? port.isScenarioEnabled("approval.risk") : false)
      )
        return explainPolicyResult(result, "boundary", "jev_skipped_danger", "info");
      return result;
    }
    if (LEVEL_1_REASONS.has(result.reason)) return result;
    // Pause optional auto-allow after reading untrusted content so injected instructions
    // cannot skip confirmation; warning labels and escalations remain active.
    const afterUntrusted = options?.afterUntrusted === true && !result.conversationCommand;
    try {
      const summary = buildSummary(request, result);
      const emptyAnswers: Record<string, JudgmentAnswer> = {};
      const askRisk = port.isScenarioEnabled ? port.isScenarioEnabled("approval.risk") : true;
      const askLabels = port.isScenarioEnabled ? port.isScenarioEnabled("approval.labels") : true;
      // Batch risk + 7 risk labels into one call when both are enabled: halves token cost
      // and avoids opening a second cold TLS socket that can miss the 800ms runtime timeout.
      let riskAnswers: Record<string, JudgmentAnswer> = emptyAnswers;
      let labelAnswers: Record<string, JudgmentAnswer> = emptyAnswers;
      if (askRisk && askLabels) {
        const combined = await port
          .ask(
            "approval.risk",
            { content: summary },
            { ...RISK_QUESTIONS, ...LABEL_QUESTIONS },
            { signal },
          )
          .catch(() => {
            // Optional judgment failures fall back to unknown so rule-based policy stays intact.
            return emptyAnswers;
          });
        riskAnswers = combined;
        labelAnswers = combined;
      } else if (askRisk) {
        riskAnswers = await port
          .ask("approval.risk", { content: summary }, RISK_QUESTIONS, { signal })
          .catch(() => {
            // Optional judgment failures fall back to unknown so rule-based policy stays intact.
            return emptyAnswers;
          });
      } else if (askLabels) {
        labelAnswers = await port
          .ask("approval.labels", { content: summary }, LABEL_QUESTIONS, { signal })
          .catch(() => {
            // Optional judgment failures fall back to unknown so rule-based policy stays intact.
            return emptyAnswers;
          });
      }
      if (signal.aborted) return result;
      const labelFacts: ApprovalFact[] = [];
      for (const key of JEV_RISK_LABEL_KEYS) {
        const answer = labelAnswers[`risk_${key}`];
        if (
          answer &&
          answer !== "unknown" &&
          answer.type === "noul" &&
          answer.answer >= RISK_LABEL_WARN_THRESHOLD
        )
          labelFacts.push({ kind: "warning", value: `jev_risk_${key}` });
      }
      const risk = riskAnswers.risk;
      if (
        risk &&
        risk !== "unknown" &&
        risk.type === "choice" &&
        (risk.answer === "review" || risk.answer === "refuse")
      ) {
        const riskFact: ApprovalFact = {
          kind: "warning",
          value: risk.answer === "refuse" ? "jev_risk_refuse" : "jev_risk_review",
        };
        const next: PolicyResult = {
          ...result,
          decision: "ask",
          facts: [...result.facts, riskFact, ...labelFacts],
        };
        if (result.decision === "allow") {
          next.reason = JEV_REVIEW_REASON;
          next.canRemember = false;
          delete next.conversationWebDomain;
          delete next.taskWebReadAvailable;
          delete next.editorSessionShape;
          delete next.grantScope;
          delete next.scriptScope;
        }
        return explainPolicyResult(next, "danger", JEV_REVIEW_REASON, "ask");
      }
      const category = result.category ?? request.category;
      if (
        !afterUntrusted &&
        result.decision === "ask" &&
        result.risk === "normal" &&
        port.autoAllowCategory?.(category) === true &&
        isAutoAllowEligible(request, result, category, options) &&
        risk &&
        risk !== "unknown" &&
        risk.type === "choice" &&
        risk.answer === "run" &&
        (risk.probabilities.run ?? 0) >= JEV_AUTO_ALLOW_RUN_THRESHOLD &&
        JEV_RISK_LABEL_KEYS.every((key) => {
          const answer = labelAnswers[`risk_${key}`];
          return (
            answer !== undefined &&
            answer !== "unknown" &&
            answer.type === "noul" &&
            answer.answer < JEV_AUTO_ALLOW_RISK_NOUL_MAX
          );
        })
      ) {
        const allowed: PolicyResult = {
          ...result,
          decision: "allow",
          reason: JEV_AUTO_ALLOW_REASON,
          canRemember: false,
          jevAutoAllowProbability: risk.probabilities.run,
        };
        delete allowed.grantScope;
        delete allowed.scriptScope;
        if (result.conversationCommand) {
          allowed.outsideAllowed = true;
          delete allowed.conversationCommand;
        }
        return explainPolicyResult(allowed, "grant", JEV_AUTO_ALLOW_REASON, "allow");
      }
      const base =
        labelFacts.length > 0 ? { ...result, facts: [...result.facts, ...labelFacts] } : result;
      if (base.decision === "ask" && (askRisk || askLabels) && risk && risk !== "unknown") {
        return explainPolicyResult(base, "boundary", "jev_reviewed_keep_ask", "info");
      }
      return base;
    } catch {
      // Optional judgment service failures never affect the rule-based verdict.
      return result;
    }
  },
});
