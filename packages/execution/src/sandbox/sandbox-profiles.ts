import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Writable } from "node:stream";
import { commandFailure } from "../command/command-diagnostics.ts";
import { commandEnvironment } from "../command/environment.ts";
import { executeHostedCommand } from "../command/foreground-host.ts";
import { withDeadline } from "../core/deadline.ts";
import {
  ExecError,
  type ExecOptions,
  type IsolationStatus,
  type NetworkSettings,
} from "../core/types.ts";
import { type GitHookSnapshot, gitHookSnapshotDirectory } from "../git/git-hook-snapshot.ts";
import { type IsolationProbeStage, isolationProbeStderr } from "./isolation-probe.ts";
import { linuxIsolationFailure } from "./linux-isolation.ts";
import { cleanupSandboxPlaceholders, recordSandboxPlaceholders } from "./placeholder-ledger.ts";
import { createSandboxConfig } from "./sandbox-config.ts";
import type { BotReadContext } from "./sensitive-paths.ts";
import { allowedSandboxSystemService } from "./system-services.ts";

/** Builds profiles without touching the parent process's SRT singleton, including status probes. */
export function createSandboxProfiles(
  options: ExecOptions,
  onProbeDrainFailure: (error: ExecError) => void,
) {
  const builder = createSandboxConfig(options);
  const lifetime = new AbortController();
  let pending: Promise<IsolationStatus> | undefined;
  let retryAt: number | undefined;
  let proxy: string | undefined;
  let failedProbe:
    | { error: ExecError; runId: string; cleanup: (() => Promise<void>)[] }
    | undefined;
  const active = new Set<Promise<unknown>>();
  // Leftovers of a killed earlier sandbox go before this process starts its first one: deleting
  // a mount point under a running bwrap would detach that sandbox's deny rule.
  const ledger = options.platform === "linux" ? options.placeholderLedger : undefined;
  const leftovers = ledger ? cleanupSandboxPlaceholders(ledger).catch(() => 0) : Promise.resolve(0);
  const recorded = new Set<string>();
  async function probe(): Promise<IsolationStatus> {
    const isWin32 = options.platform === "win32";
    if (isWin32) {
      const enabled = options.winNative
        ? await options.winNative.isEnabledForProbe(lifetime.signal).catch(() => false)
        : false;
      if (!enabled) return { available: false, reason: "windows_unisolated" };
    } else if (options.platform !== "darwin" && options.platform !== "linux") {
      return { available: false, reason: "platform_unsupported" };
    }
    const signal = AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(isWin32 ? 45_000 : 20_000),
    ]);
    let dir: string | undefined;
    let hostCleanup: (() => Promise<void>) | undefined;
    let drained = true;
    let output = "";
    let stage: IsolationProbeStage = "dependencies";
    const probeId = randomUUID();
    try {
      await builder.dependencies();
      stage = "prepare_profile";
      dir = await mkdtemp(join(await realpath(options.tempDir), "sandbox-status-"));
      const config = await builder.config(
        [],
        { allowAll: false, domains: [] },
        signal,
        undefined,
        [],
        false,
        false,
        undefined,
        false,
        dir,
      );
      // A probe has no user-visible command log. Only the bounded stderr summary survives it.
      const log = new Writable({ write: (_chunk, _encoding, done) => done() });
      try {
        stage = "start_host";
        const result = await executeHostedCommand({
          options,
          config,
          allowAll: false,
          command: isWin32 ? "Write-Output OK" : "true",
          commandId: probeId,
          onStderr: (text) => {
            output = (output + text).slice(-8192);
          },
          onProbeStage: (current) => {
            stage = current;
          },
          onCleanupUnconfirmed: (cleanup) => {
            hostCleanup = cleanup;
          },
          cwd: dir,
          env: {
            ...commandEnvironment(options.platform, options.env, options.systemHome, dir),
            // Fixed probe diagnostics must not depend on the user's locale.
            ...(isWin32 ? {} : { LC_ALL: "C" }),
          },
          signal,
          log,
          prepared: async () => signal.throwIfAborted(),
        });
        if (result.exitCode !== 0) throw new ExecError("isolation_unavailable");
        return isWin32 ? { available: true, reason: "srt_win" } : { available: true };
      } finally {
        log.destroy();
      }
    } catch (error) {
      if (error instanceof ExecError && error.reason === "cleanup_failed") {
        drained = false;
        const folder = dir;
        failedProbe = {
          error,
          runId: probeId,
          cleanup: [
            ...(hostCleanup ? [hostCleanup] : []),
            ...(folder ? [() => rm(folder, { recursive: true, force: true })] : []),
          ],
        };
        onProbeDrainFailure(error);
        throw error;
      }
      if (lifetime.signal.aborted) return { available: false, reason: "exec_closed" };
      const stderr =
        error instanceof ExecError && error.reason === "seccomp_helper_unavailable"
          ? "apply-seccomp: unavailable (not found or not executable)"
          : error instanceof ExecError && error.reason === "ripgrep_unavailable"
            ? "ripgrep: not found"
            : isolationProbeStderr(output);
      const probe = { stage, ...(stderr ? { stderr } : {}) };
      const reason =
        options.platform === "linux"
          ? await linuxIsolationFailure(probe)
          : isWin32
            ? "windows_unisolated"
            : "sandbox_dependencies_or_runtime_unavailable";
      if (lifetime.signal.aborted) return { available: false, reason: "exec_closed" };
      options.onDiagnostic?.({
        runId: probeId,
        stage: "isolation",
        code: reason,
        readonlyRoots: 0,
        probeStage: stage,
        ...(stderr ? { diagnostic: stderr } : {}),
      });
      return { available: false, reason, probe };
    } finally {
      if (dir && drained) await rm(dir, { recursive: true, force: true });
    }
  }
  const isolationStatus = (signal?: AbortSignal): Promise<IsolationStatus> => {
    if (lifetime.signal.aborted)
      return Promise.resolve({ available: false, reason: "exec_closed" });
    if (failedProbe) return Promise.reject(failedProbe.error);
    const proxyUrl = options.proxy?.()?.url;
    if (pending && active.has(pending) && proxy !== proxyUrl) {
      // Wait for this process tree before running a new probe with the changed proxy.
      const next = pending.then(() => isolationStatus(signal));
      return signal
        ? withDeadline(next, 25_000, new ExecError("isolation_unavailable"), signal)
        : next;
    }
    if (!pending || proxy !== proxyUrl || (retryAt !== undefined && performance.now() >= retryAt)) {
      proxy = proxyUrl;
      retryAt = undefined;
      const work = probe();
      pending = work;
      // A failed but fully drained probe is recoverable; cleanup failures remain rejected and
      // must never authorize a retry while the previous host's lifetime is uncertain.
      void work.then(
        (value) => {
          if (pending === work && !value.available) retryAt = performance.now() + 5_000;
        },
        () => {
          // Preserve the rejection for callers and the existing failed-drain contract.
        },
      );
      active.add(work);
      void work
        .finally(() => active.delete(work))
        .catch(() => {
          /* The status caller receives the probe failure. */
        });
    }
    return signal
      ? withDeadline(
          pending,
          options.platform === "win32" ? 45_000 : 25_000,
          new ExecError("isolation_unavailable"),
          signal,
        )
      : pending;
  };
  return {
    isolationStatus,
    /** Forces the next isolationStatus() call to run a fresh probe (e.g. after Windows sandbox install/uninstall). */
    invalidateIsolationStatus() {
      pending = undefined;
      retryAt = undefined;
    },
    confirmProbeCleanup() {
      if (!failedProbe) return;
      const { runId, cleanup } = failedProbe;
      failedProbe = undefined;
      // Recheck the capabilities with a fresh probe, once the old process tree is proven gone.
      pending = undefined;
      retryAt = undefined;
      const work = Promise.all(
        cleanup.map(async (clean) => {
          try {
            await clean();
          } catch (error) {
            commandFailure(options, { runId, stage: "isolation", readonlyRoots: 0 }, error);
          }
        }),
      );
      active.add(work);
      void work.then(() => active.delete(work));
    },
    async config(
      roots: string[],
      network: NetworkSettings,
      signal: AbortSignal,
      bot: BotReadContext,
      settings: {
        tempDir: string;
        git?: { phase: "directories" | "initialize"; gitDirectory: string };
        localBinding?: boolean;
        dockerSocket?: string;
        systemServices?: string[];
        localServices?: { ports: number[]; sockets: string[] };
        denyWriteRoots?: string[];
        readonlyReferences?: boolean;
        readRoots?: string[];
        /** Present for agent commands: hide personal folders except what this call was given. */
        personal?: { grants?: readonly string[]; pathEntries?: readonly string[] };
        hookSnapshot?: GitHookSnapshot;
      },
    ) {
      if (!(await isolationStatus(signal)).available) throw new ExecError("isolation_unavailable");
      if (ledger) {
        await leftovers;
        // Best effort: a failed record only means a killed sandbox's placeholders stay.
        await recordSandboxPlaceholders(ledger, roots, recorded).catch(() => undefined);
      }
      // Linux's command admission has already verified the nested workspace boundary.
      // Its profile builder performs literal read-only binds and scans writable aliases.
      if (
        settings.denyWriteRoots?.length &&
        options.platform !== "darwin" &&
        !(
          (options.platform === "linux" || options.platform === "win32") &&
          settings.readonlyReferences
        )
      )
        throw new ExecError("isolation_unavailable");
      let snapshot: string | undefined;
      if (settings.hookSnapshot) {
        if (
          options.platform !== "linux" ||
          process.platform !== "linux" ||
          settings.git ||
          settings.dockerSocket ||
          settings.readonlyReferences
        )
          throw new ExecError("isolation_unavailable");
        snapshot = await gitHookSnapshotDirectory(settings.hookSnapshot, settings.tempDir);
      }
      const value = await builder.config(
        roots,
        network,
        signal,
        bot,
        [...(settings.denyWriteRoots ?? []), ...(snapshot ? [snapshot] : [])],
        settings.git?.phase === "initialize",
        settings.git?.phase === "directories",
        settings.git?.gitDirectory,
        settings.localBinding === true,
        settings.tempDir,
        settings.readonlyReferences === true,
        settings.readRoots,
        settings.personal,
      );
      if (settings.dockerSocket) {
        if (
          options.platform !== "darwin" ||
          settings.git ||
          /[\p{Cc}\p{Cf}]/u.test(settings.dockerSocket)
        )
          throw new ExecError("invalid_input");
        value.network.allowUnixSockets = [settings.dockerSocket];
      }
      if (settings.systemServices?.length) {
        if (
          options.platform !== "darwin" ||
          settings.git ||
          !settings.systemServices.every(allowedSandboxSystemService)
        )
          throw new ExecError("invalid_input");
        value.network.allowMachLookup = [
          ...new Set([...(value.network.allowMachLookup ?? []), ...settings.systemServices]),
        ];
      }
      if (settings.localServices) {
        // Only macOS Seatbelt can admit one loopback port or socket path; Linux puts the
        // command in its own network namespace, so policy offers a run outside the sandbox there.
        const { ports, sockets } = settings.localServices;
        if (
          options.platform !== "darwin" ||
          settings.git ||
          ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535) ||
          sockets.some((path) => !isAbsolute(path) || /[\p{Cc}\p{Cf}]/u.test(path))
        )
          throw new ExecError("invalid_input");
        if (ports.length) value.network.allowLoopbackPorts = [...new Set(ports)];
        if (sockets.length)
          value.network.allowUnixSockets = [
            ...new Set([...(value.network.allowUnixSockets ?? []), ...sockets]),
          ];
      }
      return value;
    },
    async dispose() {
      lifetime.abort();
      await Promise.allSettled([...active]);
    },
  };
}
