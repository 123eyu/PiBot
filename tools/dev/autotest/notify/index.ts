import type { SupportedPlatform } from "../../test-env/types.ts";
import type {
  AutotestReport,
  NotificationResult,
  NotifyChannel,
  PlatformNotifier,
} from "../types.ts";
import { createLinuxNotifier } from "./linux.ts";
import { createMacNotifier } from "./mac.ts";
import { buildFailureNotification } from "./sanitize.ts";
import { createWinNotifier } from "./win.ts";

export function createPlatformNotifier(platform: SupportedPlatform): PlatformNotifier {
  switch (platform) {
    case "darwin":
      return createMacNotifier();
    case "win32":
      return createWinNotifier();
    case "linux":
      return createLinuxNotifier();
  }
}

export function describeNotifyChannel(
  platform: SupportedPlatform,
  enabled: boolean,
): NotifyChannel {
  if (!enabled) return "none";
  return createPlatformNotifier(platform).channel;
}

/**
 * Sends a desktop notification strictly when opt-in `--notify` is enabled AND the run failed.
 * Passing runs and disabled runs never invoke any OS notification backend.
 */
export async function notifyOnFailure(input: {
  enabled: boolean;
  platform: SupportedPlatform;
  report: AutotestReport;
  signal?: AbortSignal;
}): Promise<NotificationResult> {
  if (input.report.status === "passed") {
    return {
      attempted: false,
      sent: false,
      platform: input.platform,
      channel: "none",
      reason: "passed",
    };
  }
  if (!input.enabled) {
    return {
      attempted: false,
      sent: false,
      platform: input.platform,
      channel: "none",
      reason: "disabled",
    };
  }
  const notifier = createPlatformNotifier(input.platform);
  const payload = buildFailureNotification(input.report);
  return notifier.send(payload, input.signal);
}
