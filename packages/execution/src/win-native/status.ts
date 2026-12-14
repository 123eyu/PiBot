import {
  checkWindowsSandboxStatusAsync,
  verifyWindowsWfpEgress,
  WindowsSandboxError,
  type WindowsSandboxStatus,
  type WindowsSeclogonState,
  type WindowsWfpStatus,
} from "@anthropic-ai/sandbox-runtime";
import { resolveBundledSrtWinSpawn, resolveSrtWinSpawn } from "./paths.ts";
import { type SrtWinStageAudit, SrtWinStageError } from "./stage.ts";

export type WinNativeSandboxReason =
  | "win_sandbox_platform_unsupported"
  | "win_sandbox_binary_missing"
  | "win_sandbox_runtime_missing"
  | "win_sandbox_not_installed"
  | "win_sandbox_reinstall_required"
  | "win_sandbox_seclogon_disabled"
  | "win_sandbox_wfp_inactive"
  | "win_sandbox_uac_cancelled"
  | "win_sandbox_uac_timeout"
  | "win_sandbox_no_admin"
  | "win_sandbox_install_failed"
  | "win_sandbox_uninstall_failed"
  | "win_sandbox_in_use"
  | "win_sandbox_probe_failed"
  | "win_sandbox_stage_failed"
  | "win_sandbox_busy"
  | "win_sandbox_confirmation_required";

export interface WinNativeSandboxStatus {
  supported: boolean;
  installed: boolean;
  active: boolean;
  needsReinstall: boolean;
  dismissed: boolean;
  busy: boolean;
  seclogon?: WindowsSeclogonState;
  wfpState?: WindowsWfpStatus;
  reason?: WinNativeSandboxReason;
  problem?: WinNativeSandboxReason;
}

export class WinNativeSandboxError extends Error {
  constructor(readonly reason: WinNativeSandboxReason) {
    super(reason);
    this.name = "WinNativeSandboxError";
  }
}

/** Detects `STATUS_DLL_NOT_FOUND` (0xC0000135 / 3221225781) when VC++ Runtime is absent. */
function isMissingWindowsRuntimeError(error: WindowsSandboxError): boolean {
  if (error.code !== "srt_win_nonzero" && error.code !== "spawn_failed") return false;
  return /\b(?:3221225781|-1073741515|0x?c0000135|STATUS_DLL_NOT_FOUND|VCRUNTIME140)\b/iu.test(
    error.message,
  );
}

export function mapWindowsSandboxError(
  error: unknown,
  fallback: WinNativeSandboxReason,
): WinNativeSandboxReason {
  if (error instanceof WinNativeSandboxError) return error.reason;
  if (error instanceof SrtWinStageError) return "win_sandbox_stage_failed";
  if (error instanceof WindowsSandboxError) {
    if (isMissingWindowsRuntimeError(error)) return "win_sandbox_runtime_missing";
    switch (error.code) {
      case "srt_win_not_found":
        return "win_sandbox_binary_missing";
      case "not_provisioned":
        return "win_sandbox_not_installed";
      case "reinstall_required":
      case "srt_win_outdated":
      case "srt_win_too_old":
      case "wfp_loopback_mismatch":
      case "install_config_conflict":
        return "win_sandbox_reinstall_required";
      case "seclogon_disabled":
        return "win_sandbox_seclogon_disabled";
      case "wfp_fence_inactive":
      case "wfp_verify_bind_failed":
      case "wfp_verify_unparseable":
      case "wfp_verify_inconclusive":
        return "win_sandbox_wfp_inactive";
      case "install_timeout":
      case "srt_win_timeout":
        return "win_sandbox_uac_timeout";
      case "kept_grants_in_use":
      case "profile_grant_blocked_by_session":
      case "profile_operation_in_progress":
        return "win_sandbox_in_use";
      case "uninstall_failed":
        return "win_sandbox_uninstall_failed";
      case "install_wfp_failed":
      case "install_user_failed":
      case "install_ambient_failed":
      case "install_failed":
        // Non-admin / restricted token elevation failures surface as access denied in stderr.
        if (
          /access is denied|elevation|privilege|not an administrator|拒绝访问|权限不足/iu.test(
            error.message,
          )
        )
          return "win_sandbox_no_admin";
        return "win_sandbox_install_failed";
      default:
        return fallback;
    }
  }
  return fallback;
}

