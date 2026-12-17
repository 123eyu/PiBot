import {
  createWinNativeRuntime,
  createWslRuntime,
  installedWindowsRoot,
  isManagedWslDistributionName,
  type SrtWinStageEvent,
  type WinNativeAuditEntry,
  WinNativeSandboxError,
  type WslAuditEvent,
  type WslDistributionChoice,
  WslError,
  type WslSelfTestResult,
  type WslSetupProgress,
  wslAlpineRelease,
} from "@pibot/execution";
import { RpcError, RpcErrorCodes, type WslProgress, type WslStatus } from "@pibot/protocol-base";
import { BotsRepo, RunsRepo } from "@pibot/storage";
import { abortable } from "../../core/abort.ts";
import type { KernelRegisterRpc } from "../../core/business-rpc.ts";
import type { LocalService } from "../../local-service.ts";

const empty = {
  active: false,
  offer: false,
  dismissed: false,
  busy: false,
  reboot: false,
  available: false,
  failedChecks: [],
  distributions: [],
} satisfies WslStatus;

export class WslIsolation {
  private readonly runtime: ReturnType<typeof createWslRuntime>;
  private readonly native: ReturnType<typeof createWinNativeRuntime>;
  private offerHandled = false;
  private offerDeferred = false;
  private offerWaiter?: { settled: Promise<void>; finish(): void };
  private busy = false;
  private progress?: WslProgress;
  private lastProgressEmitAt = 0;
  private jobController?: AbortController;
  private activeJob?: Promise<void>;
  private problem: WslStatus["problem"];
  private failedChecks: WslStatus["failedChecks"] = [];
  private readonly verified = new Map<string, WslSelfTestResult>();
  private bootProbe?: Promise<unknown>;
  private download?: WslStatus["download"];
  private lastStatus?: WslStatus;

  constructor(private readonly local: LocalService) {
    const { appVersion, dataDir, env, platform, proxy, resourcesDir } = local.deps;
    this.runtime = createWslRuntime({
      appVersion: appVersion ?? "unknown",
      dataDir,
      platform,
      systemRoot: installedWindowsRoot(env),
      proxy,
      audit: (event) => this.audit(event),
    });
    this.native = createWinNativeRuntime({
      platform,
      dataDir,
      resourcesDir,
      env,
      audit: (entry) => this.auditNative(entry),
      onStateChange: () => {
        this.local.target.invalidateIsolationStatus?.();
        this.changed();
      },
    });
  }

  private auditNative(entry: WinNativeAuditEntry) {
    const { db } = this.local.deps;
    const main = new BotsRepo(db).getMain();
    if (!main) return;
    this.local.approvals.audit.append({
      botId: main.id,
      kind: "exec.finished",
      summary: `Windows native sandbox ${entry.action} / Windows 原生沙箱 ${entry.action}`,
      detail: {
        actor: "user",
        toolName: `win_sandbox.${entry.action}`,
        target: "srt_win",
        reasonCode: entry.detail ?? entry.reason ?? entry.outcome,
      },
    });
  }

  recordNativeStageEvent(event: SrtWinStageEvent) {
    this.native.onStageEvent(event);
  }

  isNativeEnabledForProbe(signal: AbortSignal): Promise<boolean> {
    return this.native.isEnabledForProbe(signal);
  }

  openNativeToolFolders(...args: Parameters<WslIsolation["native"]["openToolFolders"]>) {
    return this.native.openToolFolders(...args);
  }

  /** Synchronous snapshot of whether WSL2 isolation is currently verified active (populated at boot and on every status refresh). */
  isActiveSync(): boolean {
    return this.local.deps.platform === "win32" && this.lastStatus?.active === true;
  }

