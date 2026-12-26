import type { TranslationKey } from "@pibot/i18n";
import type { AgentErrorCode } from "@pibot/protocol";
import type { ChatRequestError } from "./types.ts";

export type GroupOnlyRequestError = "append_target_required";
export type UserFacingErrorCode = AgentErrorCode | ChatRequestError | GroupOnlyRequestError;

export const EXTRA_REQUEST_ERROR_CODES = [
  "busy",
  "uncertain",
  "image_steer_unsupported",
  "attachment_invalid",
  "scanned_pdf_unsupported",
  "attachment_conversion",
  "attachment_context_full",
  "mention_unresolved",
  "quote_unavailable",
  "topic_busy",
  "append_unavailable",
  "append_full",
  "append_duplicate",
  "append_target_required",
] as const satisfies readonly Exclude<UserFacingErrorCode, AgentErrorCode>[];

export type ErrorActionKind =
  | "retry"
  | "retry_after_quota"
  | "retry_keychain"
  | "open_models"
  | "open_credentials"
  | "open_network"
  | "open_permissions"
  | "open_workplace"
  | "open_remote"
  | "open_agent_settings"
  | "export_logs"
  | "new_topic"
  | "dismiss";

export const ERROR_ACTION_LABELS: Readonly<Record<ErrorActionKind, TranslationKey>> = {
  retry: "errors.action.retry",
  retry_after_quota: "errors.action.retryAfterQuota",
  retry_keychain: "errors.action.retry",
  open_models: "errors.action.openModels",
  open_credentials: "errors.action.openCredentials",
  open_network: "errors.action.openNetwork",
  open_permissions: "errors.action.openPermissions",
  open_workplace: "errors.action.openWorkplace",
  open_remote: "errors.action.openRemote",
  open_agent_settings: "errors.action.openAgentSettings",
  export_logs: "errors.action.exportLogs",
  new_topic: "errors.action.newTopic",
  dismiss: "errors.action.dismiss",
};

export interface ErrorActionSpec {
  readonly textKey: TranslationKey;
  readonly primaryAction: ErrorActionKind;
  readonly secondaryAction?: ErrorActionKind;
  /** Interpolation keys expected by `textKey`; empty/omitted means no `{placeholder}` is allowed. */
  readonly params?: readonly string[];
}

/**
 * Single source of truth mapping every user-facing agent and request error code to its plain-text
 * translation key and next-step action(s). Checked statically so no code becomes a dead end.
 */
