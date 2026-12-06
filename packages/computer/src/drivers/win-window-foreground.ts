import { execFile } from "node:child_process";
import { ComputerError } from "../core/errors.ts";
import type { WindowInfo } from "../core/types.ts";

/** Cua's foreground tool may refuse minimized windows. Restore the exact HWND, not an app name. */
export function restoreWindowsWindow(window: WindowInfo, signal: AbortSignal): Promise<void> {
  const pid = window.hostPid ?? window.pid;
  if (!Number.isSafeInteger(pid) || pid <= 0 || !/^\d{1,20}$/.test(window.id))
    throw new ComputerError("window_not_found", "window_identity_invalid");
  // Only native numeric identifiers enter this fixed script; no model text or titles.
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PiBotWindow {
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
$h = [IntPtr]([long]::Parse('${window.id}'))
[uint32]$ownerPid = 0
$threadId = [PiBotWindow]::GetWindowThreadProcessId($h, [ref]$ownerPid)
if ($threadId -eq 0 -or $ownerPid -ne ${pid}) { exit 1 }
if ([PiBotWindow]::IsIconic($h)) { [void][PiBotWindow]::ShowWindowAsync($h, 9) }
else { [void][PiBotWindow]::ShowWindowAsync($h, 5) }
[void][PiBotWindow]::SetForegroundWindow($h)
`;
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    execFile(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { timeout: 5000, windowsHide: true, signal, maxBuffer: 16 * 1024 },
      (error) => {
        if (error)
          reject(
            new ComputerError(
              signal.aborted ? "cancelled" : "driver_error",
              "window_restore_failed",
            ),
          );
        else resolve();
      },
    );
  });
}
