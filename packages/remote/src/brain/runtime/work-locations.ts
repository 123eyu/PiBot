import { createHash, randomUUID } from "node:crypto";
import { posix } from "node:path";
import {
  connectLocation,
  discoverSshLocations,
  discoverWslLocations,
  ensureLocationInstalled,
  type LocationEndpoint,
  type LocationHost,
  LocationProcessError,
  probeLocation,
  removeLocationInstall,
  trustLocationHost,
  WorkLocationAssets,
  workLocationWslPath,
  workLocationWslProtection,
} from "@pibot/execution/work-locations";
import { runnerRetryDelay, waitRunnerRetry } from "@pibot/link";
import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import type {
  DeviceView,
  WorkLocationStageSchema,
  WorkLocationViewSchema,
} from "@pibot/remote-contract";
import { createRemoteExecutionTarget } from "@pibot/runner/remote-target";
import { createRunnerStdioPort } from "@pibot/runner/stdio";
import { z } from "zod";
import type { RemoteResources } from "./context.ts";

const records = z
  .array(
    z.strictObject({
      id: z.uuid(),
      kind: z.enum(["ssh", "wsl"]),
      address: z.string().min(1).max(320),
      platform: z.enum(["linux", "darwin"]),
      enabled: z.boolean(),
      createdAt: z.iso.datetime(),
      lastSeenAt: z.iso.datetime(),
    }),
  )
  .max(16);
type Record = z.infer<typeof records>[number];
type Stage = z.infer<typeof WorkLocationStageSchema>;
type View = z.infer<typeof WorkLocationViewSchema>;
type ManagedDeviceView = Omit<DeviceView, "runnerConnection" | "workLocation"> & {
  runnerConnection?: never;
  workLocation: View;
};
type Entry = {
  abort: AbortController;
  task: Promise<void>;
  status: Pick<View, "state" | "failure">;
  isolation?: DeviceView["isolation"];
};
const key = "remote.workLocations";
const ok = { ok: true } as const;
const fail = (reason: NonNullable<View["failure"]>, fingerprint?: string) =>
  ({ ok: false, reason, ...(fingerprint ? { fingerprint } : {}) }) as const;
const expectedFailure = (error: unknown) =>
  error instanceof LocationProcessError ? fail(error.reason, error.fingerprint) : fail("offline");
const targetId = (id: string) => `runner:${createHash("sha256").update(id).digest("hex")}` as const;
const sameEndpoint = (a: LocationEndpoint, b: LocationEndpoint) =>
  a.kind === b.kind &&
  (a.kind === "wsl"
    ? a.address.toLowerCase() === b.address.toLowerCase()
    : a.address === b.address);

export class WorkLocations {
  private readonly saved = new Map<string, Record>();
  private readonly entries = new Map<string, Entry>();
  private readonly mutations = new Set<string>();
  private readonly lifetime = new AbortController();
  private readonly assets: WorkLocationAssets;
  constructor(private readonly r: RemoteResources) {
    const { dataDir, resourcesDir, appVersion, proxy } = r.ctx.local.deps;
    this.assets = new WorkLocationAssets(dataDir, resourcesDir, appVersion ?? "0.0.0", proxy);
    if (r.hostKind !== "desktop") return;
    const row = r.ctx.db.prepare("SELECT value FROM settings WHERE key=?").get(key);
    if (!row) return;
    try {
      for (const record of records.parse(JSON.parse(String(row.value))))
        this.saved.set(record.id, record);
    } catch {
      r.ctx.logger.warn("work_locations_storage_invalid");
    }
  }

