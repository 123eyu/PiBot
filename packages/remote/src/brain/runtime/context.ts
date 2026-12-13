import type { BrainCapability } from "@pibot/brain/kit";
import { AuditRepo, BotsRepo, SettingsRepo } from "@pibot/storage";
import { RemoteDevicesRepo, RemoteReceiptsRepo, RemoteSettingsRepo } from "../../store/index.ts";
import { createStunChoice } from "../link/stun-choice.ts";
import type { ResidentBrowserPort } from "../rpc/port.ts";
import type { PhoneWriteFacts } from "../rpc/settings-allowlist.ts";
export type RemoteContext = Parameters<BrainCapability["register"]>[0];
export function remoteResources(
  ctx: RemoteContext,
  hostKind: "desktop" | "resident" = "desktop",
  residentBrowser?: ResidentBrowserPort,
) {
  const audit = new AuditRepo(ctx.db, ctx.redactor);
  const bots = new BotsRepo(ctx.db);
  const devices = new RemoteDevicesRepo(ctx.db);
  const settings = new RemoteSettingsRepo(ctx.db);
  const stun = createStunChoice(ctx.logger);
  return {
    ctx,
    hostKind,
    /** Only on a resident host whose Bot browser runs headless. */
    residentBrowser: hostKind === "resident" ? residentBrowser : undefined,
    async setupNeeded() {
      const selected = new SettingsRepo(ctx.db).get().defaultModel;
      return (
        !selected ||
        !(await ctx.agent.listModels({ availableOnly: true })).some(
          (model) => model.provider === selected.provider && model.id === selected.id,
        )
      );
    },
    devices,
    settings,
    /** The STUN address to use now, or undefined when hole punching is off. */
    stunUrl: () => stun.url(settings.get().direct, settings.stunAuto() === true),
    /** The last automatic STUN comparison on this network got no answer (settings note). */
    stunStatus: () => stun.status(),
    /** Host wake or network change: retry a comparison nobody answered. */
    resetStun: () => stun.reset(),
    onStunResult: (listener: () => void) => stun.onResult(listener),
    disposeStun: () => stun.dispose(),
    receipts: new RemoteReceiptsRepo(ctx.db),
    secrets: ctx.secrets,
    audit(
      deviceId: string | undefined,
      method: string,
      outcome: string,
      actor: "user" | "phone" | "automatic" = deviceId ? "phone" : "user",
      facts?: PhoneWriteFacts,
    ) {
      // A settings write is filed under the Bot it changed, so the Bot's activity list shows it.
      const target = facts?.botId && bots.get(facts.botId) ? facts.botId : undefined;
      const device = deviceId ? devices.get(deviceId) : undefined;
      const origin =
        actor === "phone"
          ? ("phone" as const)
          : actor === "automatic" && device?.kind === "runner"
            ? ("runner" as const)
            : undefined;
      audit.append({
        botId: target ?? bots.getMain()?.id ?? "",
        kind: actor === "phone" ? "remote.request" : "remote.changed",
        summary:
          actor === "phone"
            ? "Mobile remote action / 手机远控操作"
            : "Remote device action / 远程设备操作",
        detail: {
          actor,
          ...(origin ? { origin } : {}),
          ...(deviceId ? { deviceId } : {}),
          ...(origin && deviceId ? { originDeviceId: deviceId } : {}),
          ...(origin && device?.name ? { originLabel: device.name } : {}),
          target: method,
          reasonCode: outcome,
          ...(facts?.fields.length ? { fields: facts.fields } : {}),
          ...(facts?.groupId ? { groupId: facts.groupId } : {}),
          ...(facts?.targetBotId ? { targetBotId: facts.targetBotId } : {}),
        },
      });
    },
    changed() {
      ctx.ports
        .get<import("@pibot/protocol-base").EndpointRegistrySource>("endpoints.registry")
        ?.refresh();
      ctx.peer.emit("devices.changed", {});
    },
  };
}
export type RemoteResources = ReturnType<typeof remoteResources>;
