import { rm } from "node:fs/promises";
import { win32 } from "node:path";
import { z } from "zod";
import type { NetworkProxy } from "../web/network-proxy.ts";
import { auditWslAction, type WslAudit } from "./audit.ts";
import { WslChoiceSchema, wslSelectionName } from "./command-route.ts";
import { createWslDetector } from "./detect.ts";
import { enableWslFeature, wslBootSession } from "./enable.ts";
import { hasBubblewrap, installBubblewrap } from "./existing.ts";
import {
  findRegistration,
  requireLocalDrive,
  requireWsl2,
  type WslDistributionChoice,
  WslError,
  wslHost,
  wslNativeArchitecture,
} from "./host.ts";
import {
  managedRegistration,
  prepareManaged,
  unregisterManaged,
  type WslSetupProgress,
} from "./managed.ts";
import { runWslProcess, type WslHostOptions, type WslProcess, wslSystemRoot } from "./process.ts";
import {
  cachedSelfTest,
  invalidateSelfTest,
  runSelfTest,
  validateProbeWorkspace,
} from "./self-test.ts";
import { privateDirectory, readWslState, saveWslState, withWslLock, wslPaths } from "./state.ts";

const preferences = z.strictObject({
  dismissed: z.boolean().optional(),
  restartBoot: z.iso.datetime().optional(),
});
const preferencesFile = "setup-preferences.json";

export interface WslRuntimeOptions extends WslHostOptions {
  dataDir: string;
  appVersion: string;
  audit: WslAudit;
  proxy?: () => NetworkProxy | undefined;
  run?: WslProcess;
}

/** A host-only preparation service. Callers own consent, the audit sink, settings, and policy. */
export function createWslRuntime(options: WslRuntimeOptions) {
  const { appVersion, audit, dataDir, proxy, run = runWslProcess } = options;
  const detect = createWslDetector(options);

  function context() {
    if (options.platform !== "win32") throw new WslError("wsl_platform_unsupported");
    const systemRoot = wslSystemRoot(options);
    if (!systemRoot) throw new WslError("wsl_unavailable");
    return { host: wslHost(systemRoot, run), paths: wslPaths(dataDir), audit, proxy };
  }

  async function locked<T>(
    ctx: ReturnType<typeof context>,
    signal: AbortSignal,
    use: () => Promise<T>,
  ) {
    await requireLocalDrive(ctx.host, ctx.paths.runtimes.charAt(0), signal);
    return withWslLock(ctx.paths, signal, use);
  }

  function managed(
    confirmed: true,
    signal: AbortSignal,
    rebuild: boolean,
    onProgress?: (progress: WslSetupProgress) => void,
  ) {
    if (confirmed !== true) throw new WslError("wsl_confirmation_required");
    const ctx = context();
    return locked(ctx, signal, () => prepareManaged(ctx, signal, rebuild, onProgress));
  }

  return {
    detect,
    async setupState(signal: AbortSignal) {
      const { host, paths } = context();
      await requireLocalDrive(host, paths.state.charAt(0), signal);
      const [selection, saved] = await Promise.all([
        readWslState(win32.join(paths.state, wslSelectionName), WslChoiceSchema),
        readWslState(win32.join(paths.state, preferencesFile), preferences),
      ]);
      const boot = saved?.restartBoot ? await wslBootSession(host, signal) : undefined;
      return {
        selection,
        dismissed: saved?.dismissed === true,
        reboot: !!saved?.restartBoot && (!boot || saved.restartBoot === boot),
      };
    },
    async dismissSetup(signal: AbortSignal) {
      const ctx = context();
      return locked(ctx, signal, async () => {
        const path = win32.join(ctx.paths.state, preferencesFile);
        const saved = await readWslState(path, preferences);
        await auditWslAction(audit, "decline_setup", "managed", signal, () =>
          saveWslState(path, { ...saved, dismissed: true }),
        );
      });
    },
    async enableFeature(confirmed: true, signal: AbortSignal) {
      if (confirmed !== true) throw new WslError("wsl_confirmation_required");
      const ctx = context();
      await locked(ctx, signal, async () => {
        const status = await detect(signal, true);
        if (status.available) return;
        if (status.reason === "wsl_platform_unsupported")
          throw new WslError("wsl_platform_unsupported");
        if (status.reason === "wsl_virtualization_unavailable")
          throw new WslError("wsl_virtualization_unavailable");
        const path = win32.join(ctx.paths.state, preferencesFile);
        const saved = await readWslState(path, preferences);
        const boot = await wslBootSession(ctx.host, signal);
        if (!boot) throw new WslError("wsl_unavailable");
        if (saved?.restartBoot === boot) throw new WslError("wsl_restart_required");
        await auditWslAction(audit, "enable_feature", "managed", signal, async () => {
          await enableWslFeature(ctx.host, signal);
          await saveWslState(path, { ...saved, restartBoot: boot });
        });
      });
      return detect(signal, true);
    },
    architecture: (signal: AbortSignal) => wslNativeArchitecture(context().host, signal),
    async setupWorkspace(signal: AbortSignal) {
      const { host, paths } = context();
      const workspace = win32.join(paths.state, "setup-probe");
      await requireLocalDrive(host, workspace.charAt(0), signal);
      await privateDirectory(paths.runtimes);
      await privateDirectory(paths.state);
      await privateDirectory(workspace);
      return validateProbeWorkspace(host, workspace, signal);
    },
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
          async () => {
            if (choice) return saveWslState(path, WslChoiceSchema.parse(choice));
            const offerPath = win32.join(ctx.paths.state, preferencesFile);
            const saved = await readWslState(offerPath, preferences);
            await saveWslState(offerPath, { ...saved, dismissed: true });
            await rm(path, { force: true });
          },
        );
      });
    },
    prepareManaged: (
      confirmed: true,
      signal: AbortSignal,
      onProgress?: (progress: WslSetupProgress) => void,
    ) => managed(confirmed, signal, false, onProgress),
    rebuildManaged: (
      confirmed: true,
      signal: AbortSignal,
      onProgress?: (progress: WslSetupProgress) => void,
    ) => managed(confirmed, signal, true, onProgress),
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
            await invalidateSelfTest(paths, registration, mappedWorkspace);
            return runSelfTest(host, paths, registration, appVersion, mappedWorkspace, signal);
          },
          (result) => result.failedChecks,
        );
      });
    },
  };
}