  /**
   * True when Windows WSL2 isolation is currently selected and verified active.
   * Used by YOLO and permissions views so verified WSL2 isolation never reports `windows_unisolated`.
   */
  async isActiveForIsolation(signal: AbortSignal): Promise<boolean> {
    if (this.local.deps.platform !== "win32") return false;
    if (this.lastStatus && !this.busy) return this.lastStatus.active;
    try {
      // Join startup's check instead of running the same slow Windows queries a second time.
      if (this.bootProbe) {
        await abortable(this.bootProbe, signal);
        if (this.lastStatus && !this.busy) return this.lastStatus.active;
      }
      const current = await this.status(AbortSignal.any([signal, this.signal(20_000)]));
      return current.active;
    } catch {
      signal.throwIfAborted();
      return this.lastStatus?.active === true;
    }
  }

  /** True when WSL cannot be enabled on this Windows host and native sandbox can be offered. */
  canOfferNativeSandbox(): boolean {
    const state = this.lastStatus;
    if (!state || state.active || !state.nativeSandbox) return false;
    const wslCanEnable =
      state.available ||
      state.reason === "wsl_feature_disabled" ||
      state.reason === "wsl_kernel_missing";
    if (wslCanEnable) return false;
    return (
      state.nativeSandbox.supported &&
      !state.nativeSandbox.active &&
      !state.nativeSandbox.dismissed &&
      state.nativeSandbox.problem !== "win_sandbox_no_admin" &&
      state.nativeSandbox.problem !== "win_sandbox_seclogon_disabled"
    );
  }

  private audit(event: WslAuditEvent) {
    const { db } = this.local.deps;
    const main = new BotsRepo(db).getMain();
    if (!main) throw new WslError("wsl_unavailable");
    this.local.approvals.audit.append({
      botId: main.id,
      kind: event.outcome === "started" ? "exec.started" : "exec.finished",
      summary: `WSL isolation ${event.action} / WSL 隔离 ${event.action}`,
      detail: {
        actor: "user",
        toolName: `wsl.${event.action}`,
        target: event.source,
        reasonCode: event.reason ?? event.outcome,
        ...(event.failedChecks?.length ? { fields: [...event.failedChecks] } : {}),
      },
    });
  }

  private changed() {
    if (!this.local.shutdown.signal.aborted)
      this.local.deps.peer.emit("permissions.wslIsolation.changed", {});
  }

  private emitPermissionsChanged() {
    this.local.target.invalidateIsolationStatus?.();
    void this.local.permissions.get().then(
      (value) => {
        if (!this.local.shutdown.signal.aborted)
          this.local.deps.peer.emit("permissions.changed", value);
      },
      () => {
        // Best-effort refresh; permissions RPC remains source of truth on next read.
      },
    );
  }

  private setProgress(next: WslProgress) {
    const phaseChanged =
      this.progress?.phase !== next.phase || this.progress?.mirror !== next.mirror;
    this.progress = next;
    const now = Date.now();
    if (phaseChanged || next.percent === 100 || now - this.lastProgressEmitAt >= 350) {
      this.lastProgressEmitAt = now;
      this.changed();
    }
  }

  private fromSetupProgress(update: WslSetupProgress): WslProgress {
    if (update.phase === "downloading") {
      return {
        phase: "downloading",
        percent: update.percent,
        downloadedBytes: update.downloadedBytes,
        totalBytes: update.totalBytes,
        mirror: update.mirror,
      };
    }
    return { phase: update.phase };
  }

  /** Resolves once startup's check has ended, however it ended. */
  async startupChecked() {
    await this.bootProbe;
  }

  start() {
    const signal = this.signal(120_000);
    this.bootProbe = this.status(signal)
      .catch(() => {
        if (!signal.aborted) this.local.deps.logger.warn("WSL isolation startup check unavailable");
      })
      .finally(() => {
        this.bootProbe = undefined;
        this.changed();
      });
  }

