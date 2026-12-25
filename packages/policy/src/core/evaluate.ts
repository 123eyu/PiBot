import { evaluateComputer } from "../targets/computer.ts";
import { agentDelegationPolicy } from "./agent-delegation.ts";
import { ownBackgroundDecision } from "./background-decision.ts";
import { botContactPolicy } from "./bot-contact.ts";
import { commandNetwork, isSensitiveWorkplace } from "./command-consent.ts";
import { createPolicyTrace, explainPolicyResult } from "./explain.ts";
import { externalOwnerOnly, externalRequestDecision } from "./external-request.ts";
import { finish } from "./finish.ts";
import { intrinsicDecision } from "./intrinsic-decisions.ts";
import { jev } from "./jev.ts";
import { effectiveLevel } from "./levels.ts";
import { memoryWritePolicy } from "./memory-write.ts";
import { applyMessengerGroup } from "./messenger-group.ts";
import { applyOutsideReads, applyShareGate, noteWholeFolder } from "./outside-read-consent.ts";
import { phoneControlPolicy } from "./phone-control.ts";
import { piManagerPolicy } from "./pi-manager.ts";
import { preparePolicyFacts } from "./prepare-facts.ts";
import { parseInput } from "./request-input.ts";
import { applyRoutineKeyRead } from "./routine-key-read.ts";
import {
  AFTER_UNTRUSTED_STEP,
  isReadonlyOrBuildCommand,
  isVerifiedSandbox,
  PROJECT_TRUST_REASON,
  SANDBOX_CONTAINED_REASON,
} from "./sandbox-level1.ts";
import type { CommandAnalysis, EvaluationInput, PolicyOptions, PolicyResult } from "./types.ts";
import { applyYolo } from "./yolo.ts";

export { effectiveLevel } from "./levels.ts";

