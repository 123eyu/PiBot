import type { createTranslator, TranslationKey } from "@pibot/i18n";
import type { RoutineCheck, RoutineCheckSummary } from "@pibot/protocol";
import { formatUsd } from "../receipt/presentation.ts";

type Translator = ReturnType<typeof createTranslator>;

export const KNOWN_CHECK_ERROR_KEYS = {
  dns_failed: "routines.checkFirst.error.dns_failed",
  tls_failed: "routines.checkFirst.error.tls_failed",
  connection_failed: "routines.checkFirst.error.connection_failed",
  timeout: "routines.checkFirst.error.timeout",
  cancelled: "routines.checkFirst.error.cancelled",
  http_status: "routines.checkFirst.error.http_status",
  response_too_large: "routines.checkFirst.error.response_too_large",
  redirect_limit: "routines.checkFirst.error.redirect_limit",
  unsupported_url: "routines.checkFirst.error.unsupported_url",
  private_address: "routines.checkFirst.error.private_address",
  domain_denied: "routines.checkFirst.error.domain_denied",
  unsupported_content_type: "routines.checkFirst.error.unsupported_content_type",
  web_blocked: "routines.checkFirst.error.web_blocked",
  html_failed: "routines.checkFirst.error.html_failed",
  check_feed_invalid: "routines.checkFirst.error.check_feed_invalid",
  check_command_sandbox_unavailable: "routines.checkFirst.error.check_command_sandbox_unavailable",
  permission_never: "routines.checkFirst.error.permission_never",
  permission_ask: "routines.checkFirst.error.permission_ask",
  check_failed: "routines.checkFirst.error.check_failed",
  local_address_changed: "routines.checkFirst.error.local_address_changed",
  check_access_required: "routines.checkFirst.error.check_access_required",
  cloud_metadata_denied: "routines.checkFirst.error.cloud_metadata_denied",
  pibot_local_service_denied: "routines.checkFirst.error.pibot_local_service_denied",
  local_network_denied: "routines.checkFirst.error.local_network_denied",
} as const;

export type RoutineCheckErrorCode = keyof typeof KNOWN_CHECK_ERROR_KEYS;
export type RoutineCheckErrorAction = "allow_access" | "retry" | "check_settings";

export const ROUTINE_CHECK_ERROR_ACTION_LABELS: Readonly<
  Record<RoutineCheckErrorAction, TranslationKey>
> = {
  allow_access: "errors.action.allowRoutineAccess",
  retry: "errors.action.retry",
  check_settings: "errors.action.checkRoutine",
};

export const ROUTINE_CHECK_ERROR_ACTIONS: Readonly<
  Record<RoutineCheckErrorCode, RoutineCheckErrorAction>
> = {
  dns_failed: "retry",
  tls_failed: "retry",
  connection_failed: "retry",
  timeout: "retry",
  cancelled: "retry",
  http_status: "retry",
  response_too_large: "check_settings",
  redirect_limit: "check_settings",
  unsupported_url: "check_settings",
  private_address: "allow_access",
  domain_denied: "check_settings",
  unsupported_content_type: "check_settings",
  web_blocked: "check_settings",
  html_failed: "retry",
  check_feed_invalid: "check_settings",
  check_command_sandbox_unavailable: "check_settings",
  permission_never: "check_settings",
  permission_ask: "check_settings",
  check_failed: "retry",
  local_address_changed: "retry",
  check_access_required: "allow_access",
  cloud_metadata_denied: "check_settings",
  pibot_local_service_denied: "check_settings",
  local_network_denied: "check_settings",
};

/** Failure codes the check's access card can answer (offered as "Allow reading…"). */
export function routineCheckAccessFixable(errorCode: string | null | undefined): boolean {
  return errorCode === "check_access_required" || errorCode === "private_address";
}

/** Compact display label for a check target (never includes URL credentials or hash). */
export function routineCheckTarget(check: RoutineCheck, maxLength = 120): string {
  if (check.kind === "command") {
    const trimmed = check.command.trim();
    return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
  }
  try {
    const parsed = new URL(check.url);
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    const compact = `${parsed.host}${parsed.pathname === "/" && !parsed.search ? "" : `${parsed.pathname}${parsed.search}`}`;
    return compact.length > maxLength ? `${compact.slice(0, maxLength - 1)}…` : compact;
  } catch {
    const trimmed = check.url.trim();
    return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
  }
}

