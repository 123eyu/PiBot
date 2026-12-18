import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { LocalService } from "@pibot/brain/kit";
import { CheckHttpStatusError, ExecError, fetchCheckTarget } from "@pibot/brain/kit";
import {
  ROUTINE_CHECK_BODY_MAX_BYTES,
  ROUTINE_CHECK_COMMAND_TIMEOUT_MS,
  ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES,
  ROUTINE_CHECK_WEB_TIMEOUT_MS,
  type RoutineCheck,
  type RoutineCheckNoiseRule,
  type RoutineCheckOutcome,
} from "@pibot/protocol";
import {
  analyzeLineChanges,
  applyNoiseRules,
  detectBaselineNoise,
  emptyNoiseState,
  type NoiseOutcomeUpdate,
  type RoutineCheckStateRecord,
} from "../../store/index.ts";
import { classifyAddresses } from "./access.ts";
import {
  applyTextFilter,
  boundDiffSummary,
  formatTextDiff,
  normalizeText,
  sha256,
} from "./diff.ts";
import { formatNewFeedItemsDiff, mergeFeedSeenIds, parseFeed } from "./feed-parser.ts";
import { checkOrigin } from "./origin.ts";
import {
  auditCommandCheckRun,
  auditWebCheckFetched,
  authorizeCommandCheck,
  authorizeWebCheckUrl,
  type CheckPolicyOwner,
} from "./policy.ts";

/** Pause between the two initial web baseline fetches so dynamic lines reveal themselves. */
const BASELINE_DOUBLE_FETCH_DELAY_MS = 2_500;
/** Bounded timeout for the second baseline sample so a slow retry falls back without failing. */
const BASELINE_SECOND_FETCH_TIMEOUT_MS = 10_000;

export interface ExecuteRoutineCheckOptions {
  /** Whether a fresh web baseline should double-fetch to auto-detect noisy lines (default true). */
  detectBaselineNoise?: boolean;
  /** Override for the inter-fetch delay during baseline noise detection. */
  baselineDelayMs?: number;
}

