import {
  installWindowsSandboxAsync,
  uninstallWindowsSandbox,
  verifyWindowsWfpEgress,
  WindowsSandboxError,
} from "@anthropic-ai/sandbox-runtime";
import { resolveSrtWinSpawn } from "./paths.ts";
import {
  inspectWinNativeSandbox,
  mapWindowsSandboxError,
  type WinNativeInspection,
  WinNativeSandboxError,
} from "./status.ts";

/** UAC prompt + user/WFP provisioning timeout. Bounded so a dismissed dialog never hangs. */
const INSTALL_TIMEOUT_MS = 120_000;
const UNINSTALL_TIMEOUT_MS = 60_000;

export interface WinNativeLifecycleOptions {
  platform: NodeJS.Platform;
  resourcesDir?: string;
  env?: NodeJS.ProcessEnv;
  force?: boolean;
  signal: AbortSignal;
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
  const resolved = await resolveSrtWinSpawn({
    resourcesDir: options.resourcesDir,
    env: options.env,
  });
  if (!resolved) throw new WinNativeSandboxError("win_sandbox_binary_missing");

  try {
    const result = await installWindowsSandboxAsync({
      srtWin: resolved.spawn,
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
  // sandbox without confirmed network isolation.
  try {
    await verifyWindowsWfpEgress({ srtWin: resolved.spawn, allowLoopback: false });
  } catch (error) {
    throw new WinNativeSandboxError(mapWindowsSandboxError(error, "win_sandbox_wfp_inactive"));
  }

  const inspection = await inspectWinNativeSandbox({
    platform: options.platform,
    resourcesDir: options.resourcesDir,
    env: options.env,
    verifyEgress: false,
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
  const resolved = await resolveSrtWinSpawn({
    resourcesDir: options.resourcesDir,
    env: options.env,
  });
  if (!resolved) throw new WinNativeSandboxError("win_sandbox_binary_missing");

  try {
    const result = uninstallWindowsSandbox({
      srtWin: resolved.spawn,
      timeoutMs: UNINSTALL_TIMEOUT_MS,
    });
    if (result.cancelled) {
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