  async offerForCommand(runId: string, signal: AbortSignal) {
    if (this.offerHandled || this.offerDeferred || this.local.deps.interactiveAttached?.() !== true)
      return;
    // Remote callers cannot answer the first-use card on this desktop.
    if (new RunsRepo(this.local.deps.db).get(runId)?.origin !== "desktop") return;
    if (this.offerWaiter) return this.waitForDecision(signal);
    if (this.bootProbe) await abortable(this.bootProbe, signal);
    if (this.offerWaiter) return this.waitForDecision(signal);
    if (this.offerHandled) return;
    const state = await this.status(AbortSignal.any([signal, this.signal(120_000)]));
    if (this.offerWaiter) return this.waitForDecision(signal);
    if (
      this.offerHandled ||
      state.active ||
      state.selection ||
      state.dismissed ||
      state.reboot ||
      (!state.available &&
        state.reason !== "wsl_feature_disabled" &&
        state.reason !== "wsl_kernel_missing")
    )
      return;
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.offerWaiter = { settled, finish };
    this.changed();
    return this.waitForDecision(signal);
  }

  private async waitForDecision(signal: AbortSignal) {
    const pending = this.offerWaiter?.settled;
    if (!pending) return;
    const wait = AbortSignal.timeout(180_000);
    try {
      await abortable(pending, AbortSignal.any([signal, wait, this.local.shutdown.signal]));
    } catch (error) {
      signal.throwIfAborted();
      this.local.shutdown.signal.throwIfAborted();
      if (!wait.aborted) throw error;
      // A deferred setup cannot stop the native approval route indefinitely: the card stays
      // available, but only the first unanswered command waits for it, not every later one.
      this.offerDeferred = true;
    }
  }

