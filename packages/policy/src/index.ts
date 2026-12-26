import { createCommandAnalyzer } from "./commands/commands.ts";
import { createEvaluator } from "./core/evaluate.ts";
import { createPolicyTrace } from "./core/explain.ts";
import { preparePolicyFacts } from "./core/prepare-facts.ts";
import { parseInput } from "./core/request-input.ts";
import type { EvaluationInput, Policy, PolicyOptions } from "./core/types.ts";

export { commandNetwork, isSensitiveWorkplace } from "./core/command-consent.ts";
export {
  DISPATCH_FOLDER_CONFIRM,
  DISPATCH_MODEL_CONFIRM,
  WINDOWS_FILE_READ_CONFIRMATION,
} from "./core/confirmation-reasons.ts";
export async function createPolicy(options: PolicyOptions): Promise<
  Policy & {
    prepare(input: EvaluationInput): Promise<import("./core/request-facts.ts").RequestFacts>;
  }
> {
  const analyzer = await createCommandAnalyzer(options);
  const lifetime = new AbortController();
  const evaluate = createEvaluator(options, analyzer.analyze);
  return {
    evaluate: (input) =>
      evaluate({ ...input, signal: AbortSignal.any([input.signal, lifetime.signal]) }),
    analyzeCommand: analyzer.analyze,
    prepare: (raw) =>
      preparePolicyFacts(
        parseInput(
          {
            ...raw,
            signal: AbortSignal.any([raw.signal, lifetime.signal, AbortSignal.timeout(10_000)]),
          },
          raw.boundary?.location?.platform ?? options.platform,
        ),
        options,
        analyzer.analyze,
        createPolicyTrace(),
      ),
    dispose() {
      lifetime.abort();
      analyzer.dispose();
    },
  };
}
export {
  ACCOUNT_CLI_READ_REASON,
  ACCOUNT_CLI_WRITE_REASON,
  type AccountCliClassification,
  classifyAccountCli,
} from "./commands/cli-account-ops.ts";
export { createCommandAnalyzer } from "./commands/commands.ts";
export { DANGEROUS_RULES, dangerousReasons } from "./commands/dangerous.ts";
export {
  DOCKER_PROJECT_SAFE_REASON,
  isProjectScopedDocker,
} from "./commands/docker-safety.ts";
export { powershellCommandNames } from "./commands/powershell-segments.ts";
export {
  describePublishStep,
  detectPublishCommand,
  PUBLISH_COMMAND_REASON,
} from "./commands/publish-commands.ts";
export { isReadonlyCommand, READONLY_PROGRAMS } from "./commands/readonly-programs.ts";
export {
  scriptLanguage,
  skillInterpreterRuntime,
  skillTokenScript,
  windowsSkillScript,
} from "./commands/scripts.ts";
export { windowsReadShape } from "./commands/windows-approval-shape.ts";
export {
  detectWindowsSystemTlsCommand,
  WINDOWS_TLS_OUTSIDE_SANDBOX_REASON,
  type WindowsSystemTlsMatch,
} from "./commands/windows-tls.ts";
export { agentLaunchPolicy } from "./core/agent-launch.ts";
export * from "./core/browser-publish.ts";
export { commandLiteralPaths } from "./core/command-path-risk.ts";
export {
  BOT_SEND_CONFIRMATION_REASON,
  BROAD_LISTING_CONFIRM,
  JEV_AUTO_ALLOW_REASON,
  LANGUAGE_PACK_CONFIRM,
  MESSAGE_COMMAND_CONFIRM,
  OUTWARD_STEP_CONFIRM,
  PERSON_VALUE_CONFIRM,
  PERSONAL_FILE_READ_CONFIRM,
  PRIVATE_NETWORK_REASON,
  REPEAT_PRESS_CONFIRM,
  SETTINGS_SECURITY_CONFIRM,
  WINDOWS_ORDINARY_COMMAND,
  WINDOWS_READ_ONLY,
  WINDOWS_REQUIRES_APPROVAL,
} from "./core/confirmation-reasons.ts";
export {
  CONNECTION_CONFIRMATION_REASON,
  CONNECTION_READ_ONLY_REASON,
  type ConnectorCallTarget,
  connectionConfirmation,
  connectionUnattendedAllowed,
  connectionWriteRememberable,
  connectorCallRequest,
  effectiveConfirmationMode,
  mustAskNow,
  REVEAL_CONFIRMATION_REASON,
  yoloMustAsk,
} from "./core/connection-confirmation.ts";
export * from "./core/connector-network.ts";
export {
  applyEditorTerminal,
  EDITOR_SESSION_REASON,
  EDITOR_TERMINAL_READONLY_REASON,
  EDITOR_TERMINAL_UNISOLATED,
  editorSessionShape,
  editorTerminalReadonly,
} from "./core/editor-terminal.ts";
export { createEvaluator, effectiveLevel } from "./core/evaluate.ts";
export {
  createPolicyTrace,
  explainPolicyResult,
  type PolicyTrace,
  recordPolicyStep,
} from "./core/explain.ts";
export {
  EXTERNAL_AGENT_EXPLICIT_ALWAYS_REQUIRED,
  externalAgentPermissionDenial,
} from "./core/external-agent-permission.ts";
export * from "./core/git-configuration.ts";
export { GIT_CONFIGURATION_CONFIRMATION_REASON } from "./core/git-configuration-policy.ts";
export { GIT_ENTRY_CONFIRMATION_REASON } from "./core/git-entry-policy.ts";
export { GIT_HOOK_CONFIRMATION_REASON } from "./core/git-hook-policy.ts";
export { GIT_HOOKS_PATH_CONFIRMATION_REASON } from "./core/git-hooks-path-policy.ts";
export { jev } from "./core/jev.ts";
export {
  avoidsPiBotCapability,
  isSensitiveMemoryText,
  MEMORY_CAPABILITY_AVOIDANCE_REASON,
  MEMORY_INFERRED_REASON,
  type MemoryWriteFacts,
  type MemoryWriteOperation,
  type MemoryWriteOrigin,
  memoryWritePolicy,
} from "./core/memory-write.ts";
export {
  type ConversationCommand,
  outsideEffect,
  windowsLiteralAnalysis,
} from "./core/outside-effect.ts";
export { looksLikeKeyFile } from "./core/outside-read.ts";
export {
  isLocalServiceHost,
  OUTSIDE_FILE_READ_REASON,
  OUTSIDE_READ_NETWORK_REASON,
  OUTSIDE_READ_OFFLINE_REASON,
  OUTSIDE_SHARE_REASON,
  USE_PRIVATE_TEMP_REASON,
} from "./core/outside-read-reasons.ts";
export {
  automaticOutsidePatterns,
  automaticOutsideShape,
  CONVERSATION_COMMAND_REASON,
  fixedOutsideCommand,
  LISTED_OUTSIDE_SANDBOX_REASON,
  type ListedFilter,
  LOCAL_SERVICE_REASON,
  listedOutsideFilters,
  OUTSIDE_LOOK_REASON,
  OUTSIDE_SANDBOX_REASON,
  type OutsideSandboxFacts,
  soleInvokedProgram,
} from "./core/outside-sandbox.ts";
export {
  OUTSIDE_WRITE_DENIED_REASON,
  OUTSIDE_WRITE_REASON,
  PROTECTED_PATH_REASON,
} from "./core/outside-write.ts";
export {
  PHONE_COMMIT_CONFIRMATION,
  PHONE_CONTROL_RISKS,
  type PhoneControlRisk,
} from "./core/phone-control.ts";
export { ACP_CREATE_CONFIRM, DISPATCH_AUTO_APPROVE_OFFER } from "./core/pi-manager.ts";
export { allowResidentModelSettings } from "./core/resident-model-settings.ts";
export {
  applyRoutineAutoApprove,
  ROUTINE_AUTO_APPROVE_NOT_COVERED,
  ROUTINE_AUTO_APPROVE_REASON,
  ROUTINE_DOMAIN_APPROVAL_REASON,
  type RoutineAutoApproveOptions,
} from "./core/routine-auto-approve.ts";
export {
  AFTER_UNTRUSTED_STEP,
  type CommandIsolationKind,
  isReadonlyOrBuildCommand,
  isVerifiedSandbox,
  PROJECT_TRUST_REASON,
  SANDBOX_CONTAINED_REASON,
  TASK_PREFLIGHT_REASON,
  USER_GLOBAL_REGISTRY_REASON,
  USER_REFERENCED_REASON,
  WORKPLACE_ARTIFACT_OPEN_REASON,
} from "./core/sandbox-level1.ts";
export { pinnedScriptFile, scriptPinnedScope } from "./core/script-consent.ts";
export type * from "./core/types.ts";
export {
  applyWindowsCommandConsent,
  applyYolo,
  YOLO_NOT_COVERED,
  YOLO_REASON,
} from "./core/yolo.ts";
export { describeProgram, type ProgramLabel } from "./display/plain-labels.ts";
export { createGrantScope, matchesGrant, siteCovers } from "./grants/grants.ts";
export {
  isPublicRoutineDomain,
  matchesRoutineComputerApps,
  matchesRoutinePreauth,
  nonRememberableReason,
  preauthInvalidReason,
  preauthorizableOperation,
  routineCommandPreauthDomains,
} from "./grants/routine-preauth.ts";
export {
  canonicalPath,
  containsPath,
  expandHome,
  nodeFileSystem,
  resolvePath,
} from "./paths/paths.ts";
export { protectedPaths } from "./paths/protected-paths.ts";
export { browserSecretPolicy } from "./secrets/browser-secret-policy.ts";
export {
  SECRET_ROUTINE_GRANT_MATCHED,
  type SecretUsePolicyInput,
  secretUsePolicy,
} from "./secrets/secret-use.ts";
export { secretWriteOutDenied } from "./secrets/secret-write-out.ts";
export {
  CHINA_MIRROR_HOSTS,
  CODE_HOSTING_HOSTS,
  describeWebsite,
  isModelDataHost,
  isSandboxDefaultAllowedHost,
  isTelemetryHost,
  MODEL_DATA_HOSTS,
  PACKAGE_REGISTRY_HOSTS,
  SANDBOX_DEFAULT_ALLOWED_HOSTS,
  TELEMETRY_DENY_HOSTS,
  TOOLCHAIN_DOWNLOAD_HOSTS,
  type WebsiteLabel,
} from "./targets/network-lists.ts";
export {
  browserPrivateNetworkHost,
  browserPrivateOrigin,
  isApprovablePrivateIp,
  isCloudMetadataAddress,
  isCloudMetadataHost,
  isLoopbackOrUnspecifiedAddress,
  matchesPibotServiceEndpoint,
  privateCommandHosts,
  privateNetworkHost,
  privateNetworkOrigin,
} from "./targets/private-network.ts";
