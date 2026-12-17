import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { withDeadline } from "../core/deadline.ts";
import { ExecError } from "../core/types.ts";
import { installWinNativeSandbox, uninstallWinNativeSandbox } from "./lifecycle.ts";
import type { SrtWinStageEvent } from "./stage.ts";
import {
  inspectWinNativeSandbox,
  mapWindowsSandboxError,
  WinNativeSandboxError,
  type WinNativeSandboxReason,
  type WinNativeSandboxStatus,
} from "./status.ts";
import { closedToolFolders, grantToolFolder, revokeToolFolder } from "./tool-folders.ts";

/** Several large folders on a slow disk; afterwards nothing is left to wait for. */
const TOOL_FOLDERS_MS = 5 * 60_000;

const WinNativeStateSchema = z.strictObject({
  enabled: z.boolean().optional(),
  dismissed: z.boolean().optional(),
  verifiedAt: z.string().optional(),
  lastError: z.string().optional(),
  /** Folders the sandbox account may read, so that turning the sandbox off can take it back. */
  toolFolders: z.array(z.string()).optional(),
});

type WinNativeState = z.infer<typeof WinNativeStateSchema>;

export type WinNativeAuditAction =
  | "win_sandbox_install"
  | "win_sandbox_uninstall"
  | "win_sandbox_verify"
  | "win_sandbox_dismiss"
  | "win_sandbox_stage"
  | "win_sandbox_stage_mismatch";

export interface WinNativeAuditEntry {
  action: WinNativeAuditAction;
  outcome: "ok" | "error";
  reason?: WinNativeSandboxReason;
  detail?: string;
}

export interface WinNativeRuntimeOptions {
  platform: NodeJS.Platform;
  dataDir: string;
  resourcesDir?: string;
  env?: NodeJS.ProcessEnv;
  audit?(entry: WinNativeAuditEntry): void | Promise<void>;
  onStateChange?(): void;
}

function stateFilePath(dataDir: string) {
  return join(dataDir, "runtimes", "win-native", "state.json");
}

async function readState(path: string): Promise<WinNativeState> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed = WinNativeStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    // First run or unreadable state file defaults safely to disabled and not dismissed.
    return {};
  }
}

async function saveState(path: string, state: WinNativeState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temp, path);
}

/**
 * Coordinates detection, one-UAC install/uninstall, and persisted enablement for the Windows
 * native sandbox fallback (`srt-win`). Serializes mutations so concurrent UI clicks never overlap
 * two UAC prompts.
 */
