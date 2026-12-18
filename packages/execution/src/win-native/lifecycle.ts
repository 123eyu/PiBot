import { spawn } from "node:child_process";
import {
  installWindowsSandboxAsync,
  type SrtWinSpawn,
  verifyWindowsWfpEgress,
  WindowsSandboxError,
  type WindowsSandboxErrorCode,
} from "@anthropic-ai/sandbox-runtime";
import { resolveBundledSrtWinSpawn, resolveSrtWinSpawn } from "./paths.ts";
import type { SrtWinStageAudit } from "./stage.ts";
import {
  inspectWinNativeSandbox,
  mapWindowsSandboxError,
  type WinNativeInspection,
  WinNativeSandboxError,
} from "./status.ts";

/**
 * How long the Windows prompt may stay unanswered. Bounded so an ignored dialog never hangs, but
 * long enough for a person who has to find the window first: at one minute, turning the sandbox
 * off timed out while its owner was still reaching for the prompt, which then did nothing.
 */
const INSTALL_TIMEOUT_MS = 300_000;
const UNINSTALL_TIMEOUT_MS = 300_000;
// srt-win exit codes of the pinned sandbox-runtime (not exported by it).
const SRT_WIN_UAC_DECLINED = 10;
const SRT_WIN_IN_USE: Record<number, WindowsSandboxErrorCode> = {
  22: "kept_grants_in_use",
  24: "profile_grant_blocked_by_session",
  25: "profile_operation_in_progress",
};

export interface WinNativeLifecycleOptions {
  platform: NodeJS.Platform;
  resourcesDir?: string;
  env?: NodeJS.ProcessEnv;
  force?: boolean;
  signal: AbortSignal;
  onStageEvent?: SrtWinStageAudit;
}

export interface WinNativeInstallResult {
  inspection: WinNativeInspection;
  cancelled?: boolean;
}

/**
 * Installs the Windows native sandbox (`srt-sandbox` account + WFP egress fence) via
 * `@anthropic-ai/sandbox-runtime`'s elevated installer. Always passes `skipProfileGrant: true`
 * so the user's profile is never opened broadly; Pi Bot grants only explicit workspace and
 * toolchain paths per session.
 */
export async function installWinNativeSandbox(
  options: WinNativeLifecycleOptions,
): Promise<WinNativeInstallResult> {
  if (options.platform !== "win32")
    throw new WinNativeSandboxError("win_sandbox_platform_unsupported");
  options.signal.throwIfAborted();
  // Elevated install behind UAC MUST execute the bundled original binary (admin can read per-user
  // installs), never a staged copy in %ProgramData%.
  const bundled = await resolveBundledSrtWinSpawn({
    resourcesDir: options.resourcesDir,
    env: options.env,
  });
  if (!bundled) throw new WinNativeSandboxError("win_sandbox_binary_missing");

  try {
    const result = await installWindowsSandboxAsync({
      srtWin: bundled.spawn,
      // Keep the user profile closed; workspace and toolchain paths are granted explicitly.
      skipProfileGrant: true,
      allowLoopback: false,
      force: options.force,
      timeoutMs: INSTALL_TIMEOUT_MS,
    });
    options.signal.throwIfAborted();
    if (result.cancelled) {
      throw new WinNativeSandboxError("win_sandbox_uac_cancelled");
    }
  } catch (error) {
    if (error instanceof WinNativeSandboxError) throw error;
    throw new WinNativeSandboxError(mapWindowsSandboxError(error, "win_sandbox_install_failed"));
  }

  // Verify the WFP egress fence behaviorally right after install so we never advertise an active
  // sandbox without confirmed network isolation. This runs under srt-sandbox, so use the verified
  // staged copy (SHA-256 checked with explicit ACL).
  try {
    const staged = await resolveSrtWinSpawn({
      resourcesDir: options.resourcesDir,
      env: options.env,
      onStageEvent: options.onStageEvent,
    });
    if (!staged) throw new WinNativeSandboxError("win_sandbox_binary_missing");
    await verifyWindowsWfpEgress({ srtWin: staged.spawn, allowLoopback: false });
  } catch (error) {
    throw new WinNativeSandboxError(mapWindowsSandboxError(error, "win_sandbox_wfp_inactive"));
  }

  const inspection = await inspectWinNativeSandbox({
    platform: options.platform,
    resourcesDir: options.resourcesDir,
    env: options.env,
    verifyEgress: false,
    onStageEvent: options.onStageEvent,
  });
  if (!inspection.installed || inspection.needsReinstall) {
    throw new WinNativeSandboxError(inspection.reason ?? "win_sandbox_probe_failed");
  }
  return { inspection };
}