export interface WinNativeInspection {
  supported: boolean;
  installed: boolean;
  needsReinstall: boolean;
  seclogon?: WindowsSeclogonState;
  wfpState?: WindowsWfpStatus;
  reason?: WinNativeSandboxReason;
  raw?: WindowsSandboxStatus;
}

/**
 * Inspects live `srt-sandbox` account and WFP state via `checkWindowsSandboxStatusAsync` without
 * elevation. When `verifyEgress` is true, also runs `verifyWindowsWfpEgress` to prove the egress
 * fence is active for non-elevated callers (`wfp.state === "cannot-read"` is normal without admin).
 */
export async function inspectWinNativeSandbox(options: {
  platform: NodeJS.Platform;
  resourcesDir?: string;
  env?: NodeJS.ProcessEnv;
  verifyEgress?: boolean;
  onStageEvent?: SrtWinStageAudit;
}): Promise<WinNativeInspection> {
  if (options.platform !== "win32") {
    return {
      supported: false,
      installed: false,
      needsReinstall: false,
      reason: "win_sandbox_platform_unsupported",
    };
  }
  // Status checks run as the current user — always invoke the bundled original, never a staged copy.
  const bundled = await resolveBundledSrtWinSpawn({
    resourcesDir: options.resourcesDir,
    env: options.env,
  });
  if (!bundled) {
    return {
      supported: false,
      installed: false,
      needsReinstall: false,
      reason: "win_sandbox_binary_missing",
    };
  }
  try {
    const raw = await checkWindowsSandboxStatusAsync({ srtWin: bundled.spawn });
    const seclogon = raw.user.seclogon;
    const wfpState = raw.wfp.state;
    const provisioned = raw.user.provisioned && raw.user.credPresent;
    const versionMismatch =
      provisioned &&
      raw.user.setupVersion !== undefined &&
      raw.user.markerVersion !== raw.user.setupVersion;
    const loopbackMismatch = wfpState === "loopback-mismatch";

    if (seclogon === "disabled" || seclogon === "missing") {
      return {
        supported: true,
        installed: provisioned,
        needsReinstall: false,
        seclogon,
        wfpState,
        reason: "win_sandbox_seclogon_disabled",
        raw,
      };
    }
    if (!provisioned) {
      return {
        supported: true,
        installed: false,
        needsReinstall: false,
        seclogon,
        wfpState,
        reason: "win_sandbox_not_installed",
        raw,
      };
    }
    if (versionMismatch || loopbackMismatch) {
      return {
        supported: true,
        installed: true,
        needsReinstall: true,
        seclogon,
        wfpState,
        reason: "win_sandbox_reinstall_required",
        raw,
      };
    }
    if (wfpState === "absent") {
      return {
        supported: true,
        installed: true,
        needsReinstall: true,
        seclogon,
        wfpState,
        reason: "win_sandbox_wfp_inactive",
        raw,
      };
    }
    if (options.verifyEgress) {
      const staged = await resolveSrtWinSpawn({
        resourcesDir: options.resourcesDir,
        env: options.env,
        onStageEvent: options.onStageEvent,
      });
      if (!staged) {
        return {
          supported: false,
          installed: true,
          needsReinstall: false,
          reason: "win_sandbox_binary_missing",
        };
      }
      await verifyWindowsWfpEgress({ srtWin: staged.spawn, allowLoopback: false });
    }
    return {
      supported: true,
      installed: true,
      needsReinstall: false,
      seclogon,
      wfpState,
      raw,
    };
  } catch (error) {
    const reason = mapWindowsSandboxError(error, "win_sandbox_probe_failed");
    return {
      supported:
        reason !== "win_sandbox_binary_missing" && reason !== "win_sandbox_runtime_missing",
      installed:
        reason === "win_sandbox_wfp_inactive" ||
        reason === "win_sandbox_reinstall_required" ||
        reason === "win_sandbox_stage_failed",
      needsReinstall: reason === "win_sandbox_reinstall_required",
      reason,
    };
  }
}