  private host(id?: string, actor: "user" | "automatic" = "user"): LocationHost {
    const { platform, env, userHome, tempDir } = this.r.ctx.local.deps;
    return {
      platform,
      env,
      userHome,
      tempDir,
      audit: ({ kind, operation, outcome }) =>
        this.r.audit(id, `work-location.${kind}.${operation}`, outcome, actor),
    };
  }
  private write() {
    this.r.ctx.db
      .prepare(
        "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, JSON.stringify([...this.saved.values()]));
  }

  views(): ManagedDeviceView[] {
    return [...this.saved.values()].map((record) => {
      const entry = this.entries.get(record.id);
      const status = entry?.status ?? { state: "offline" };
      return {
        id: record.id,
        name: record.address.slice(0, 80),
        kind: "runner",
        target: targetId(record.id),
        createdAt: record.createdAt,
        lastSeenAt: record.lastSeenAt,
        revokedAt: null,
        online: status.state === "online",
        path: "direct",
        isolation: entry?.isolation,
        workLocation: {
          kind: record.kind,
          enabled: record.enabled,
          platform: record.platform,
          ...status,
        },
      };
    });
  }

  async discover(request: AbortSignal) {
    const host = this.host();
    const signal = AbortSignal.any([this.lifetime.signal, request, AbortSignal.timeout(12_000)]);
    const [ssh, wsl] = await Promise.all([
      discoverSshLocations(host),
      discoverWslLocations(host, signal),
    ]);
    return { ssh, wsl };
  }

  async trust(address: string, fingerprint: string, request: AbortSignal) {
    try {
      const signal = AbortSignal.any([this.lifetime.signal, request, AbortSignal.timeout(22_000)]);
      await trustLocationHost(this.host(), address, fingerprint, signal);
      this.r.audit(undefined, "work-location.ssh.trust", "host_key_saved", "user");
      return ok;
    } catch (error) {
      return expectedFailure(error);
    }
  }

  async add(endpoint: LocationEndpoint, request: AbortSignal, progress: (stage: Stage) => void) {
    const existing = [...this.saved.values()].find((record) => sameEndpoint(record, endpoint));
    if (existing) return this.act(existing.id, "connect", false, request);
    if (this.saved.size + this.mutations.size >= 16) return fail("capacity");
    const mutation = `${endpoint.kind}:${endpoint.address.toLowerCase()}`;
    if (this.mutations.has(mutation)) return fail("busy");
    this.mutations.add(mutation);
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const record: Record = {
      ...endpoint,
      id,
      enabled: true,
      platform: "linux",
      createdAt,
      lastSeenAt: createdAt,
    };
    try {
      return await this.start(record, { request, progress });
    } finally {
      this.mutations.delete(mutation);
    }
  }

  resume() {
    for (const record of this.saved.values()) if (record.enabled) this.start(record);
  }

  async stop() {
    this.lifetime.abort();
    await Promise.all([...this.entries.values()].map((entry) => entry.task));
  }

  async act(
    id: string,
    action: "connect" | "disconnect" | "remove",
    removeFiles: boolean,
    request: AbortSignal,
  ) {
    const record = this.saved.get(id);
    if (!record) return fail("invalid_address");
    if (this.mutations.has(id)) return fail("busy");
    if (action === "connect" && this.entries.get(id)?.status.state === "online") return ok;
    this.mutations.add(id);
    try {
      const entry = this.entries.get(id);
      entry?.abort.abort();
      await entry?.task;
      this.entries.delete(id);
      request.throwIfAborted();
      record.enabled = action === "connect";
      this.write();
      this.r.changed();
      if (action === "connect") return await this.start(record, { request, progress: () => {} });
      this.r.audit(id, `work-location.${record.kind}.${action}`, "confirmed", "user");
      if (action === "remove") {
        if (removeFiles)
          await removeLocationInstall(
            this.host(id),
            record,
            id,
            AbortSignal.any([request, this.lifetime.signal]),
          );
        this.saved.delete(id);
        this.write();
        this.r.changed();
      }
      return ok;
    } catch (error) {
      return expectedFailure(error);
    } finally {
      this.mutations.delete(id);
    }
  }

  private start(
    record: Record,
    interactive?: { request: AbortSignal; progress: (stage: Stage) => void },
  ) {
    const entry: Entry = {
      abort: new AbortController(),
      task: Promise.resolve(),
      status: { state: "connecting" },
    };
    const signal = AbortSignal.any([this.lifetime.signal, entry.abort.signal]);
    type Result = ReturnType<typeof expectedFailure> | typeof ok;
    let settle: (result: Result) => void = () => {};
    const first = new Promise<Result>((resolve) => {
      settle = resolve;
    });
    const cancel = () => entry.abort.abort();
    interactive?.request.addEventListener("abort", cancel, { once: true });
    if (interactive?.request.aborted) cancel();
    this.entries.set(record.id, entry);
    const ready = (result: Result) => {
      interactive?.request.removeEventListener("abort", cancel);
      settle(result);
    };
    entry.task = (async () => {
      let initial = true;
      let attempt = 0;
      while (!signal.aborted) {
        const host = this.host(record.id, initial && interactive ? "user" : "automatic");
        const progress = initial ? interactive?.progress : undefined;
        entry.status = { state: "connecting" };
        this.r.changed();
        try {
          await this.session(record, entry, host, signal, progress, () => {
            initial = false;
            attempt = 0;
            ready(ok);
          });
          signal.throwIfAborted();
          throw new LocationProcessError("offline");
        } catch (error) {
          if (signal.aborted) break;
          const failure = expectedFailure(error);
          entry.status = { state: "offline", failure: failure.reason };
          this.r.audit(record.id, `work-location.${record.kind}.link`, failure.reason, "automatic");
          this.r.changed();
          if (initial) ready(failure);
          if (
            !this.saved.has(record.id) ||
            !["offline", "install_failed", "asset_unavailable"].includes(failure.reason)
          )
            return;
          initial = false;
          await waitRunnerRetry(runnerRetryDelay(attempt++), signal);
        }
      }
    })()
      .catch(() => {
        // All ordinary errors are mapped above; an interrupted delay is part of shutdown.
        if (!signal.aborted) this.r.ctx.logger.warn("work_location_link_failed");
      })
      .finally(() => {
        ready(fail("offline"));
        if (signal.aborted || !this.saved.has(record.id)) {
          if (this.entries.get(record.id) === entry) this.entries.delete(record.id);
          this.r.changed();
        }
      });
    return first;
  }

  private async session(
    record: Record,
    entry: Entry,
    host: LocationHost,
    signal: AbortSignal,
    progress: ((stage: Stage) => void) | undefined,
    online: () => void,
  ) {
    progress?.("checking");
    const machine = await probeLocation(host, record, signal);
    const asset = await this.assets.pinned(machine);
    progress?.("installing");
    await ensureLocationInstalled(host, record, record.id, asset, this.assets, signal);
    progress?.("connecting");
    const protectedRoots =
      record.kind === "wsl"
        ? await workLocationWslProtection(host, this.r.ctx.local.deps.dataDir, signal)
        : [];
    const transport = await connectLocation(host, record, record.id, asset, signal, protectedRoots);
    const port = createRunnerStdioPort(transport.stdout, transport.stdin);
    let offClose: (() => void) | undefined;
    const closed = new Promise<void>((resolve) => {
      offClose = port.onClose?.(resolve);
    });
    const drop = new AbortController();
    const exited = transport.done.then((exit) => {
      drop.abort();
      return exit;
    });
    let target: Awaited<ReturnType<typeof createRemoteExecutionTarget>> | undefined;
    let unregister: undefined | (() => void);
    try {
      const platform = machine.startsWith("darwin-") ? "darwin" : "linux";
      target = await createRemoteExecutionTarget(port, undefined, {
        signal: AbortSignal.any([signal, drop.signal]),
        timeoutMs: 135_000,
      });
      signal.throwIfAborted();
      if (target.targetId !== targetId(record.id) || target.platform !== platform)
        throw new LocationProcessError("unsupported");
      const id = targetId(record.id);
      unregister = this.r.ctx.local.executionTargets.register(id, {
        target,
        platform,
        name: record.address.slice(0, 80),
        pairedDeviceId: record.id,
        ...(record.kind === "wsl"
          ? {
              mapPath: async (path: string, pathSignal: AbortSignal) => {
                const guest =
                  path.startsWith("/") && !path.startsWith("//")
                    ? posix.normalize(path)
                    : undefined;
                if (guest && !/^\/mnt\/[a-z](?:\/|$)/i.test(guest)) return guest;
                try {
                  return (await workLocationWslPath(host, guest ?? path, pathSignal)).guest;
                } catch {
                  pathSignal.throwIfAborted();
                  throw new RpcError(RpcErrorCodes.invalidParams, "runner_folder_invalid");
                }
              },
            }
          : {}),
      });
      record.platform = platform;
      record.lastSeenAt = new Date().toISOString();
      this.saved.set(record.id, record);
      this.write();
      entry.isolation = await target.isolationStatus();
      entry.status = { state: "online" };
      this.r.audit(record.id, `work-location.${record.kind}.link`, "connected", "automatic");
      this.r.changed();
      online();
      await Promise.race([exited, closed]);
    } finally {
      unregister?.();
      offClose?.();
      transport.close();
      await target?.dispose();
      port.dispose?.();
      await exited;
    }
  }
}
