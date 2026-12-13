import { execCapture } from "../../test-env/platform.ts";
import type { NotificationPayload, NotificationResult, PlatformNotifier } from "../types.ts";
import { sanitizeNotificationText } from "./sanitize.ts";

// Fixed script reading title/body solely from environment variables and XML-escaping via .NET so
// untrusted text can never inject PowerShell statements or malformed Toast XML.
const WINDOWS_NOTIFY_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$title = $env:PIBOT_AUTOTEST_NOTIFY_TITLE",
  "$body = $env:PIBOT_AUTOTEST_NOTIFY_BODY",
  "try {",
  "  [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]",
  "  [void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]",
  "  $tEsc = [System.Security.SecurityElement]::Escape($title)",
  "  $bEsc = [System.Security.SecurityElement]::Escape($body)",
  "  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument",
  "  $xml.LoadXml(\"<toast><visual><binding template='ToastGeneric'><text>$tEsc</text><text>$bEsc</text></binding></visual></toast>\")",
  "  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml",
  "  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Pi Bot Autotest')",
  "  $notifier.Show($toast)",
  "} catch {",
  "  Add-Type -AssemblyName System.Windows.Forms",
  "  Add-Type -AssemblyName System.Drawing",
  "  $icon = New-Object System.Windows.Forms.NotifyIcon",
  "  try {",
  "    $icon.Icon = [System.Drawing.SystemIcons]::Error",
  "    $icon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Error",
  "    $icon.BalloonTipTitle = $title",
  "    $icon.BalloonTipText = $body",
  "    $icon.Visible = $true",
  "    $icon.ShowBalloonTip(5000)",
  "    Start-Sleep -Milliseconds 1200",
  "  } finally {",
  "    $icon.Dispose()",
  "  }",
  "}",
].join("\n");

export function createWinNotifier(): PlatformNotifier {
  return {
    platform: "win32",
    channel: "powershell",
    async send(payload: NotificationPayload, signal?: AbortSignal): Promise<NotificationResult> {
      const title = sanitizeNotificationText(payload.title, 80);
      const body = sanitizeNotificationText(payload.body, 220);
      try {
        const result = await execCapture(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            WINDOWS_NOTIFY_SCRIPT,
          ],
          {
            env: {
              ...process.env,
              PIBOT_AUTOTEST_NOTIFY_TITLE: title,
              PIBOT_AUTOTEST_NOTIFY_BODY: body,
            },
            timeoutMs: 10_000,
            signal,
          },
        );
        if (result.code === 0) {
          return { attempted: true, sent: true, platform: "win32", channel: "powershell" };
        }
        return {
          attempted: true,
          sent: false,
          platform: "win32",
          channel: "powershell",
          reason: (result.stderr || result.stdout || `exit_${result.code}`).trim().slice(0, 200),
        };
      } catch (error) {
        return {
          attempted: true,
          sent: false,
          platform: "win32",
          channel: "powershell",
          reason: error instanceof Error ? error.message.slice(0, 200) : String(error),
        };
      }
    },
  };
}
