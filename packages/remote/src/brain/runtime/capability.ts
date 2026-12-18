import type { BrainCapability } from "@pibot/brain/kit";
import { type DirectDiagnostic, DirectDiagnosticSchema } from "@pibot/link";
import {
  DiagnosticRemoteSummarySchema,
  REMOTE_DIAGNOSTICS_PORT,
  type RemoteDiagnosticsPort,
} from "@pibot/protocol-base";
import { OFFICIAL_RELAY_URL, PHONE_DATA_PORT, type PhoneDataPort } from "@pibot/remote-contract";
import { endpointDevices } from "../devices/endpoints.ts";
import { createLanRemoteLink } from "../lan/link.ts";
import { createRemoteLink } from "../link/adapter.ts";
import { registerPhoneControl } from "../phone-control/index.ts";
import { registerPairedAppPhoneControl } from "../phone-control/paired-app/index.ts";
import { registerPhoneShortcuts } from "../phone-control/shortcuts.ts";
import { phoneDataPort } from "../phone-data/port.ts";
import { phoneDataTools } from "../phone-data/tools.ts";
import { runnerWorkplaceTools } from "../runners/tools.ts";
import { remoteResources } from "./context.ts";
import { type RemoteOptions, RemoteService } from "./service.ts";

export function remoteCapability(options: RemoteOptions = {}): BrainCapability {
  return {
    id: "remote",
    register(ctx) {
      const onDirectDiagnostic = (event: DirectDiagnostic) => {
        const parsed = DirectDiagnosticSchema.safeParse(event);
        if (parsed.success)
          ctx.logger.info(JSON.stringify({ module: "remote-direct", ...parsed.data }));
      };
      const relay =
        options.link ??
        createRemoteLink({
          proxy: ctx.local.deps.proxy,
          officialRelayUrl: OFFICIAL_RELAY_URL,
          createRtcPeer: options.createRtcPeer,
          onDirectDiagnostic,
        });
      const lanLink = !options.link
        ? createLanRemoteLink(relay, {
            createPeer: options.createRtcPeer,
            onDirectDiagnostic,
            warn: (reason, suppressed) =>
              ctx.logger.warn(
                JSON.stringify({
                  module: "remote.lan",
                  code: reason ?? "lan_discovery_unavailable",
                  ...(suppressed ? { suppressed } : {}),
                }),
              ),
          })
        : undefined;
      if (lanLink) ctx.local.registerPibotServiceSource(() => lanLink.activeEndpoints());
      const service = new RemoteService(
        remoteResources(ctx, options.hostKind ?? "desktop", options.host?.browser),
        {
          ...options,
          link: lanLink ?? relay,
        },
      );
      ctx.ports.provide("interactive-client", service.interactivePort());
      ctx.ports.provide<RemoteDiagnosticsPort>(REMOTE_DIAGNOSTICS_PORT, {
        snapshot: () => service.diagnosticLinks(),
        // Checked here so a bad entry drops only the summary, never the whole log export.
        summary: () => {
          const parsed = DiagnosticRemoteSummarySchema.safeParse(
            service.connections.summary.summary(),
          );
          return parsed.success ? parsed.data : undefined;
        },
      });
      ctx.ports
        .get<import("@pibot/protocol-base").EndpointRegistrySource>("endpoints.registry")
        ?.source(() => {
          const devices: import("@pibot/protocol-base").EndpointPresence[] = [];
          let after: string | undefined;
          do {
            const page = service.list({ after, limit: 100 });
            devices.push(...page.items.filter((d) => !d.revokedAt && !d.workLocation));
            after = page.nextAfter ?? undefined;
          } while (after);
          return devices;
        });
      ctx.ports
        .get<import("@pibot/protocol-base").EndpointRegistrySource>("endpoints.registry")
        ?.refresh();
      ctx.rpc.handle("remote.settings.get", async () => service.r.settings.get());
      ctx.rpc.handle("remote.settings.set", ({ expectedVersion, patch, disclosureAccepted }) =>
        service.setSettings(expectedVersion, patch, disclosureAccepted),
      );
      ctx.rpc.handle("remote.stun.set", ({ auto }) => service.setStunAuto(auto));
      ctx.rpc.handle("remote.stun.measure", ({ urls }, { signal }) =>
        service.measureStun(urls, signal),
      );
      ctx.rpc.handle("remote.runnerControl.get", ({ phoneId, after, runnerDeviceId }) =>
        service.phoneAuthorizations.view(phoneId, after, runnerDeviceId),
      );
      ctx.rpc.handle(
        "remote.runnerControl.set",
        ({ phoneId, runnerDeviceId, enabled, expectedRevision }, { signal }) =>
          service.phoneAuthorizations.set(
            phoneId,
            runnerDeviceId,
            enabled,
            expectedRevision,
            signal,
          ),
      );
      const localLocation = (request: {
        desktopRenderer?: boolean;
        phone?: unknown;
        origin?: { origin: string };
      }) =>
        service.r.hostKind === "desktop" &&
        request.desktopRenderer &&
        !request.phone &&
        request.origin?.origin === "desktop";
      const locationRefused = { ok: false, reason: "local_only" } as const;
      ctx.rpc.handle("remote.locations.discover", async (_, request) =>
        localLocation(request) ? service.locations.discover(request.signal) : { ssh: [], wsl: [] },
      );
      ctx.rpc.handle("remote.locations.add", ({ kind, address, requestId }, request) =>
        localLocation(request)
          ? service.locations.add({ kind, address }, request.signal, (stage) => {
              ctx.peer.emit("remote.locations.progress", { requestId, stage });
            })
          : locationRefused,
      );
      ctx.rpc.handle("remote.locations.trust", ({ address, fingerprint }, request) =>
        localLocation(request)
          ? service.locations.trust(address, fingerprint, request.signal)
          : locationRefused,
      );
      ctx.rpc.handle("remote.locations.act", ({ id, action, removeFiles }, request) =>
        localLocation(request)
          ? service.locations.act(id, action, removeFiles === true, request.signal)
          : locationRefused,
      );
      ctx.rpc.handle("remote.status", async () => service.state());
      ctx.rpc.handle("devices.pairStart", (params) =>
        service.pairStart(params && "kind" in params ? params.kind : undefined),
      );
      ctx.rpc.handle("devices.runnerPair", ({ code }, { signal }) =>
        service.pairRunner(code, signal),
      );
      ctx.rpc.handle("devices.pairStatus", async ({ id }) => service.pairing.status(id));
      ctx.rpc.handle("devices.pairCancel", async ({ id }) => {
        await service.pairing.cancel(id);
        return { ok: true };
      });
      ctx.rpc.handle("devices.endpoints", async (params) => endpointDevices(service, params));
      ctx.rpc.handle("devices.list", (params) => service.listWithCodes(params));
      ctx.rpc.handle("devices.rename", ({ id, name }) => service.rename(id, name));
      ctx.rpc.handle("devices.revoke", ({ id, removeAnyway }) => service.revoke(id, removeAnyway));
      // Which models and Bots each phone may use while the computer is unreachable.
      ctx.rpc.handle("remote.offline.judgmentShares", () => service.offline.judgmentShares());
      ctx.rpc.handle("remote.offline.get", ({ deviceId }) => service.offline.view(deviceId));
      ctx.rpc.handle("remote.offline.set", (params) =>
        service.offline.set(params.deviceId, params),
      );
      // Bots reach the paired phone through this port and the phone tools built on it.
      ctx.ports
        .get<import("@pibot/protocol-base").EndpointRegistrySource>("endpoints.registry")
        ?.wake?.((id, signal) => service.wakePhone(id, signal));
      const phoneData = phoneDataPort(service.connections);
      ctx.ports.provide<PhoneDataPort>(PHONE_DATA_PORT, phoneData);
      phoneDataTools(ctx, phoneData);
      const phoneControl = registerPhoneControl(ctx);
      const pairedAppControl = registerPairedAppPhoneControl(ctx, service);
      registerPhoneShortcuts(ctx, service);
      runnerWorkplaceTools(ctx, service);
      // Device identity/session updates are installed only on the authenticated phone gateway.
      ctx.sleep.participate({
        idle: () => service.idle(),
        pause: (signal) => service.pause(signal),
        resume: () => service.resume(),
      });
      let offJudgment: (() => void) | undefined;
      return {
        start: () => {
          offJudgment = service.offline.onJudgmentChanged();
          return service.start();
        },
        stop: async () => {
          offJudgment?.();
          await phoneControl.dispose();
          pairedAppControl.unregister();
          await service.stop();
        },
      };
    },
  };
}
