import { execCapture } from "../../test-env/platform.ts";
import type { NotificationPayload, NotificationResult, PlatformNotifier } from "../types.ts";
import { sanitizeNotificationText } from "./sanitize.ts";

// Pass title and body via argv rather than interpolating into AppleScript source so untrusted
// branch names, commit subjects, or paths can never break out of quotes or execute script code.
const APPLESCRIPT_LINES = [
  "on run argv",
  "display notification (item 2 of argv) with title (item 1 of argv)",
  "end run",
];

export function createMacNotifier(): PlatformNotifier {
  return {
    platform: "darwin",
    channel: "osascript",
    async send(payload: NotificationPayload, signal?: AbortSignal): Promise<NotificationResult> {
      const title = sanitizeNotificationText(payload.title, 80);
      const body = sanitizeNotificationText(payload.body, 220);
      try {
        const result = await execCapture(
          "/usr/bin/osascript",
          [...APPLESCRIPT_LINES.flatMap((line) => ["-e", line]), "--", title, body],
          { timeoutMs: 10_000, signal },
        );
        if (result.code === 0) {
          return { attempted: true, sent: true, platform: "darwin", channel: "osascript" };
        }
        return {
          attempted: true,
          sent: false,
          platform: "darwin",
          channel: "osascript",
          reason: (result.stderr || result.stdout || `exit_${result.code}`).trim().slice(0, 200),
        };
      } catch (error) {
        return {
          attempted: true,
          sent: false,
          platform: "darwin",
          channel: "osascript",
          reason: error instanceof Error ? error.message.slice(0, 200) : String(error),
        };
      }
    },
  };
}
