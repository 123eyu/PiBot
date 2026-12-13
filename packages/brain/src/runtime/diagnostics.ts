import {
  DiagnosticsSnapshotSchema,
  REMOTE_DIAGNOSTICS_PORT,
  type RemoteDiagnosticsPort,
} from "@pibot/protocol-base";
import { DiagnosticsRepo } from "@pibot/storage";
import type { KernelRegisterRpc } from "../core/business-rpc.ts";
import type { CapabilityPorts } from "../core/capability.ts";
import type { LocalService } from "../local-service.ts";

export function registerDiagnosticsRpc(
  handle: KernelRegisterRpc,
  local: LocalService,
  getPorts?: () => CapabilityPorts | undefined,
) {
  handle("diagnostics.snapshot", async (_, { signal }) => {
    signal.throwIfAborted();
    const snapshot = new DiagnosticsRepo(local.deps.db).snapshot();
    // Read only Pi Bot's own permission view; do not enumerate apps, contacts or calendars.
    if (local.deps.host.computer) {
      try {
        const status = await local.deps.host.computer.call(
          "host.computer.status",
          {},
          AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        );
        for (const name of ["accessibility", "screenRecording"] as const) {
          const state = status.permissions[name];
          snapshot.permissions[name] = {
            state:
              state === "granted" || state === "denied" || state === "not_needed"
                ? state
                : "unknown",
            nativeStatus: null,
            observedAt: new Date().toISOString(),
          };
        }
      } catch {
        signal.throwIfAborted();
        // Export remains useful with an unavailable host; unknown is never a denial or grant.
      }
    }
    let remoteLinks: ReturnType<RemoteDiagnosticsPort["snapshot"]> | undefined;
    let remoteSummary: ReturnType<NonNullable<RemoteDiagnosticsPort["summary"]>> | undefined;
    try {
      const remote = getPorts?.()?.get<RemoteDiagnosticsPort>(REMOTE_DIAGNOSTICS_PORT);
      remoteLinks = remote?.snapshot();
      remoteSummary = remote?.summary?.();
    } catch {
      // Remote diagnostics are optional; never block log export.
    }
    return DiagnosticsSnapshotSchema.parse({
      ...snapshot,
      ...(remoteLinks?.length ? { remoteLinks } : {}),
      ...(remoteSummary ? { remoteSummary } : {}),
    });
  });
}

export function logRunFinished(local: LocalService, runId: string) {
  try {
    const result = new DiagnosticsRepo(local.deps.db).finishRun(runId);
    if (result)
      local.deps.logger.info(JSON.stringify({ module: "run", event: "finished", ...result }));
  } catch {
    local.deps.logger.warn(
      JSON.stringify({ module: "diagnostics", event: "run_metadata_failed", runId }),
    );
  }
}