export function createEvaluator(
  options: PolicyOptions,
  analyze: (
    command: string,
    platform?: PolicyOptions["platform"],
    home?: string,
  ) => CommandAnalysis,
) {
  const decide = judge(options, analyze);
  const tagUntrusted = (raw: EvaluationInput, result: PolicyResult): PolicyResult => {
    if (!raw.afterUntrustedContent || result.decision !== "ask") return result;
    const tagged: PolicyResult = {
      ...result,
      ...(raw.afterUntrustedContent.source
        ? { afterUntrustedSource: raw.afterUntrustedContent.source }
        : {}),
    };
    return explainPolicyResult(tagged, "boundary", AFTER_UNTRUSTED_STEP, "info");
  };
  // YOLO is one more input of the single gate, applied to the final decision.
  return async (raw: EvaluationInput): Promise<PolicyResult> => {
    if (!raw.externalRequest) {
      const reviewed = await jev.review(
        options.judgment,
        raw.request,
        applyYolo(await decide(raw), raw.yolo === true),
        raw.signal,
        {
          afterUntrusted: !!raw.afterUntrustedContent,
          verifiedSandbox: isVerifiedSandbox(raw.isolation),
          platform: raw.boundary?.location?.platform ?? options.platform,
        },
      );
      return tagUntrusted(raw, reviewed);
    }
    raw.signal.throwIfAborted();
    if (externalOwnerOnly(raw.request))
      return explainPolicyResult(
        {
          decision: "deny",
          reason: "external_request_owner_only",
          risk: "normal",
          facts: [],
          canRemember: false,
        },
        "boundary",
        "external_request_owner_only",
      );
    const result = await decide({
      ...raw,
      yolo: false,
      grants: [],
      conversationWebDomains: [],
      conversationCommands: [],
      taskWebReadAllowed: false,
      rememberedWritePaths: undefined,
    });
    const reviewed = await jev.review(
      options.judgment,
      raw.request,
      externalRequestDecision(result, raw.request),
      raw.signal,
      {
        afterUntrusted: !!raw.afterUntrustedContent,
        verifiedSandbox: isVerifiedSandbox(raw.isolation),
        platform: raw.boundary?.location?.platform ?? options.platform,
      },
    );
    return tagUntrusted(raw, reviewed);
  };
}
function judge(
  options: PolicyOptions,
  analyze: (
    command: string,
    platform?: PolicyOptions["platform"],
    home?: string,
  ) => CommandAnalysis,
) {
  return async (raw: EvaluationInput): Promise<PolicyResult> => {
    raw.signal.throwIfAborted();
    const platform = raw.boundary?.location?.platform ?? options.platform;
    const input = parseInput(raw, platform);
    const effectiveOptions = platform === options.platform ? options : { ...options, platform };
    const trace = createPolicyTrace();
    trace.step("category", input.request.category, "info");
    const intrinsic = intrinsicDecision(input, trace);
    if (intrinsic) return intrinsic;
    if (input.request.category === "computer")
      return evaluateComputer({ ...input, request: input.request }, trace);
    if (input.request.category === "memory") return memoryWritePolicy(input.request);
    if (input.request.category === "phone_control")
      return phoneControlPolicy({ ...input, request: input.request }, trace);
    if (input.request.category === "agent_delegation") return agentDelegationPolicy(input, trace);
    if (input.request.category === "bot_contact")
      return applyMessengerGroup(input, botContactPolicy(input, trace), platform, trace);
    if (
      input.request.category === "bot_management" ||
      input.request.category === "work_dispatch" ||
      input.request.category === "pi_repair" ||
      input.request.category === "settings_change"
    )
      return piManagerPolicy(input, trace);
    // The Bot's own background commands, which the user already approved when they started;
    // listing, reading their output and stopping them reach nothing new.
    if (input.request.category === "background") return ownBackgroundDecision(trace);
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(10_000)]);
    const prepared = await preparePolicyFacts(
      { ...input, signal },
      effectiveOptions,
      analyze,
      trace,
    );
    const guarded = (value: PolicyResult) =>
      noteWholeFolder(
        input,
        applyShareGate(
          input,
          applyOutsideReads(
            input,
            value,
            platform,
            trace,
            effectiveOptions.userHome,
            prepared.outsideFiles,
            prepared.startedIn,
          ),
          trace,
        ),
        platform,
      );
    const result = finish(input, effectiveOptions, prepared, trace);
    applyRoutineKeyRead(input, result, platform, trace);
    applyMessengerGroup(input, result, platform, trace);
    if (input.request.category === "run_command" && result.decision !== "deny") {
      const cmdLevel = effectiveLevel(
        input.settings.levels.run_command,
        input.botOverrides?.run_command,
      );
      const sandboxMode = input.settings.sandboxCommandMode ?? "allow";
      const explicitIsolation = input.isolation;
      const verifiedSandbox = isVerifiedSandbox(explicitIsolation);
      const sensitive = isSensitiveWorkplace(input);
      const containedBase =
        !prepared.outside &&
        !prepared.gitHook &&
        !prepared.gitConfiguration &&
        !input.gitEntries &&
        !input.hostSsh &&
        !input.request.stdin &&
        !input.request.outsideSandbox &&
        !result.facts.some(
          (fact) => fact.kind === "warning" && fact.value === "sandbox_outside_auto",
        ) &&
        !result.outsideWrites?.length &&
        !result.secretUses?.length &&
        result.risk === "normal";
      // Level 1: any command confined inside a verified sandbox (SRT or probed WSL2) runs
      // without asking unless the person selected a stricter sandbox command tier.
      const level1ReasonAllowed =
        result.reason === "permission_ask" ||
        result.reason === "permission_always" ||
        result.reason === "incomplete_analysis" ||
        result.reason === "command_background_confirmation" ||
        (!sensitive && result.reason === "command_install_confirmation");
      const networkBlockedBySensitive = sensitive && result.analysis?.network === true;
      const modePermits =
        sandboxMode === "allow"
          ? level1ReasonAllowed && !networkBlockedBySensitive
          : sandboxMode === "readonly_and_build"
            ? (level1ReasonAllowed || result.reason === "readonly_command") &&
              !networkBlockedBySensitive &&
              !input.request.background &&
              isReadonlyOrBuildCommand(result.analysis, platform)
            : false;
      // The selected command tier is also a floor for the legacy read-only shortcut and
      // ordinary command grants. Apply it before YOLO, task consent, or any auto-release.
      if (
        verifiedSandbox &&
        containedBase &&
        sandboxMode !== "allow" &&
        !modePermits &&
        (level1ReasonAllowed ||
          result.reason === "command_install_confirmation" ||
          (result.decision === "allow" && result.reason !== PROJECT_TRUST_REASON))
      ) {
        result.decision = "ask";
        result.reason = "sandbox_command_confirmation";
        result.canRemember = false;
        delete result.grantScope;
        delete result.scriptScope;
        return guarded(trace.result(result, "boundary"));
      }
      if (verifiedSandbox && cmdLevel !== "never" && containedBase && modePermits) {
        signal.throwIfAborted();
        result.commandNetwork = commandNetwork(input);
        result.decision = "allow";
        result.reason = SANDBOX_CONTAINED_REASON;
        result.canRemember = false;
        delete result.grantScope;
        delete result.scriptScope;
        return guarded(trace.result(result, "boundary"));
      }
      if (
        cmdLevel === "always" &&
        containedBase &&
        !input.request.background &&
        (result.reason === "permission_always" || result.reason === "incomplete_analysis") &&
        (platform !== "win32" || input.wslCommand === true || explicitIsolation === "srt_win") &&
        (await input.commandIsolation?.(signal)) === true
      ) {
        signal.throwIfAborted();
        result.commandNetwork = commandNetwork(input);
        result.decision = "allow";
        result.reason = "sandboxed_command";
        result.canRemember = false;
        delete result.grantScope;
        delete result.scriptScope;
        return guarded(trace.result(result, "boundary"));
      }
    }
    signal.throwIfAborted();
    return guarded(result);
  };
}
