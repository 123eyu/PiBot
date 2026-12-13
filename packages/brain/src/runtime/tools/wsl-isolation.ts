import {
  createWslRuntime,
  installedWindowsRoot,
  MANAGED_WSL_DISTRIBUTION,
  type WslAuditEvent,
  type WslDistributionChoice,
  WslError,
  type WslSelfTestResult,
  wslAlpineRelease,
} from "@pibot/execution";
import { RpcError, RpcErrorCodes, type WslStatus } from "@pibot/protocol-base";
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
  private offered = false;
  private offerHandled = false;
  private offerWaiter?: { settled: Promise<void>; finish(): void };
  private busy = false;
  private problem: WslStatus["problem"];
  private failedChecks: WslStatus["failedChecks"] = [];
  private readonly verified = new Map<string, WslSelfTestResult>();
  private bootProbe?: Promise<unknown>;
  private download?: WslStatus["download"];

  constructor(private readonly local: LocalService) {
    const { appVersion, dataDir, env, platform } = local.deps;
    this.runtime = createWslRuntime({
      appVersion: appVersion ?? "unknown",
      dataDir,
      platform,
      systemRoot: installedWindowsRoot(env),
      audit: (event) => this.audit(event),
    });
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
    if (this.offerHandled || this.local.deps.interactiveAttached?.() !== true) return;
    // Remote callers cannot answer the first-use card on this desktop.
    if (new RunsRepo(this.local.deps.db).get(runId)?.origin !== "desktop") return;
    if (this.offerWaiter) return this.waitForDecision(this.offerWaiter.settled, signal);
    if (this.offered) return;
    if (this.bootProbe) await abortable(this.bootProbe, signal);
    if (this.offerWaiter) return this.waitForDecision(this.offerWaiter.settled, signal);
    if (this.offerHandled || this.offered) return;
    const state = await this.status(AbortSignal.any([signal, this.signal(120_000)]));
    if (this.offerWaiter) return this.waitForDecision(this.offerWaiter.settled, signal);
    if (
      this.offered ||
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
    this.offered = true;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.offerWaiter = { settled: promise, finish: resolve };
    this.changed();
    return this.waitForDecision(promise, signal);
  }

  private async waitForDecision(promise: Promise<void>, signal: AbortSignal) {
    const wait = AbortSignal.timeout(180_000);
    try {
      await abortable(promise, AbortSignal.any([signal, wait, this.local.shutdown.signal]));
    } catch (error) {
      signal.throwIfAborted();
      this.local.shutdown.signal.throwIfAborted();
      if (!wait.aborted) throw error;
      // A deferred setup cannot stop the native approval route indefinitely.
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

  async status(signal: AbortSignal, refresh = false): Promise<WslStatus> {
    const result = await this.runtime.detect(signal, refresh);
    const saved = await this.runtime.setupState(signal).catch((error) => {
      signal.throwIfAborted();
      if (!(error instanceof WslError)) throw error;
      return error;
    });
    if (saved instanceof WslError) return { ...empty, reason: saved.reason, problem: this.problem };
    if (saved.dismissed || saved.selection) this.offerHandled = true;
    let test: WslSelfTestResult | undefined;
    let reason: WslStatus["reason"] = result.available ? undefined : result.reason;
    if (result.available && !saved.reboot && !this.download && !this.busy) {
      try {
        const release = wslAlpineRelease(await this.runtime.architecture(signal));
        if (release)
          this.download = {
            version: release.version,
            bytes: release.bytes,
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
    return {
      active: test?.passed === true,
      available: result.available,
      selection: saved.selection,
      offer: this.offered && !saved.dismissed && !saved.selection,
      dismissed: saved.dismissed,
      busy: this.busy,
      reboot: saved.reboot,
      distributions: result.distributions.filter(
        (item) => item.name.toLowerCase() !== MANAGED_WSL_DISTRIBUTION,
      ),
      download: this.download,
      reason,
      problem: this.problem,
      failedChecks: this.problem ? this.failedChecks : (test?.failedChecks ?? []),
    };
  }

  register(handle: KernelRegisterRpc) {
    handle("permissions.wslIsolation", async (params, context) => {
      if (!context.desktopRenderer)
        throw new RpcError(RpcErrorCodes.unsupported, "wsl_platform_unsupported");
      if (params.action === "status") {
        // The arrival of an interactive request does not cancel startup's read-only probe.
        if (this.bootProbe) await this.bootProbe;
        return this.status(AbortSignal.any([context.signal, this.signal(120_000)]), params.refresh);
      }
      if (this.busy) throw new RpcError(RpcErrorCodes.invalidParams, "wsl_busy");
      context.signal.throwIfAborted();
      this.busy = true;
      this.problem = undefined;
      this.failedChecks = [];
      this.changed();
      try {
        // UAC and app-managed preparation retain their audit even when the panel is closed.
        const signal = this.signal(15 * 60_000);
        if (params.action === "enable") await this.runtime.enableFeature(params.confirm, signal);
        else if (params.action === "disable") {
          await this.runtime.selectForCommands(undefined, params.confirm, signal);
          this.verified.clear();
        } else if (params.action === "dismiss") {
          await this.runtime.dismissSetup(signal);
        } else {
          const detected = await this.runtime.detect(signal);
          if (!detected.available) throw new WslError("wsl_unavailable");
          if ((await this.runtime.setupState(signal)).reboot)
            throw new WslError("wsl_restart_required");
          const { choice } = params;
          if (choice.kind === "managed") await this.runtime.prepareManaged(params.confirm, signal);
          else await this.runtime.prepareExisting(choice.name, params.confirm, signal);
          const test = await this.setupTest(choice, signal, true);
          if (test.passed) await this.runtime.selectForCommands(choice, params.confirm, signal);
          else {
            this.failedChecks = test.failedChecks;
            this.problem = "wsl_checks_failed";
          }
        }
        if (!this.problem) {
          this.offerWaiter?.finish();
          this.offerWaiter = undefined;
          this.offered = false;
          if (params.action !== "enable") this.offerHandled = true;
        }
      } catch (error) {
        if (!(error instanceof WslError)) throw error;
        this.problem = error.reason;
      } finally {
        this.busy = false;
        this.changed();
      }
      return this.status(this.signal(120_000));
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