/**
 * Uninstalls the Windows native sandbox (`srt-sandbox` account, stored credential, WFP filters,
 * and sandbox-owned ACEs) via one UAC prompt.
 */
export async function uninstallWinNativeSandbox(
  options: Omit<WinNativeLifecycleOptions, "force">,
): Promise<{ cancelled: boolean }> {
  if (options.platform !== "win32")
    throw new WinNativeSandboxError("win_sandbox_platform_unsupported");
  options.signal.throwIfAborted();
  // Elevated uninstall behind UAC MUST execute the bundled original binary, never a staged copy.
  const bundled = await resolveBundledSrtWinSpawn({
    resourcesDir: options.resourcesDir,
    env: options.env,
  });
  if (!bundled) throw new WinNativeSandboxError("win_sandbox_binary_missing");

  try {
    const status = await runUninstall(bundled.spawn, options.signal);
    if (status === SRT_WIN_UAC_DECLINED) {
      throw new WinNativeSandboxError("win_sandbox_uac_cancelled");
    }
    return { cancelled: false };
  } catch (error) {
    if (error instanceof WinNativeSandboxError) throw error;
    if (error instanceof WindowsSandboxError && error.code === "not_provisioned") {
      return { cancelled: false };
    }
    throw new WinNativeSandboxError(mapWindowsSandboxError(error, "win_sandbox_uninstall_failed"));
  }
}

/**
 * The library's uninstall waits with spawnSync, which froze the whole brain (chats, routines, the
 * phone) for as long as the Windows prompt stayed open; this waits without blocking it.
 */
function runUninstall(srtWin: SrtWinSpawn, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(srtWin.exe, [...srtWin.prependArgs, "uninstall"], {
      windowsHide: true,
      signal,
      timeout: UNINSTALL_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const keep = (chunk: string) => {
      if (output.length < 4096) output += chunk.slice(0, 4096 - output.length);
    };
    child.stdout.setEncoding("utf8").on("data", keep);
    child.stderr.setEncoding("utf8").on("data", keep);
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    child.once("error", (error) => {
      fail(
        error.name === "AbortError"
          ? error
          : new WindowsSandboxError(
              "spawn_failed",
              `srt-win uninstall: ${error.message}`,
              "uninstall",
            ),
      );
    });
    child.once("close", (status, killed) => {
      if (signal.aborted) return fail(signal.reason);
      if (killed)
        return fail(
          new WindowsSandboxError(
            "srt_win_timeout",
            `srt-win uninstall timed out after ${UNINSTALL_TIMEOUT_MS}ms`,
            "uninstall",
          ),
        );
      const busy = status === null ? undefined : SRT_WIN_IN_USE[status];
      if (busy)
        return fail(
          new WindowsSandboxError(busy, `srt-win uninstall: ${output.trim()}`, "uninstall"),
        );
      if (status !== 0 && status !== SRT_WIN_UAC_DECLINED)
        return fail(
          new WindowsSandboxError(
            "uninstall_failed",
            `srt-win uninstall failed (exit ${status}): ${output.trim()}`,
            "uninstall",
          ),
        );
      settled = true;
      resolve(status);
    });
  });
}
