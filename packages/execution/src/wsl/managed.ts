import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { win32 } from "node:path";
import { z } from "zod";
import type { NetworkProxy } from "../web/network-proxy.ts";
import {
  configureManaged,
  downloadRootfs,
  managedConfigured,
  type WslDownloadProgress,
  wslAlpineRelease,
} from "./alpine.ts";
import { auditWslAction, type WslAudit } from "./audit.ts";
import {
  findRegistration,
  MANAGED_WSL_DISTRIBUTION,
  WslError,
  type WslHost,
  type WslRegistration,
  wslNativeArchitecture,
} from "./host.ts";
import { wslPath } from "./paths.ts";
import { invalidateSelfTest } from "./self-test.ts";
import { pathInfo, privateDirectory, readWslState, saveWslState, type WslPaths } from "./state.ts";

const Owner = z.object({
  id: z.string().max(38).optional(),
  rootfs: z.string().max(32),
  ready: z.boolean(),
});
type Owner = z.infer<typeof Owner>;

export type WslSetupProgress = WslDownloadProgress | { phase: "importing" | "configuring" };

export interface ManagedWslContext {
  host: WslHost;
  paths: WslPaths;
  audit: WslAudit;
  proxy?: () => NetworkProxy | undefined;
}

function ownerPath(paths: WslPaths) {
  return win32.join(paths.state, "managed.json");
}

export async function managedRegistration(
  host: WslHost,
  paths: WslPaths,
  signal: AbortSignal,
): Promise<{ owner?: Owner; registration?: WslRegistration }> {
  const owner = await readWslState(ownerPath(paths), Owner);
  const registration = await findRegistration(host, { kind: "managed" }, signal);
  if (registration) {
    // WSL can store a Win32 extended prefix for a local BasePath. Accept only this exact
    // app-owned path and, once recorded, the same registration ID.
    const basePath = registration.basePath.replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
    if (
      !owner ||
      (owner.id && owner.id.toLowerCase() !== registration.id.toLowerCase()) ||
      registration.version !== 2 ||
      canonicalPath(basePath) !== canonicalPath(paths.install)
    )
      throw new WslError("wsl_distribution_conflict");
  }
  const install = await pathInfo(paths.install);
  if (
    install &&
    (!install.isDirectory() ||
      canonicalPath(await realpath(paths.install)) !== canonicalPath(paths.install))
  )
    throw new WslError("wsl_distribution_conflict");
  return { owner, registration };
}

function canonicalPath(path: string) {
  return wslPath(path.replaceAll("/", "\\")).toLowerCase();
}

export async function unregisterManaged(context: ManagedWslContext, signal: AbortSignal) {
  const { host, paths, audit } = context;
  const { owner, registration } = await managedRegistration(host, paths, signal);
  if (!owner) return false;
  return auditWslAction(audit, "unregister", "managed", signal, async () => {
    if (registration) {
      const current = (await managedRegistration(host, paths, signal)).registration;
      if (current && current.id.toLowerCase() !== registration.id.toLowerCase())
        throw new WslError("wsl_distribution_conflict");
      if (current) {
        await host.run(host.program, ["--unregister", current.name], signal, 120_000);
        if ((await managedRegistration(host, paths, signal)).registration)
          throw new WslError("wsl_unregister_failed");
      }
      await invalidateSelfTest(paths, registration);
    }
    signal.throwIfAborted();
    // The ownership intent is written before import, so it also covers files from a failed import.
    await rm(paths.install, { recursive: true, force: true });
    await rm(ownerPath(paths), { force: true });
    return true;
  });
}

async function importManaged(
  context: ManagedWslContext,
  signal: AbortSignal,
  rebuild: boolean,
  onProgress?: (progress: WslSetupProgress) => void,
) {
  const { paths, host, audit, proxy } = context;
  const arch = await wslNativeArchitecture(host, signal);
  const release = wslAlpineRelease(arch);
  if (!release) throw new WslError("wsl_arch_unsupported");
  const stage = await mkdtemp(win32.join(paths.state, "rootfs-"));
  const archive = win32.join(stage, "alpine.tar.gz");
  try {
    const mirror = await auditWslAction(audit, "download", "managed", signal, () =>
      downloadRootfs(arch, archive, signal, { proxy, onProgress }),
    );
    if (rebuild) await unregisterManaged(context, signal);

    onProgress?.({ phase: "importing" });
    return await auditWslAction(audit, "import", "managed", signal, async () => {
      const present = await managedRegistration(host, paths, signal);
      if (present.registration)
        return {
          registration: present.registration,
          owner: present.owner,
          mirrorOrigin: mirror.origin,
        };
      await privateDirectory(paths.install);
      if ((await readdir(paths.install)).length !== 0) {
        if (!present.owner || present.owner.id) throw new WslError("wsl_distribution_conflict");
        // A failed, unregistered import may leave a partial VHD in our reserved directory.
        await rm(paths.install, { recursive: true, force: true });
        await privateDirectory(paths.install);
      }
      const owner = { rootfs: release.version, ready: false };
      await saveWslState(ownerPath(paths), owner);
      const imported = await host.run(
        host.program,
        ["--import", MANAGED_WSL_DISTRIBUTION, paths.install, archive, "--version", "2"],
        signal,
        120_000,
      );
      const { registration } = await managedRegistration(host, paths, signal);
      if (imported.code !== 0 || !registration) throw new WslError("wsl_import_failed");
      const identified = { ...owner, id: registration.id };
      await saveWslState(ownerPath(paths), identified);
      return { registration, owner: identified, mirrorOrigin: mirror.origin };
    });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** All destructive recovery is explicit. A normal retry leaves a registered installation in place. */
export async function prepareManaged(
  context: ManagedWslContext,
  signal: AbortSignal,
  rebuild: boolean,
  onProgress?: (progress: WslSetupProgress) => void,
) {
  const { host, paths, audit } = context;
  const present = await managedRegistration(host, paths, signal);
  const imported =
    rebuild || !present.registration
      ? await importManaged(context, signal, rebuild, onProgress)
      : { ...present, mirrorOrigin: undefined };
  const { owner, registration, mirrorOrigin } = imported;
  if (!registration || !owner) throw new WslError("wsl_import_failed");
  if (owner.ready && (await managedConfigured(host, registration, signal))) return registration;
  onProgress?.({ phase: "configuring" });
  return auditWslAction(audit, "initialize", "managed", signal, async () => {
    await invalidateSelfTest(paths, registration);
    const initializing = { ...owner, id: registration.id, ready: false };
    await saveWslState(ownerPath(paths), initializing);
    await configureManaged(host, registration, signal, mirrorOrigin);
    await saveWslState(ownerPath(paths), { ...initializing, ready: true });
    return registration;
  });
}
