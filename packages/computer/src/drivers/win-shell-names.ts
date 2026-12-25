import { execFile } from "node:child_process";
import { win32 } from "node:path";
import type { WindowInfo } from "../core/types.ts";

/** Past this the name is typed as it was asked for: the box for it is open and must not wait. */
const QUERY_TIMEOUT_MS = 2000;

/**
 * What File Explorer shows for the one file selected in this window, and what the file is really
 * called: by default Explorer leaves out the file type, in its list as in the box for renaming.
 * Windows 11 lists every tab with the id of its window, so there can be several answers.
 * None when Explorer does not say.
 */
export function windowsSelectedFiles(
  window: WindowInfo,
  signal?: AbortSignal,
): Promise<{ shown: string; name: string }[]> {
  if (!/^\d{1,20}$/.test(window.id)) return Promise.resolve([]);
  // Only a native numeric id enters this fixed script. The names come back as Base64 of UTF-8:
  // a redirected PowerShell writes in the OEM code page.
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
function Encode($text) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$text)) }
foreach ($w in (New-Object -ComObject Shell.Application).Windows()) {
  if ([string]$w.HWND -ne '${window.id}') { continue }
  $items = $w.Document.SelectedItems()
  if ($items.Count -ne 1) { continue }
  $item = $items.Item(0)
  (Encode $item.Name) + ' ' + (Encode $item.Path)
}
`;
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { timeout: QUERY_TIMEOUT_MS, windowsHide: true, signal, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        const found: { shown: string; name: string }[] = [];
        // Cut off in the middle, it says nothing about the tabs that are missing.
        for (const line of error ? [] : stdout.split(/\r?\n/)) {
          const match = /^([A-Za-z0-9+/=]+) ([A-Za-z0-9+/=]+)$/.exec(line.trim());
          if (!match) continue;
          const [shown, path] = match
            .slice(1)
            .map((part) => Buffer.from(part, "base64").toString("utf8")) as [string, string];
          if (/^(?:[A-Za-z]:|\\)\\/.test(path)) found.push({ shown, name: win32.basename(path) });
        }
        resolve(found);
      },
    );
  });
}