export const ERROR_ACTION_CATALOG: Readonly<Record<UserFacingErrorCode, ErrorActionSpec>> = {
  permission_denied: {
    textKey: "errors.permission_denied",
    primaryAction: "open_permissions",
    secondaryAction: "retry",
  },
  image_input_required: {
    textKey: "errors.image_input_required",
    primaryAction: "open_models",
    secondaryAction: "retry",
  },
  image_mode_mismatch: {
    textKey: "errors.image_mode_mismatch",
    primaryAction: "open_models",
    secondaryAction: "retry",
  },
  image_unsupported: {
    textKey: "errors.image_unsupported",
    primaryAction: "open_models",
    secondaryAction: "retry",
  },
  image_timeout: {
    textKey: "errors.image_timeout",
    primaryAction: "retry",
  },
  image_url_unavailable: {
    textKey: "errors.image_url_unavailable",
    primaryAction: "retry",
  },
  no_model: {
    textKey: "errors.no_model",
    primaryAction: "open_models",
  },
  secrets_unavailable: {
    textKey: "errors.secrets_unavailable",
    primaryAction: "retry_keychain",
  },
  auth_failed: {
    textKey: "errors.auth_failed",
    primaryAction: "open_credentials",
    secondaryAction: "retry",
  },
  claude_subscription_unsupported: {
    textKey: "errors.claude_subscription_unsupported",
    primaryAction: "open_credentials",
  },
  subscription_unsupported: {
    textKey: "errors.subscription_unsupported",
    primaryAction: "open_credentials",
  },
  chatgpt_reconnect_required: {
    textKey: "errors.chatgpt_reconnect_required",
    primaryAction: "open_credentials",
    secondaryAction: "retry",
  },
  openai_approval_required: {
    textKey: "errors.openai_approval_required",
    primaryAction: "open_credentials",
    secondaryAction: "retry",
  },
  chatgpt_plan_denied: {
    textKey: "errors.chatgpt_plan_denied",
    primaryAction: "open_credentials",
    secondaryAction: "open_models",
  },
  chatgpt_plan_not_eligible: {
    textKey: "errors.chatgpt_plan_not_eligible",
    primaryAction: "open_models",
    secondaryAction: "open_credentials",
  },
  billing: {
    textKey: "errors.billing",
    primaryAction: "open_models",
    secondaryAction: "open_credentials",
  },
  network: {
    textKey: "errors.network",
    primaryAction: "retry",
    secondaryAction: "open_network",
  },
  proxy_unavailable: {
    // Use the address-free message when rendering an error card without a saved address argument.
    textKey: "errors.proxy_unavailable_no_address",
    primaryAction: "open_network",
    secondaryAction: "retry",
  },
  proxy_auth_failed: {
    textKey: "errors.proxy_auth_failed_no_address",
    primaryAction: "open_network",
    secondaryAction: "retry",
  },
  proxy_credentials_unavailable: {
    textKey: "errors.proxy_credentials_unavailable",
    primaryAction: "open_network",
    secondaryAction: "retry",
  },
  proxy_unsupported: {
    textKey: "errors.proxy_unsupported",
    primaryAction: "open_network",
    secondaryAction: "open_models",
  },
  rate_limited: {
    textKey: "errors.rate_limited",
    primaryAction: "retry",
    secondaryAction: "open_models",
  },
  quota_exhausted: {
    textKey: "errors.quota_exhausted",
    primaryAction: "open_models",
    secondaryAction: "retry_after_quota",
  },
  output_limit: {
    textKey: "errors.output_limit",
    primaryAction: "open_models",
  },
  provider_error: {
    textKey: "errors.provider_error",
    primaryAction: "retry",
    secondaryAction: "open_models",
  },
  provider_overloaded: {
    textKey: "errors.provider_overloaded",
    primaryAction: "retry",
    secondaryAction: "open_models",
  },
  provider_rejected: {
    textKey: "errors.provider_rejected",
    primaryAction: "open_models",
    secondaryAction: "retry",
  },
  compaction_failed: {
    textKey: "errors.compaction_failed",
    primaryAction: "retry",
    secondaryAction: "open_models",
  },
  compaction_timeout: {
    textKey: "errors.compaction_timeout",
    primaryAction: "retry",
  },
  context_overflow: {
    textKey: "errors.context_overflow",
    primaryAction: "open_models",
    secondaryAction: "new_topic",
  },
  session_unavailable: {
    textKey: "errors.session_unavailable",
    primaryAction: "new_topic",
  },
  budget_exhausted: {
    textKey: "errors.budget_exhausted",
    primaryAction: "retry",
  },
  repeated_operation: {
    textKey: "errors.repeated_operation",
    primaryAction: "retry",
  },
  computer_stalled: {
    textKey: "errors.computer_stalled",
    primaryAction: "retry",
  },
  task_unavailable: {
    textKey: "errors.task_unavailable",
    primaryAction: "retry",
  },
  task_workplace_changed: {
    textKey: "errors.task_workplace_changed",
    primaryAction: "open_workplace",
    secondaryAction: "retry",
  },
  aborted: {
    textKey: "errors.aborted",
    primaryAction: "retry",
  },
  internal: {
    textKey: "errors.internal",
    primaryAction: "retry",
    secondaryAction: "export_logs",
  },
  session_event_handler_failed: {
    textKey: "errors.session_event_handler_failed",
    primaryAction: "export_logs",
    secondaryAction: "retry",
  },
  repeated_tool_failure: {
    textKey: "errors.repeated_tool_failure",
    primaryAction: "retry",
  },
  context_too_large: {
    textKey: "errors.context_too_large",
    primaryAction: "open_models",
    secondaryAction: "new_topic",
  },
  context_unavailable: {
    textKey: "errors.context_unavailable",
    primaryAction: "retry",
  },
  tool_catalog_changed: {
    textKey: "errors.tool_catalog_changed",
    primaryAction: "retry",
  },
  workplace_unavailable: {
    textKey: "errors.workplace_unavailable",
    primaryAction: "open_workplace",
    secondaryAction: "retry",
  },
  runner_offline: {
    textKey: "errors.runner_offline",
    primaryAction: "open_remote",
    secondaryAction: "retry",
  },
  runner_update_required: {
    textKey: "errors.runner_update_required",
    primaryAction: "open_remote",
    secondaryAction: "retry",
  },
  runner_revoked: {
    textKey: "errors.runner_revoked",
    primaryAction: "open_remote",
  },
  runner_disconnected: {
    textKey: "errors.runner_disconnected",
    primaryAction: "open_remote",
    secondaryAction: "retry",
  },
  workplace_mixed_locations: {
    textKey: "errors.workplace_mixed_locations",
    primaryAction: "open_workplace",
  },
  group_workspace_unavailable: {
    textKey: "errors.group_workspace_unavailable",
    primaryAction: "open_workplace",
    secondaryAction: "retry",
  },
  group_workspace_unsupported: {
    textKey: "errors.group_workspace_unsupported",
    primaryAction: "open_workplace",
  },
  agent_unavailable: {
    textKey: "errors.agent_unavailable",
    primaryAction: "open_agent_settings",
    secondaryAction: "retry",
  },
  agent_external_request: {
    textKey: "errors.agent_external_request",
    primaryAction: "open_agent_settings",
  },
  agent_group_task_required: {
    textKey: "errors.agent_group_task_required",
    primaryAction: "open_agent_settings",
  },
  agent_folder_required: {
    textKey: "errors.agent_folder_required",
    primaryAction: "open_workplace",
    secondaryAction: "open_agent_settings",
  },
  agent_wsl_path_unsupported: {
    textKey: "errors.agent_wsl_path_unsupported",
    primaryAction: "open_workplace",
    secondaryAction: "open_agent_settings",
  },
  agent_login_required: {
    textKey: "errors.agent_login_required",
    primaryAction: "open_agent_settings",
    secondaryAction: "retry",
  },
  agent_version_incompatible: {
    textKey: "errors.agent_version_incompatible",
    primaryAction: "open_agent_settings",
  },
  agent_spoken_message: {
    textKey: "errors.agent_spoken_message",
    primaryAction: "open_agent_settings",
  },
  agent_unconfirmed: {
    textKey: "errors.agent_unconfirmed",
    primaryAction: "open_agent_settings",
  },
  agent_auth_failed: {
    textKey: "errors.agent_auth_failed",
    primaryAction: "open_agent_settings",
    secondaryAction: "retry",
  },
  agent_quota: {
    textKey: "errors.agent_quota",
    primaryAction: "open_agent_settings",
    secondaryAction: "retry",
  },
  agent_rate_limited: {
    textKey: "errors.agent_rate_limited",
    primaryAction: "retry",
    secondaryAction: "open_agent_settings",
  },
  agent_model_unavailable: {
    textKey: "errors.agent_model_unavailable",
    primaryAction: "open_agent_settings",
  },
  agent_failed: {
    textKey: "errors.agent_failed",
    primaryAction: "retry",
    secondaryAction: "open_agent_settings",
  },
  busy: {
    textKey: "chat.busy",
    primaryAction: "retry",
    params: ["name"],
  },
  uncertain: {
    textKey: "chat.sendUncertain",
    primaryAction: "retry",
  },
  image_steer_unsupported: {
    textKey: "media.steerUnsupported",
    primaryAction: "dismiss",
  },
  attachment_invalid: {
    textKey: "errors.attachment_invalid",
    primaryAction: "dismiss",
  },
  scanned_pdf_unsupported: {
    textKey: "errors.scanned_pdf_unsupported",
    primaryAction: "open_models",
  },
  attachment_conversion: {
    textKey: "errors.attachment_conversion",
    primaryAction: "retry",
  },
  attachment_context_full: {
    textKey: "errors.attachment_context_full",
    primaryAction: "open_models",
  },
  mention_unresolved: {
    textKey: "errors.mention_unresolved",
    primaryAction: "dismiss",
  },
  quote_unavailable: {
    textKey: "chat.quoteUnavailable",
    primaryAction: "dismiss",
  },
  topic_busy: {
    textKey: "errors.topic_busy",
    primaryAction: "dismiss",
  },
  append_unavailable: {
    textKey: "chat.appendUnavailable",
    primaryAction: "retry",
  },
  append_full: {
    textKey: "chat.appendFull",
    primaryAction: "dismiss",
  },
  append_duplicate: {
    textKey: "chat.appendDuplicate",
    primaryAction: "dismiss",
  },
  append_target_required: {
    textKey: "chat.groupAdditionTarget",
    primaryAction: "dismiss",
  },
};

export function errorActionSpec(code: string | null | undefined): ErrorActionSpec {
  if (code && Object.hasOwn(ERROR_ACTION_CATALOG, code)) {
    return ERROR_ACTION_CATALOG[code as UserFacingErrorCode];
  }
  return ERROR_ACTION_CATALOG.internal;
}

export function errorTextKey(code: string | null | undefined): TranslationKey {
  return errorActionSpec(code).textKey;
}