  async verifyWorkspace(choice: WslDistributionChoice, workspace: string, signal: AbortSignal) {
    try {
      return await this.runtime.verify(
        choice,
        workspace,
        AbortSignal.any([signal, this.signal(120_000)]),
      );
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof WslError &&
        (error.reason === "wsl_busy" ||
          error.reason === "wsl_unresponsive" ||
          error.reason === "wsl_path_unsupported" ||
          error.reason === "wsl_distribution_not_initialized")
      )
        return undefined;
      throw error;
    }
  }

  private signal(timeout: number) {
    return AbortSignal.any([this.local.shutdown.signal, AbortSignal.timeout(timeout)]);
  }

  private async setupTest(choice: WslDistributionChoice, signal: AbortSignal, refresh = false) {
    const key = choice.kind === "managed" ? "managed" : `existing:${choice.name.toLowerCase()}`;
    const cached = this.verified.get(key);
    if (!refresh && cached?.passed) return cached;
    if (refresh) this.verified.delete(key);
    const workspace = await this.runtime.setupWorkspace(signal);
    const test = await this.runtime.verify(
      choice,
      workspace,
      signal,
      refresh ? { refresh: true } : undefined,
    );
    // A ready selection or the most recent retry is all the UI needs to remember in memory.
    this.verified.clear();
    this.verified.set(key, test);
    return test;
  }

  private snapshotBusyStatus(): WslStatus {
    const base = this.lastStatus ?? empty;
    return {
      ...base,
      busy: this.busy,
      ...(this.progress ? { progress: this.progress } : {}),
      problem: this.problem,
      failedChecks: this.problem ? this.failedChecks : base.failedChecks,
    };
  }

  async status(signal: AbortSignal, refresh = false): Promise<WslStatus> {
    if (this.busy && this.lastStatus) {
      return this.snapshotBusyStatus();
    }
    const result = await this.runtime.detect(signal, refresh);
    const saved = await this.runtime.setupState(signal).catch((error) => {
      signal.throwIfAborted();
      if (!(error instanceof WslError)) throw error;
      return error;
    });
    if (saved instanceof WslError) {
      const nativeSandbox = await this.native.status(signal, { refresh }).catch(() => undefined);
      const status: WslStatus = {
        ...empty,
        busy: this.busy,
        ...(this.progress ? { progress: this.progress } : {}),
        reason: saved.reason,
        problem: this.problem,
        ...(nativeSandbox ? { nativeSandbox } : {}),
      };
      this.lastStatus = status;
      return status;
    }
    if (saved.dismissed || saved.selection) this.offerHandled = true;
    let test: WslSelfTestResult | undefined;
    let reason: WslStatus["reason"] = result.available ? undefined : result.reason;
    if (result.available && !saved.reboot && !this.download && !this.busy) {
      try {
        const release = wslAlpineRelease(await this.runtime.architecture(signal));
        if (release)
          this.download = {
            version: release.version,
            bytes: release.setupBytes,
            origin: "dl-cdn.alpinelinux.org",
          };
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof WslError)) throw error;
        // The existing distro can still be selected if a managed image is unavailable.
        if (!saved.selection) reason = error.reason;
      }
    }
    if (result.available && !saved.reboot && saved.selection && !this.busy) {
      try {
        test = await this.setupTest(saved.selection, signal, refresh);
        if (!test.passed) reason = "wsl_checks_failed";
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof WslError)) throw error;
        reason = error.reason;
      }
    }
    const nativeSandbox = await this.native.status(signal, { refresh }).catch(() => undefined);
    const status: WslStatus = {
      active: test?.passed === true,
      available: result.available,
      selection: saved.selection,
      offer: !!this.offerWaiter && !saved.dismissed && !saved.selection,
      dismissed: saved.dismissed,
      busy: this.busy,
      ...(this.progress ? { progress: this.progress } : {}),
      reboot: saved.reboot,
      distributions: result.distributions.filter(
        (item) => !isManagedWslDistributionName(item.name),
      ),
      download: this.download,
      reason,
      problem: this.problem,
      failedChecks: this.problem ? this.failedChecks : (test?.failedChecks ?? []),
      ...(nativeSandbox ? { nativeSandbox } : {}),
    };
    this.lastStatus = status;
    return status;
  }

  private launchBackgroundJob(
    initialPhase: WslProgress["phase"],
    work: (signal: AbortSignal) => Promise<{ finishOffer: boolean; refreshPermissions: boolean }>,
  ): WslStatus {
    const controller = new AbortController();
    this.jobController = controller;
    this.busy = true;
    this.problem = undefined;
    this.failedChecks = [];
    this.lastProgressEmitAt = 0;
    this.progress = { phase: initialPhase };
    this.changed();

    const signal = AbortSignal.any([
      this.local.shutdown.signal,
      controller.signal,
      AbortSignal.timeout(15 * 60_000),
    ]);

    const job = (async () => {
      let refreshPermissions = false;
      try {
        const outcome = await work(signal);
        refreshPermissions = outcome.refreshPermissions;
        if (!this.problem) {
          this.offerWaiter?.finish();
          this.offerWaiter = undefined;
          if (outcome.finishOffer) this.offerHandled = true;
        }
      } catch (error) {
        if (controller.signal.aborted) {
          this.problem = "wsl_cancelled";
        } else if (error instanceof WslError) {
          this.problem = error.reason;
        } else if (error instanceof WinNativeSandboxError) {
          // Native sandbox errors are persisted on nativeSandbox.problem for plain-language UI recovery.
        } else if (!this.local.shutdown.signal.aborted) {
          this.local.deps.logger.warn("WSL isolation background job failed");
          this.problem = "wsl_unavailable";
        }
      } finally {
        this.busy = false;
        this.progress = undefined;
        if (this.jobController === controller) this.jobController = undefined;
        if (!this.local.shutdown.signal.aborted) {
          await this.status(this.signal(120_000), true).catch(() => undefined);
          if (refreshPermissions) this.emitPermissionsChanged();
          this.changed();
        }
      }
    })();

    this.activeJob = job.finally(() => {
      if (this.activeJob === job) this.activeJob = undefined;
    });
    return this.snapshotBusyStatus();
  }

  register(handle: KernelRegisterRpc) {
    handle("permissions.wslIsolation", async (params, context) => {
      if (!context.desktopRenderer)
        throw new RpcError(RpcErrorCodes.unsupported, "wsl_platform_unsupported");
      if (params.action === "status") {
        // The arrival of an interactive request does not cancel startup's read-only probe.
        if (this.bootProbe) await this.bootProbe;
        if (this.busy && this.lastStatus) return this.snapshotBusyStatus();
        return this.status(AbortSignal.any([context.signal, this.signal(120_000)]), params.refresh);
      }
      if (params.action === "cancel") {
        if (this.jobController) {
          this.jobController.abort();
          this.problem = "wsl_cancelled";
          this.changed();
        }
        return this.busy && this.lastStatus
          ? this.snapshotBusyStatus()
          : this.status(AbortSignal.any([context.signal, this.signal(60_000)]));
      }
      if (this.busy) throw new RpcError(RpcErrorCodes.invalidParams, "wsl_busy");
      context.signal.throwIfAborted();

      // Long-running setup / install / uninstall run as a cancellable background job so the RPC
      // returns immediately with live progress instead of hitting the 120 s request guard.
      if (params.action === "enable") {
        return this.launchBackgroundJob("enabling", async (signal) => {
          await this.runtime.enableFeature(params.confirm, signal);
          return { finishOffer: false, refreshPermissions: false };
        });
      }
      if (params.action === "select") {
        const { choice, confirm } = params;
        const initialPhase = choice.kind === "managed" ? "downloading" : "configuring";
        return this.launchBackgroundJob(initialPhase, async (signal) => {
          const detected = await this.runtime.detect(signal);
          if (!detected.available) throw new WslError("wsl_unavailable");
          if ((await this.runtime.setupState(signal)).reboot)
            throw new WslError("wsl_restart_required");
          if (choice.kind === "managed") {
            await this.runtime.prepareManaged(confirm, signal, (update) =>
              this.setProgress(this.fromSetupProgress(update)),
            );
          } else {
            this.setProgress({ phase: "configuring" });
            await this.runtime.prepareExisting(choice.name, confirm, signal);
          }
          this.setProgress({ phase: "verifying" });
          const test = await this.setupTest(choice, signal, true);
          if (test.passed) {
            await this.runtime.selectForCommands(choice, confirm, signal);
          } else {
            this.failedChecks = test.failedChecks;
            this.problem = "wsl_checks_failed";
          }
          return { finishOffer: true, refreshPermissions: true };
        });
      }
      if (params.action === "installNative") {
        return this.launchBackgroundJob("installing_native", async (signal) => {
          await this.native.install(params.confirm, signal);
          return { finishOffer: true, refreshPermissions: true };
        });
      }
      if (params.action === "uninstallNative") {
        return this.launchBackgroundJob("uninstalling_native", async (signal) => {
          await this.native.uninstall(params.confirm, signal);
          return { finishOffer: true, refreshPermissions: true };
        });
      }

      // Fast synchronous mutations: disable / dismiss / dismissNative.
      this.busy = true;
      this.problem = undefined;
      this.failedChecks = [];
      this.changed();
      let refreshPermissions = false;
      try {
        const signal = this.signal(60_000);
        if (params.action === "disable") {
          await this.runtime.selectForCommands(undefined, params.confirm, signal);
          this.verified.clear();
          refreshPermissions = true;
        } else if (params.action === "dismiss") {
          await this.runtime.dismissSetup(signal);
        } else if (params.action === "dismissNative") {
          await this.native.dismiss(signal);
        }
        this.offerWaiter?.finish();
        this.offerWaiter = undefined;
        this.offerHandled = true;
      } catch (error) {
        if (!(error instanceof WslError)) throw error;
        this.problem = error.reason;
      } finally {
        this.busy = false;
        this.changed();
      }
      const next = await this.status(this.signal(120_000), true);
      if (refreshPermissions) this.emitPermissionsChanged();
      return next;
    });
  }
}

export function registerWslIsolationRpc(handle: KernelRegisterRpc, local: LocalService) {
  if (local.wslIsolation) local.wslIsolation.register(handle);
  else
    handle("permissions.wslIsolation", async (params) => {
      if (params.action !== "status")
        throw new RpcError(RpcErrorCodes.unsupported, "wsl_platform_unsupported");
      return { ...empty, reason: "wsl_platform_unsupported" };
    });
}