/** Single-line schedule/check summary used on routine cards, Bot panels, and detail views. */
export function routineCheckSummaryText(check: RoutineCheck, t: Translator): string {
  const target = routineCheckTarget(check, 80);
  const minutes = check.intervalMin;
  if (check.kind === "web") return t("routines.checkFirst.summaryWeb", { minutes, target });
  if (check.kind === "feed") return t("routines.checkFirst.summaryFeed", { minutes, target });
  if (check.kind === "status") return t("routines.checkFirst.summaryStatus", { minutes, target });
  return t("routines.checkFirst.summaryCommand", { minutes, target });
}

/** Plain-language proposal summary explaining 0-model / 0-cost pre-checking before waking the Bot. */
export function routineCheckProposalLine(
  check: RoutineCheck,
  botName: string,
  t: Translator,
): string {
  return t("routines.checkFirst.proposalLine", { minutes: check.intervalMin, bot: botName });
}

/** Plain-language target line on proposal cards (unmistakable for sandboxed command checks). */
export function routineCheckProposalTarget(check: RoutineCheck, t: Translator): string {
  return t(`routines.checkFirst.proposalTarget.${check.kind}`, {
    target: routineCheckTarget(check, 160),
  });
}

/** Concise daily check ledger line shown on routine cards, details, and mobile rows. */
export function routineCheckStatsLine(summary: RoutineCheckSummary, t: Translator): string {
  // Each count is its own phrase so English can say "1 change" (the plural form needs `count`).
  return t("routines.checkFirst.todayStats", {
    checks: t("routines.checkFirst.today.checks", { count: summary.today.checks }),
    changes: t("routines.checkFirst.today.changes", { count: summary.today.changes }),
    wakes: t("routines.checkFirst.today.wakes", { count: summary.today.wakes }),
  });
}

/** Localizes a check error code into the active UI language, falling back to the raw message. */
export function routineCheckErrorText(
  errorCode: string | null | undefined,
  errorMessage: string | null | undefined,
  t: Translator,
  httpStatus?: number | null,
): string {
  if (errorCode === "http_status") {
    // A saved check keeps the status only inside its stored message ("... 404 / ... HTTP 404").
    const status = httpStatus ?? Number(errorMessage?.match(/\b([1-5]\d\d)\b/u)?.[1]);
    if (Number.isInteger(status) && status >= 100 && status <= 599)
      return t("routines.checkFirst.error.http_status_code", { status });
  }
  if (errorCode && Object.hasOwn(KNOWN_CHECK_ERROR_KEYS, errorCode)) {
    return t(KNOWN_CHECK_ERROR_KEYS[errorCode as keyof typeof KNOWN_CHECK_ERROR_KEYS]);
  }
  return errorMessage?.trim() || t("routines.checkFirst.error.check_failed");
}

/**
 * All-time line: checks, wakes, and the checks that woke nothing and so called no model. Counts
 * only; a token amount or percentage cannot be measured. Null until the first check, or when an
 * older computer sends no totals.
 */
export function routineCheckTotalsLine(summary: RoutineCheckSummary, t: Translator): string | null {
  const total = summary.total;
  if (!total || total.checks < 1) return null;
  return t("routines.checkFirst.totalStats", {
    checks: t("routines.checkFirst.total.checks", { count: total.checks }),
    wakes: t("routines.checkFirst.total.wakes", { count: total.wakes }),
    skipped: t("routines.checkFirst.total.skipped", {
      count: Math.max(0, total.checks - total.wakes),
    }),
  });
}

/**
 * Rolling 7-day check-first savings line. Shows the estimated USD amount only when the backend
 * derived it from known model pricing; omits the amount cleanly when pricing is unknown.
 */
export function routineCheckWeeklySavingsLine(
  summary: RoutineCheckSummary,
  t: Translator,
): string | null {
  const week = summary.week;
  if (!week || week.checks < 1) return null;
  const checks = t("routines.checkFirst.week.checks", { count: week.checks });
  const wakes = t("routines.checkFirst.week.wakes", { count: week.wakes });
  const saved = summary.estimatedSavedUsd;
  if (typeof saved === "number" && Number.isFinite(saved) && saved > 0) {
    return t("routines.checkFirst.weekStatsWithSavings", {
      checks,
      wakes,
      amount: formatUsd(saved),
    });
  }
  return t("routines.checkFirst.weekStats", { checks, wakes });
}
