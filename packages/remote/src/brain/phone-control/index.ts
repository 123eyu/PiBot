import type { CapabilityContext } from "@pibot/brain/kit";
import { RpcError, RpcErrorCodes } from "@pibot/protocol";
import {
  type ControlledPhone,
  PHONE_CONTROL_DRIVERS_PORT,
  type PhoneControlDrivers,
} from "@pibot/remote-contract";
import { AuditRepo, BotsRepo } from "@pibot/storage";
import { PhoneControlSettingsRepo } from "../../store/index.ts";
import { createPinky } from "./pinky/index.ts";
import { PhoneControlService } from "./service.ts";
import { phoneControlTools } from "./tools.ts";

/**
 * Bots operating phones: the common layer (which phones, the person's switches, judging and
 * re-checking every step), the Pinky driver, the tools and the settings page's two methods.
 * Other drivers (the Pi Bot phone app) register through the `phone-control.drivers` port.
 */
export function registerPhoneControl(ctx: CapabilityContext) {
  const settings = new PhoneControlSettingsRepo(ctx.db);
  const audit = new AuditRepo(ctx.db, ctx.redactor);
  const bots = new BotsRepo(ctx.db);
  const warn = (code: string, driver: string) =>
    ctx.logger.warn(JSON.stringify({ module: "remote", event: "phone_control", driver, code }));
  const service = new PhoneControlService(
    settings,
    warn,
    (runId) => {
      // The person stopped from the phone: the same stop as the chat's Stop button (audited
      // there). Not awaited: the stop must not wait for the run it ends.
      void ctx.chat.userStop(runId).catch(() => warn("run_stop_failed", "phone"));
    },
    (phone) => askAgain((id) => id === phone),
  );
  // Stop on the phone or a switch turned off also ends "allow in this conversation" for it.
  const askAgain = (matches: (phone: string) => boolean) =>
    ctx.local.approvals.revokePhones(({ phoneId }) => matches(phoneId), "stopped");
  ctx.ports.provide<PhoneControlDrivers>(PHONE_CONTROL_DRIVERS_PORT, {
    register: (driver) => service.register(driver),
  });
  const pinky = createPinky(ctx, {
    enabled: () => settings.get().pinky.allowed,
    known: () =>
      Object.entries(settings.get().phones)
        .filter(([, phone]) => phone.driver === "pinky")
        .map(
          ([id, phone]): ControlledPhone => ({
            id,
            name: phone.name,
            driver: "pinky",
            ...(phone.platform ? { platform: phone.platform } : {}),
            online: false,
          }),
        ),
    learned: (phone) => service.used(phone),
  });
  service.register(pinky.driver);
  phoneControlTools(ctx, service);

  /** The person changed a switch: filed under the main Bot, like other remote settings. */
  const changed = (target: string, allowed: boolean) =>
    audit.append({
      botId: bots.getMain()?.id ?? "",
      kind: "remote.changed",
      summary: allowed
        ? "Let Bots operate a phone / 允许 Bot 操作手机"
        : "Stopped Bots operating a phone / 不再允许 Bot 操作手机",
      detail: { actor: "user", target, reasonCode: allowed ? "allowed" : "off" },
    });

  const view = async (signal: AbortSignal) => service.view(signal, await pinky.status(signal));
  ctx.rpc.handle("remote.phoneControl.get", (_params, { signal }) => view(signal));
  ctx.rpc.handle("remote.phoneControl.set", async (params, { signal }) => {
    if ("pinky" in params) {
      settings.setPinky(params.allowed);
      changed("phone_control.pinky", params.allowed);
      if (!params.allowed) askAgain((phone) => phone.startsWith("pinky:"));
      // Turning it off ends Pinky's leases and process now, not at the idle timeout.
      if (!params.allowed) await pinky.stop();
      return view(signal);
    }
    if (params.phone === "pinky:*")
      throw new RpcError(RpcErrorCodes.invalidParams, "phone_unknown");
    const phone = (await service.phones(signal)).find(
      (item) => item.phone.id === params.phone,
    )?.phone;
    const stored = settings.get().phones[params.phone];
    const known =
      phone ??
      (stored
        ? {
            id: params.phone,
            name: stored.name,
            driver: stored.driver,
            ...(stored.platform ? { platform: stored.platform } : {}),
          }
        : undefined);
    if (!known) throw new RpcError(RpcErrorCodes.invalidParams, "phone_unknown");
    settings.setPhone(known, params.allowed);
    if (!params.allowed) askAgain((phone) => phone === params.phone);
    changed(`phone_control.${known.driver}`, params.allowed);
    return view(signal);
  });
  return { dispose: () => service.dispose() };
}
