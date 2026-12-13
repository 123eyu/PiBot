import { execCapture } from "../../test-env/platform.ts";
import type { NotificationPayload, NotificationResult, PlatformNotifier } from "../types.ts";
import { sanitizeNotificationText } from "./sanitize.ts";

export function createLinuxNotifier(): PlatformNotifier {
  return {
    platform: "linux",
    channel: "notify-send",
    async send(payload: NotificationPayload, signal?: AbortSignal): Promise<NotificationResult> {
      const title = sanitizeNotificationText(payload.title, 80);
      const body = sanitizeNotificationText(payload.body, 220);
      try {
        // `--` stops option parsing so titles starting with `-` can never be treated as CLI flags.
        const result = await execCapture(
          "notify-send",
          ["--urgency=critical", "--app-name=Pi Bot Autotest", "--", title, body],
          { timeoutMs: 10_000, signal },
        );
        if (result.code === 0) {
          return { attempted: true, sent: true, platform: "linux", channel: "notify-send" };
        }
        return {
          attempted: true,
          sent: false,
          platform: "linux",
          channel: "notify-send",
          reason: (result.stderr || result.stdout || `exit_${result.code}`).trim().slice(0, 200),
        };
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        const reason =
          err.code === "ENOENT"
            ? "notify-send unavailable (install libnotify-bin / libnotify)"
            : err.message
              ? err.message.slice(0, 200)
              : String(error);
        return {
          attempted: true,
          sent: false,
          platform: "linux",
          channel: "notify-send",
          reason,
        };
      }
    },
  };
}