export interface CheckExecutionOutput {
  outcome: RoutineCheckOutcome;
  durationMs: number;
  checkedAt: string;
  target: string;
  summary: string | null;
  fingerprint?: string | null;
  snapshotText?: string | null;
  seenIds?: string[];
  noiseUpdate?: NoiseOutcomeUpdate;
  changeCount?: number;
  httpStatus?: number | null;
  exitCode?: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

const ERROR_MESSAGES: Record<string, string> = {
  dns_failed: "域名解析失败 / DNS lookup failed",
  tls_failed: "HTTPS 证书校验失败 / TLS certificate verification failed",
  connection_failed: "无法连接到目标地址 / Could not connect to target host",
  timeout: "检查超时 / Check timed out",
  cancelled: "检查已取消 / Check cancelled",
  http_status: "目标返回错误状态码 / Target returned an error HTTP status",
  response_too_large: "返回内容超过 2 MB 上限 / Response exceeded the 2 MB limit",
  redirect_limit: "重定向次数过多 / Too many redirects",
  unsupported_url: "不支持的地址 / Unsupported URL",
  private_address: "内网或本机地址被拒绝 / Private or loopback address blocked",
  local_address_changed:
    "这个局域网地址现在指向别处，已停止读取 / This local address now points elsewhere; reading stopped",
  check_access_required:
    "需要你确认一次才能在后台读取 / Needs your one-time OK to read in the background",
  cloud_metadata_denied: "云服务器元数据地址不能读取 / Cloud metadata addresses can't be read",
  pibot_local_service_denied: "不能读取 Pi Bot 自己的服务 / Pi Bot's own services can't be read",
  local_network_denied: "这个本机或局域网地址不能读取 / This local address can't be read",
  domain_denied: "域名未被权限策略放行 / Domain blocked by permission policy",
  unsupported_content_type: "不支持的网页内容类型 / Unsupported content type",
  web_blocked: "页面需要验证或被拦截 / Page blocked or requires verification",
  html_failed: "网页正文或选择器解析失败 / Failed to parse HTML or CSS selector",
  check_feed_invalid:
    "返回内容不是有效的 RSS 或 Atom 订阅 / Response is not a valid RSS or Atom feed",
  check_command_sandbox_unavailable:
    "当前系统不支持命令沙箱，无法运行命令检查 / Command sandbox is unavailable on this platform",
  permission_never: "权限设置禁止此操作 / Blocked by permission setting",
  permission_ask: "尚未放行此操作 / Permission not granted for unattended check",
};

export function checkTargetLabel(check: RoutineCheck, redact: (text: string) => string): string {
  if (check.kind === "command") return redact(check.command).slice(0, 500);
  try {
    const parsed = new URL(check.url);
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    return redact(parsed.href).slice(0, 500);
  } catch {
    return redact(check.url).slice(0, 500);
  }
}

export function checkErrorSummary(error: unknown): { code: string; message: string } {
  // The stored message is the only place a saved check keeps the status, so cards and the
  // failure strip can say "404" rather than "an error status".
  if (error instanceof CheckHttpStatusError)
    return {
      code: "http_status",
      message: `目标返回错误状态码 ${error.status} / Target returned HTTP ${error.status}`,
    };
  if (error instanceof ExecError) {
    const code = error.reason ?? error.code;
    return {
      code: code.slice(0, 100),
      message: (
        ERROR_MESSAGES[code] ??
        ERROR_MESSAGES[error.code] ??
        `检查失败 (${code}) / Check failed (${code})`
      ).slice(0, 300),
    };
  }
  if (
    error instanceof DOMException &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  ) {
    const code = error.name === "TimeoutError" ? "timeout" : "cancelled";
    return { code, message: ERROR_MESSAGES[code] ?? code };
  }
  return { code: "check_failed", message: "检查执行失败 / Check execution failed" };
}

function formatStatusReport(
  url: string,
  status: number,
  latencyMs: number,
  alerts: readonly string[],
  redirectHost?: string,
) {
  const lines = [`URL: ${url}`, `HTTP status: ${status}`, `Latency: ${latencyMs} ms`];
  if (redirectHost) lines.push(`Cross-origin redirect blocked (target host: ${redirectHost})`);
  if (alerts.length) lines.push(`Triggered conditions: ${alerts.join(", ")}`);
  else lines.push("Status: healthy (2xx)");
  return lines.join("\n");
}

/** Runs one check-first probe (web, feed, status, or sandboxed command) with full policy and audit. */
export async function executeRoutineCheck(
  local: LocalService,
  owner: CheckPolicyOwner,
  check: RoutineCheck,
  previous: RoutineCheckStateRecord | undefined,
  signal: AbortSignal,
  options: ExecuteRoutineCheckOptions = {},
): Promise<CheckExecutionOutput> {
  const started = performance.now();
  const checkedAt = new Date().toISOString();
  const target = checkTargetLabel(check, (text) => local.deps.redactor.redact(text));

  if (check.kind === "command") {
    try {
      return await runCommandCheck(
        local,
        owner,
        check,
        previous,
        target,
        started,
        checkedAt,
        signal,
      );
    } catch (error) {
      // Authorization (sandbox status, workplace, policy) runs before the command's own error
      // mapping; a failure there is still a failed check so it backs off instead of retrying.
      const mapped = checkErrorSummary(error);
      return {
        outcome: "failed",
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        checkedAt,
        target,
        summary: null,
        errorCode: mapped.code,
        errorMessage: mapped.message,
      };
    }
  }

  let policyBlockReason: string | undefined;
  // Only the answer saved for this exact URL counts; a changed URL needs a new card.
  const access = check.access?.url === check.url ? check.access : undefined;
  const allowDomain = async (domain: string, hopSignal: AbortSignal, url: string) => {
    const decision = await authorizeWebCheckUrl(
      local,
      owner,
      check.kind,
      url,
      domain,
      hopSignal,
      access,
    );
    if (!decision.allowed) policyBlockReason = decision.reasonCode;
    return decision.allowed;
  };
  const endpoints = local.pibotServiceEndpoints();
  const privateTarget = access?.local
    ? {
        matches: (url: URL) => checkOrigin(url) === access.origin,
        // Re-classified on every request: a name now answering with a public, loopback,
        // metadata or Pi Bot address fails closed instead of reaching it.
        addressAllowed: (address: string, url: URL) => {
          const classified = classifyAddresses(url, [address], endpoints);
          return "local" in classified && classified.local;
        },
      }
    : undefined;

  try {
    const method = check.kind === "status" ? (check.keyword ? "GET" : check.method) : "GET";
    const fetched = await fetchCheckTarget({
      url: check.url,
      mode: check.kind,
      method,
      ...(check.kind === "web" && check.selector ? { selector: check.selector } : {}),
      maxBytes: ROUTINE_CHECK_BODY_MAX_BYTES,
      timeoutMs: ROUTINE_CHECK_WEB_TIMEOUT_MS,
      sameOriginRedirectsOnly: check.kind === "status",
      proxy: local.deps.proxy?.(),
      signal,
      allowDomain,
      ...(privateTarget ? { privateTarget } : {}),
    });
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    auditWebCheckFetched(
      local,
      owner,
      check.kind,
      fetched.url,
      fetched.domain,
      fetched.bytesRead,
      durationMs,
      fetched.privateNetwork === true,
    );

    if (check.kind === "web") {
      // A challenge or "enable JavaScript" page is not the watched content, even with a 200:
      // fingerprinting it would wake the Bot with a captcha instead of reporting the failure.
      if (fetched.blocked) {
        return {
          outcome: "failed",
          durationMs,
          checkedAt,
          target,
          summary: null,
          httpStatus: fetched.status,
          errorCode: "web_blocked",
          errorMessage: ERROR_MESSAGES.web_blocked ?? "Page blocked",
        };
      }
      const existingNoise = previous?.noise ?? emptyNoiseState();
      const focusText = (text: string) => {
        const normalized = normalizeText(text);
        return check.textFilter ? applyTextFilter(normalized, check.textFilter) : normalized;
      };
      const textFiltered = focusText(fetched.text);

      if (!previous?.fingerprint) {
        let baselineSource = textFiltered;
        let autoRules: RoutineCheckNoiseRule[] = [];
        const shouldDoubleFetch =
          (options.detectBaselineNoise ?? true) && !existingNoise.baselineDone;

        if (shouldDoubleFetch) {
          const delayMs = options.baselineDelayMs ?? BASELINE_DOUBLE_FETCH_DELAY_MS;
          if (delayMs > 0) await sleep(delayMs, undefined, { signal });
          const secondStarted = performance.now();
          try {
            const secondSignal = AbortSignal.any([
              signal,
              AbortSignal.timeout(
                Math.min(ROUTINE_CHECK_WEB_TIMEOUT_MS, BASELINE_SECOND_FETCH_TIMEOUT_MS),
              ),
            ]);
            const secondFetched = await fetchCheckTarget({
              url: check.url,
              mode: "web",
              method: "GET",
              ...(check.selector ? { selector: check.selector } : {}),
              maxBytes: ROUTINE_CHECK_BODY_MAX_BYTES,
              timeoutMs: Math.min(ROUTINE_CHECK_WEB_TIMEOUT_MS, BASELINE_SECOND_FETCH_TIMEOUT_MS),
              sameOriginRedirectsOnly: false,
              proxy: local.deps.proxy?.(),
              signal: secondSignal,
              allowDomain,
              ...(privateTarget ? { privateTarget } : {}),
            });
            const secondDurationMs = Math.max(0, Math.round(performance.now() - secondStarted));
            auditWebCheckFetched(
              local,
              owner,
              "web",
              secondFetched.url,
              secondFetched.domain,
              secondFetched.bytesRead,
              secondDurationMs,
              secondFetched.privateNetwork === true,
            );
            if (!secondFetched.blocked) {
              const textFiltered2 = focusText(secondFetched.text);
              autoRules = detectBaselineNoise(
                textFiltered,
                textFiltered2,
                existingNoise,
                checkedAt,
              );
              baselineSource = textFiltered2;
            }
          } catch (secondError) {
            if (signal.aborted) throw secondError;
            // A transient second-fetch failure safely falls back to the first baseline rather than
            // failing the whole check; the 3-in-a-row noise card still catches persistent noise.
          }
        }

        const filtered = applyNoiseRules(baselineSource, [...existingNoise.rules, ...autoRules]);
        const fingerprint = sha256(filtered);
        const totalDurationMs = Math.max(0, Math.round(performance.now() - started));
        return {
          outcome: "baseline",
          durationMs: totalDurationMs,
          checkedAt,
          target,
          summary: null,
          fingerprint,
          snapshotText: filtered,
          noiseUpdate: { kind: "baseline", autoRules },
          httpStatus: fetched.status,
          errorCode: null,
          errorMessage: null,
        };
      }

      const filtered = applyNoiseRules(textFiltered, existingNoise.rules);
      const fingerprint = sha256(filtered);
      const currentFormat = fingerprint === previous.fingerprint;
      const sameLegacyContent =
        !currentFormat &&
        fetched.legacyText !== undefined &&
        sha256(applyNoiseRules(focusText(fetched.legacyText), existingNoise.rules)) ===
          previous.fingerprint;
      if (currentFormat || sameLegacyContent) {
        return {
          outcome: "unchanged",
          durationMs,
          checkedAt,
          target,
          summary: null,
          fingerprint,
          // Existing watchers migrate only when the original extraction matches exactly.
          ...(!currentFormat ? { snapshotText: filtered } : {}),
          noiseUpdate: { kind: "unchanged" },
          httpStatus: fetched.status,
          errorCode: null,
          errorMessage: null,
        };
      }

      const skipIds = new Set<string>([
        ...existingNoise.keptIds,
        ...existingNoise.rules.map((rule) => rule.id),
      ]);
      const analyzed = analyzeLineChanges(previous.snapshotText ?? "", filtered, skipIds, {
        maxCandidates: ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES + 1,
      });
      const diff = await formatTextDiff(target, previous.snapshotText, filtered, signal);
      return {
        outcome: "changed",
        durationMs,
        checkedAt,
        target,
        summary: diff,
        fingerprint,
        snapshotText: filtered,
        noiseUpdate: {
          kind: "changed",
          changedLineCount: analyzed.changedLineCount,
          candidates: analyzed.candidates.slice(0, ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES),
          checkedAt,
        },
        changeCount: 1,
        httpStatus: fetched.status,
        errorCode: null,
        errorMessage: null,
      };
    }

    if (check.kind === "feed") {
      const parsed = parseFeed(fetched.text);
      if (!parsed) {
        return {
          outcome: "failed",
          durationMs,
          checkedAt,
          target,
          summary: null,
          httpStatus: fetched.status,
          errorCode: "check_feed_invalid",
          errorMessage: ERROR_MESSAGES.check_feed_invalid ?? "Invalid feed",
        };
      }
      const { seenIds, newItems } = mergeFeedSeenIds(previous?.seenIds ?? [], parsed.items);
      const fingerprint = sha256(seenIds.join("\n"));
      // Only a successful earlier read seeds the seen set; a first attempt that failed still
      // sets lastCheckedAt, and treating it as a baseline would report every item as new.
      if (!previous?.fingerprint) {
        return {
          outcome: "baseline",
          durationMs,
          checkedAt,
          target,
          summary: null,
          fingerprint,
          seenIds,
          httpStatus: fetched.status,
          errorCode: null,
          errorMessage: null,
        };
      }
      if (!newItems.length) {
        return {
          outcome: "unchanged",
          durationMs,
          checkedAt,
          target,
          summary: null,
          fingerprint,
          seenIds,
          httpStatus: fetched.status,
          errorCode: null,
          errorMessage: null,
        };
      }
      return {
        outcome: "changed",
        durationMs,
        checkedAt,
        target,
        summary: formatNewFeedItemsDiff(target, newItems),
        fingerprint,
        seenIds,
        changeCount: newItems.length,
        httpStatus: fetched.status,
        errorCode: null,
        errorMessage: null,
      };
    }

    // Status check: alert on cross-origin redirect, non-2xx, keyword rule, or latency threshold.
    const alerts: string[] = [];
    if (fetched.redirectedCrossOrigin) alerts.push("cross_origin_redirect");
    if (fetched.status < 200 || fetched.status >= 300) alerts.push(`http_${fetched.status}`);
    if (check.keyword) {
      const hasKeyword = fetched.text.includes(check.keyword);
      if (check.keywordMode === "present" && !hasKeyword) alerts.push("keyword_missing");
      if (check.keywordMode === "absent" && hasKeyword) alerts.push("keyword_present");
    }
    if (check.maxLatencyMs !== undefined && fetched.latencyMs > check.maxLatencyMs) {
      alerts.push(`latency>${check.maxLatencyMs}ms`);
    }
    const signature = alerts.length ? `alert:${alerts.join(",")}` : "healthy";
    const snapshot = formatStatusReport(
      target,
      fetched.status,
      fetched.latencyMs,
      alerts,
      fetched.redirectLocationHost,
    );

    if (!previous?.fingerprint) {
      if (alerts.length) {
        return {
          outcome: "changed",
          durationMs,
          checkedAt,
          target,
          summary: boundDiffSummary(`Status alert detected:\n${snapshot}`),
          fingerprint: signature,
          snapshotText: snapshot,
          changeCount: alerts.length,
          httpStatus: fetched.status,
          errorCode: null,
          errorMessage: null,
        };
      }
      return {
        outcome: "baseline",
        durationMs,
        checkedAt,
        target,
        summary: null,
        fingerprint: signature,
        snapshotText: snapshot,
        httpStatus: fetched.status,
        errorCode: null,
        errorMessage: null,
      };
    }

    if (signature === previous.fingerprint) {
      return {
        outcome: "unchanged",
        durationMs,
        checkedAt,
        target,
        summary: null,
        fingerprint: signature,
        snapshotText: snapshot,
        httpStatus: fetched.status,
        errorCode: null,
        errorMessage: null,
      };
    }

    const heading = alerts.length
      ? "Status alert changed / 链接状态异常:"
      : "Status recovered / 链接状态已恢复正常:";
    const summary = boundDiffSummary(
      `${heading}\nBefore: ${previous.fingerprint}\nAfter: ${signature}\n\n${snapshot}`,
    );
    return {
      outcome: "changed",
      durationMs,
      checkedAt,
      target,
      summary,
      fingerprint: signature,
      snapshotText: snapshot,
      changeCount: Math.max(1, alerts.length),
      httpStatus: fetched.status,
      errorCode: null,
      errorMessage: null,
    };
  } catch (error) {
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const mapped = policyBlockReason
      ? {
          code: policyBlockReason.slice(0, 100),
          message: (
            ERROR_MESSAGES[policyBlockReason] ??
            ERROR_MESSAGES.domain_denied ??
            `被权限策略拦截 (${policyBlockReason})`
          ).slice(0, 300),
        }
      : checkErrorSummary(error);
    return {
      outcome: "failed",
      durationMs,
      checkedAt,
      target,
      summary: null,
      ...(error instanceof CheckHttpStatusError ? { httpStatus: error.status } : {}),
      errorCode: mapped.code,
      errorMessage: mapped.message,
    };
  }
}

async function runCommandCheck(
  local: LocalService,
  owner: CheckPolicyOwner,
  check: Extract<RoutineCheck, { kind: "command" }>,
  previous: RoutineCheckStateRecord | undefined,
  target: string,
  started: number,
  checkedAt: string,
  signal: AbortSignal,
): Promise<CheckExecutionOutput> {
  const auth = await authorizeCommandCheck(local, owner, check.command, signal);
  if (!auth.allowed || !auth.cwd || !auth.botHome) {
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const code = auth.reasonCode.slice(0, 100);
    return {
      outcome: "failed",
      durationMs,
      checkedAt,
      target,
      summary: null,
      errorCode: code,
      errorMessage: (
        ERROR_MESSAGES[code] ?? `命令检查被策略拦截 (${code}) / Command check blocked (${code})`
      ).slice(0, 300),
    };
  }

  let captured = "";
  let capturedBytes = 0;
  let truncatedOutput = false;
  try {
    const result = await local.target.runCommand({
      command: check.command,
      cwd: auth.cwd,
      dataDir: local.deps.dataDir,
      botHome: auth.botHome,
      runId: `routine-check:${owner.routineId ?? randomUUID()}`,
      // Read-only workplace and zero network; outsideSandbox is never offered or passed.
      writeRoots: [],
      network: { allowAll: false, domains: [] },
      rootIdentities: auth.rootIdentities,
      timeoutSec: Math.round(ROUTINE_CHECK_COMMAND_TIMEOUT_MS / 1000),
      allowUnisolated: false,
      signal,
      onOutput(chunk) {
        if (truncatedOutput) return;
        const chunkBytes = Buffer.byteLength(chunk, "utf8");
        if (capturedBytes + chunkBytes > ROUTINE_CHECK_BODY_MAX_BYTES) {
          const remaining = Math.max(0, ROUTINE_CHECK_BODY_MAX_BYTES - capturedBytes);
          captured += Buffer.from(chunk, "utf8").subarray(0, remaining).toString("utf8");
          capturedBytes = ROUTINE_CHECK_BODY_MAX_BYTES;
          truncatedOutput = true;
          return;
        }
        captured += chunk;
        capturedBytes += chunkBytes;
      },
    });
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const rawCombined = captured || result.truncatedOutput || "";
    const normalized = normalizeText(local.deps.redactor.redact(rawCombined));
    const outputHash = sha256(normalized);
    const exitCode = result.exitCode;

    if (result.timedOut) {
      auditCommandCheckRun(local, owner, {
        command: check.command,
        cwd: auth.cwd,
        exitCode,
        timedOut: true,
        durationMs,
        outcome: "failed",
        policySteps: auth.policySteps,
      });
      return {
        outcome: "failed",
        durationMs,
        checkedAt,
        target,
        summary: null,
        exitCode,
        errorCode: "timeout",
        errorMessage: ERROR_MESSAGES.timeout ?? "Command check timed out",
      };
    }

    const nonZero = exitCode !== 0;
    const stateFingerprint =
      check.mode === "output_changed"
        ? outputHash
        : check.mode === "exit_nonzero"
          ? nonZero
            ? `exit:${exitCode}:${outputHash}`
            : "exit:0"
          : `${exitCode ?? "null"}:${outputHash}`;

    let outcome: RoutineCheckOutcome;
    let summary: string | null = null;

    if (check.mode === "exit_nonzero") {
      if (nonZero) {
        if (previous?.fingerprint === stateFingerprint) {
          outcome = "unchanged";
        } else {
          outcome = "changed";
          summary = boundDiffSummary(
            `Command exited with code ${exitCode ?? "unknown"}:\n${normalized || "(no output)"}`,
          );
        }
      } else {
        outcome = previous?.fingerprint ? "unchanged" : "baseline";
      }
    } else if (check.mode === "output_changed") {
      if (!previous?.fingerprint) {
        outcome = "baseline";
      } else if (stateFingerprint === previous.fingerprint) {
        outcome = "unchanged";
      } else {
        outcome = "changed";
        summary = await formatTextDiff(target, previous.snapshotText, normalized, signal);
      }
    } else {
      // exit_or_output: wake immediately on non-zero exit (if new/changed), or when output changes.
      if (nonZero) {
        if (previous?.fingerprint === stateFingerprint) {
          outcome = "unchanged";
        } else {
          outcome = "changed";
          const diff = previous?.snapshotText
            ? await formatTextDiff(target, previous.snapshotText, normalized, signal)
            : normalized || "(no output)";
          summary = boundDiffSummary(`Command exited with code ${exitCode ?? "unknown"}:\n${diff}`);
        }
      } else if (!previous?.fingerprint) {
        outcome = "baseline";
      } else if (stateFingerprint === previous.fingerprint) {
        outcome = "unchanged";
      } else {
        outcome = "changed";
        summary = await formatTextDiff(target, previous.snapshotText, normalized, signal);
      }
    }

    auditCommandCheckRun(local, owner, {
      command: check.command,
      cwd: auth.cwd,
      exitCode,
      timedOut: false,
      durationMs,
      outcome,
      policySteps: auth.policySteps,
    });

    return {
      outcome,
      durationMs,
      checkedAt,
      target,
      summary,
      fingerprint: stateFingerprint,
      snapshotText: normalized,
      changeCount: outcome === "changed" ? 1 : 0,
      exitCode,
      errorCode: null,
      errorMessage: null,
    };
  } catch (error) {
    const durationMs = Math.max(0, Math.round(performance.now() - started));
    const mapped = checkErrorSummary(error);
    auditCommandCheckRun(local, owner, {
      command: check.command,
      cwd: auth.cwd,
      exitCode: null,
      timedOut: mapped.code === "timeout",
      durationMs,
      outcome: "failed",
      policySteps: auth.policySteps,
    });
    return {
      outcome: "failed",
      durationMs,
      checkedAt,
      target,
      summary: null,
      errorCode: mapped.code,
      errorMessage: mapped.message,
    };
  }
}
