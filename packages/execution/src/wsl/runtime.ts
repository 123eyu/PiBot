import { rm } from "node:fs/promises";
import { win32 } from "node:path";
import { auditWslAction, type WslAudit } from "./audit.ts";
import { WslChoiceSchema, wslSelectionName } from "./command-route.ts";
import { createWslDetector } from "./detect.ts";
import { hasBubblewrap, installBubblewrap } from "./existing.ts";
import {
  findRegistration,
  requireLocalDrive,
  requireWsl2,
  type WslDistributionChoice,
  WslError,
  wslHost,
} from "./host.ts";
import { managedRegistration, prepareManaged, unregisterManaged } from "./managed.ts";
import { runWslProcess, type WslHostOptions, type WslProcess, wslSystemRoot } from "./process.ts";
import {
  cachedSelfTest,
  invalidateSelfTest,
  runSelfTest,
  validateProbeWorkspace,
} from "./self-test.ts";
import { saveWslState, withWslLock, wslPaths } from "./state.ts";

export interface WslRuntimeOptions extends WslHostOptions {
  dataDir: string;
  appVersion: string;
  audit: WslAudit;
  run?: WslProcess;
}

/** A host-only preparation service. Callers own consent, the audit sink, settings, and policy. */
export function createWslRuntime(options: WslRuntimeOptions) {
  const { appVersion, audit, dataDir, run = runWslProcess } = options;
  const detect = createWslDetector(options);

  function context() {
    if (options.platform !== "win32") throw new WslError("wsl_platform_unsupported");
    const systemRoot = wslSystemRoot(options);
    if (!systemRoot) throw new WslError("wsl_unavailable");
    return { host: wslHost(systemRoot, run), paths: wslPaths(dataDir), audit };
  }

  async function locked<T>(
    ctx: ReturnType<typeof context>,
    signal: AbortSignal,
    use: () => Promise<T>,
  ) {
    await requireLocalDrive(ctx.host, ctx.paths.runtimes.charAt(0), signal);
    return withWslLock(ctx.paths, signal, use);
  }

  function managed(confirmed: true, signal: AbortSignal, rebuild: boolean) {
    if (confirmed !== true) throw new WslError("wsl_confirmation_required");
    const ctx = context();
    return locked(ctx, signal, () => prepareManaged(ctx, signal, rebuild));
  }

  return {
    detect,
    async selectForCommands(
      choice: WslDistributionChoice | undefined,
      confirmed: true,
      signal: AbortSignal,
    ) {
      if (confirmed !== true) throw new WslError("wsl_confirmation_required");
      const ctx = context();
      return locked(ctx, signal, async () => {
        const path = win32.join(ctx.paths.state, wslSelectionName);
        await auditWslAction(
          audit,
          choice ? "select_commands" : "clear_commands",
          choice?.kind ?? "managed",
          signal,
          () =>
            choice ? saveWslState(path, WslChoiceSchema.parse(choice)) : rm(path, { force: true }),
        );
      });
    },
    prepareManaged: (confirmed: true, signal: AbortSignal) => managed(confirmed, signal, false),
    rebuildManaged: (confirmed: true, signal: AbortSignal) => managed(confirmed, signal, true),
    unregisterManaged(signal: AbortSignal) {
      const ctx = context();
      return locked(ctx, signal, () => unregisterManaged(ctx, signal));
    },
    prepareExisting(name: string, confirmed: true, signal: AbortSignal) {
      if (confirmed !== true) throw new WslError("wsl_confirmation_required");
      const ctx = context();
      const { host, paths } = ctx;
      return locked(ctx, signal, async () => {
        const registration = requireWsl2(
          await findRegistration(host, { kind: "existing", name }, signal),
        );
        if (!(await hasBubblewrap(host, registration, signal))) {
          await auditWslAction(audit, "initialize", "existing", signal, async () => {
            await invalidateSelfTest(paths, registration);
            await installBubblewrap(host, registration, signal);
          });
        }
        return registration;
      });
    },
    verify(
      choice: WslDistributionChoice,
      workspace: string,
      signal: AbortSignal,
      options?: { refresh?: true },
    ) {
      if (!appVersion || appVersion.length > 128) throw new WslError("wsl_state_invalid");
      const ctx = context();
      const { host, paths } = ctx;
      return locked(ctx, signal, async () => {
        const ready =
          choice.kind === "managed" ? await managedRegistration(host, paths, signal) : undefined;
        const registration = requireWsl2(
          ready ? ready.registration : await findRegistration(host, choice, signal),
        );
        if (ready && !ready.owner?.ready) throw new WslError("wsl_distribution_not_initialized");
        if (!(await hasBubblewrap(host, registration, signal)))
          throw new WslError("wsl_distribution_not_initialized");
        const mappedWorkspace = await validateProbeWorkspace(host, workspace, signal);
        if (!options?.refresh) {
          const cached = await cachedSelfTest(paths, registration, appVersion, mappedWorkspace);
          if (cached) return cached;
        }
        return auditWslAction(
          audit,
          "self_test",
          choice.kind,
          signal,
          async () => {
            await invalidateSelfTest(paths, registration);
            return runSelfTest(host, paths, registration, appVersion, mappedWorkspace, signal);
          },
          (result) => result.failedChecks,
        );
      });
    },
  };
}
