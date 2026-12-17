import type { CapabilityContext } from "@pibot/brain/kit";
import { PHONE_CONTROL_DRIVERS_PORT, type PhoneControlDrivers } from "@pibot/remote-contract";
import type { RemoteService } from "../../runtime/service.ts";
import { createPairedAppDriver, type PairedPhoneSummary } from "./driver.ts";

/**
 * Registers the paired Pi Bot phone app as a phone-control driver through the shared
 * `phone-control.drivers` port. Returns an unregister handle for capability teardown.
 */
export function registerPairedAppPhoneControl(ctx: CapabilityContext, service: RemoteService) {
  const drivers = ctx.ports.get<PhoneControlDrivers>(PHONE_CONTROL_DRIVERS_PORT);
  if (!drivers) return { unregister: () => undefined };
  const listPhones = (): PairedPhoneSummary[] => {
    const phones: PairedPhoneSummary[] = [];
    let after: string | undefined;
    do {
      const page = service.list({ after, limit: 100 });
      for (const device of page.items) {
        if (device.kind === "phone" && !device.revokedAt)
          phones.push({ id: device.id, name: device.name, online: device.online });
      }
      after = page.nextAfter ?? undefined;
    } while (after);
    return phones;
  };
  const unregister = drivers.register(
    createPairedAppDriver({
      listPhones,
      connections: service.connections,
      wake: (deviceId, signal) => service.wakePhone(deviceId, signal),
    }),
  );
  return { unregister };
}