export function createWinNativeRuntime(options: WinNativeRuntimeOptions) {
  const path = stateFilePath(options.dataDir);
  let busy = false;
  let cached: WinNativeSandboxStatus | undefined;
  let cachedAt = 0;
  const CACHE_MS = 10_000;

  async function recordAudit(entry: WinNativeAuditEntry) {
    try {
      await options.audit?.(entry);
    } catch {
      // Audit sink failures must never hide the sandbox state or leak unhandled rejections.
    }
  }

  function handleStageEvent(event: SrtWinStageEvent) {
    void recordAudit({
      action: event.kind === "staged" ? "win_sandbox_stage" : "win_sandbox_stage_mismatch",
      outcome: event.kind === "staged" ? "ok" : "error",
      ...(event.kind !== "staged" ? { reason: "win_sandbox_stage_failed" as const } : {}),
      ...(event.detail ? { detail: event.detail } : {}),
    });
  }

  const ready = new Set<string>();
  let granting: Promise<void> = Promise.resolve();
  /**
   * Opens the folders where commands find programs, once per folder. Isolation does not depend on
   * it: without it a command only fails to find a program, so a refusal is recorded, not thrown.
   */
  async function grantTools(request: { folders: readonly string[]; denyRead: readonly string[] }) {
    const env = options.env ?? process.env;
    const folders = (await closedToolFolders({ env, ...request })).filter((it) => !ready.has(it));
    if (!folders.length) return;
    const finished = new Set((await readState(path)).toolFolders ?? []);
    const before = finished.size;
    for (const folder of folders) {
      try {
        await grantToolFolder(env, folder, finished.has(folder));
        finished.add(folder);
      } catch {
        handleStageEvent({ kind: "failed", detail: "acl_failed" });
      }
      // A folder that refused once is not walked again before every command of this session.
      ready.add(folder);
    }
    if (finished.size !== before)
      await saveState(path, { ...(await readState(path)), toolFolders: [...finished] });
  }

  async function revokeTools(signal: AbortSignal) {
    const env = options.env ?? process.env;
    for (const folder of (await readState(path)).toolFolders ?? [])
      await revokeToolFolder(env, folder, signal).catch(() => {
        // The folder may be gone; what is left names an account that is about to disappear.
      });
    ready.clear();
  }

  async function computeStatus(
    signal: AbortSignal,
    opts?: { refresh?: boolean; verifyEgress?: boolean },
  ): Promise<WinNativeSandboxStatus> {
    if (options.platform !== "win32") {
      return {
        supported: false,
        installed: false,
        active: false,
        needsReinstall: false,
        dismissed: false,
        busy: false,
        reason: "win_sandbox_platform_unsupported",
      };
    }
    const now = Date.now();
    if (!opts?.refresh && !opts?.verifyEgress && cached && now - cachedAt < CACHE_MS) {
      return { ...cached, busy };
    }
    signal.throwIfAborted();
    const state = await readState(path);
    const inspection = await inspectWinNativeSandbox({
      platform: options.platform,
      resourcesDir: options.resourcesDir,
      env: options.env,
      verifyEgress: opts?.verifyEgress && state.enabled === true,
      onStageEvent: handleStageEvent,
    });
    signal.throwIfAborted();
    const installed = inspection.installed;
    const usable =
      inspection.supported &&
      installed &&
      !inspection.needsReinstall &&
      inspection.reason !== "win_sandbox_seclogon_disabled" &&
      inspection.reason !== "win_sandbox_wfp_inactive" &&
      inspection.reason !== "win_sandbox_stage_failed";
    // Only count as active when Pi Bot's own persisted opt-in is enabled AND the live
    // srt-sandbox account + WFP check passes (or the user previously installed and enabled it).
    const active = usable && state.enabled === true;
    const status: WinNativeSandboxStatus = {
      supported: inspection.supported,
      installed,
      active,
      needsReinstall: inspection.needsReinstall,
      dismissed: state.dismissed === true,
      busy,
      ...(inspection.seclogon ? { seclogon: inspection.seclogon } : {}),
      ...(inspection.wfpState ? { wfpState: inspection.wfpState } : {}),
      ...(inspection.reason ? { reason: inspection.reason } : {}),
      ...(state.lastError
        ? { problem: state.lastError as WinNativeSandboxReason }
        : !usable && inspection.reason && inspection.reason !== "win_sandbox_not_installed"
          ? { problem: inspection.reason }
          : {}),
    };
    cached = status;
    cachedAt = Date.now();
    return status;
  }

  return {
    async status(
      signal: AbortSignal,
      opts?: { refresh?: boolean; verifyEgress?: boolean },
    ): Promise<WinNativeSandboxStatus> {
      return computeStatus(signal, opts);
    },

    /** Fast gate used by `sandbox-profiles.ts` before spawning a Windows isolation probe. */
    async isEnabledForProbe(signal: AbortSignal): Promise<boolean> {
      if (options.platform !== "win32") return false;
      const state = await readState(path);
      if (state.enabled !== true) return false;
      const current = await computeStatus(signal, { refresh: true, verifyEgress: true });
      return current.active;
    },

    async install(confirmed: true, signal: AbortSignal): Promise<WinNativeSandboxStatus> {
      if (confirmed !== true) throw new WinNativeSandboxError("win_sandbox_confirmation_required");
      if (options.platform !== "win32")
        throw new WinNativeSandboxError("win_sandbox_platform_unsupported");
      if (busy) throw new WinNativeSandboxError("win_sandbox_busy");
      busy = true;
      try {
        const current = await inspectWinNativeSandbox({
          platform: options.platform,
          resourcesDir: options.resourcesDir,
          env: options.env,
          onStageEvent: handleStageEvent,
        });
        await installWinNativeSandbox({
          platform: options.platform,
          resourcesDir: options.resourcesDir,
          env: options.env,
          force: current.needsReinstall || current.installed,
          signal,
          onStageEvent: handleStageEvent,
        });
        // A new account starts without any of the old one's entries.
        ready.clear();
        await saveState(path, {
          enabled: true,
          dismissed: false,
          verifiedAt: new Date().toISOString(),
        });
        cached = undefined;
        await recordAudit({ action: "win_sandbox_install", outcome: "ok" });
        options.onStateChange?.();
        return await computeStatus(signal, { refresh: true });
      } catch (error) {
        const reason = mapWindowsSandboxError(error, "win_sandbox_install_failed");
        const previous = await readState(path);
        await saveState(path, { ...previous, lastError: reason });
        cached = undefined;
        await recordAudit({ action: "win_sandbox_install", outcome: "error", reason });
        options.onStateChange?.();
        throw new WinNativeSandboxError(reason);
      } finally {
        busy = false;
      }
    },

    async uninstall(confirmed: true, signal: AbortSignal): Promise<WinNativeSandboxStatus> {
      if (confirmed !== true) throw new WinNativeSandboxError("win_sandbox_confirmation_required");
      if (options.platform !== "win32")
        throw new WinNativeSandboxError("win_sandbox_platform_unsupported");
      if (busy) throw new WinNativeSandboxError("win_sandbox_busy");
      busy = true;
      try {
        // If the person then declines the Windows prompt, the next command grants them again.
        await revokeTools(signal);
        await uninstallWinNativeSandbox({
          platform: options.platform,
          resourcesDir: options.resourcesDir,
          env: options.env,
          signal,
        });
        await saveState(path, {
          enabled: false,
          dismissed: false,
        });
        cached = undefined;
        await recordAudit({ action: "win_sandbox_uninstall", outcome: "ok" });
        options.onStateChange?.();
        return await computeStatus(signal, { refresh: true });
      } catch (error) {
        const reason = mapWindowsSandboxError(error, "win_sandbox_uninstall_failed");
        const previous = await readState(path);
        await saveState(path, { ...previous, lastError: reason });
        cached = undefined;
        await recordAudit({ action: "win_sandbox_uninstall", outcome: "error", reason });
        options.onStateChange?.();
        throw new WinNativeSandboxError(reason);
      } finally {
        busy = false;
      }
    },

    async dismiss(signal: AbortSignal): Promise<WinNativeSandboxStatus> {
      signal.throwIfAborted();
      const previous = await readState(path);
      await saveState(path, { ...previous, dismissed: true, lastError: undefined });
      cached = undefined;
      await recordAudit({ action: "win_sandbox_dismiss", outcome: "ok" });
      options.onStateChange?.();
      return await computeStatus(signal, { refresh: true });
    },

    /**
     * Called while a command is prepared; only new folders cost anything. A cancelled command
     * stops waiting, but a started grant is finished: half of one would look complete.
     */
    openToolFolders(
      request: { folders: readonly string[]; denyRead: readonly string[] },
      signal: AbortSignal,
    ): Promise<void> {
      granting = granting
        .then(() => grantTools(request))
        .catch(() => handleStageEvent({ kind: "failed", detail: "acl_failed" }));
      return withDeadline(
        granting,
        TOOL_FOLDERS_MS,
        new ExecError("isolation_unavailable", "tool_folders_timeout"),
        signal,
      );
    },

    invalidate() {
      cached = undefined;
      cachedAt = 0;
    },

    onStageEvent: handleStageEvent,
  };
}

export type WinNativeRuntime = ReturnType<typeof createWinNativeRuntime>;
