import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { installedWindowsRoot } from "../core/windows-environment.ts";
import { isWindowsSameOrAncestor, normalizeLocalWindowsPath } from "./paths.ts";

const execFileAsync = promisify(execFile);
/** Environment values hold 32,767 characters; no path on a search path comes near this many. */
const BATCH = 64;

/**
 * Adds or removes one entry on each folder itself: read attributes + synchronize for the sandbox
 * account. `icacls` (like every API that inherits) would walk everything below, minutes for
 * AppData; SetFileSecurity changes the one folder. Entries keep the canonical order: after the
 * folder's own denies, before inherited ones.
 */
const SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -Namespace PiBot -Name Native -MemberDefinition '[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool SetFileSecurityW(string path, uint part, byte[] descriptor);'
$sid = (New-Object Security.Principal.NTAccount($env:COMPUTERNAME, 'srt-sandbox')).Translate([Security.Principal.SecurityIdentifier])
$mask = 0x100080
$failed = 0
foreach ($folder in $env:PIBOT_FOLDERS -split '\\|') {
  try {
    $now = [IO.Directory]::GetAccessControl($folder, 'Access').GetSecurityDescriptorBinaryForm()
    $descriptor = New-Object Security.AccessControl.RawSecurityDescriptor($now, 0)
    $acl = $descriptor.DiscretionaryAcl
    $mine = @()
    $at = 0
    for ($i = 0; $i -lt $acl.Count; $i++) {
      $ace = $acl[$i]
      if ($ace.AceFlags -ne 'None') { continue }
      if ($ace.AceType -eq 'AccessDenied') { $at = $i + 1 }
      if ($ace.AceType -eq 'AccessAllowed' -and $ace.AccessMask -eq $mask -and $ace.SecurityIdentifier -eq $sid) { $mine += $i }
    }
    if ($env:PIBOT_MODE -eq 'remove') {
      if (!$mine.Count) { continue }
      for ($i = $mine.Count - 1; $i -ge 0; $i--) { $acl.RemoveAce($mine[$i]) }
    } else {
      if ($mine.Count) { continue }
      $acl.InsertAce($at, (New-Object Security.AccessControl.CommonAce('None', 'AccessAllowed', $mask, $sid, $false, $null)))
    }
    $descriptor.SetFlags($descriptor.ControlFlags -bor [Security.AccessControl.ControlFlags]::DiscretionaryAclAutoInheritRequired)
    $bytes = New-Object byte[] $descriptor.BinaryLength
    $descriptor.GetBinaryForm($bytes, 0)
    if (![PiBot.Native]::SetFileSecurityW($folder, 4, $bytes)) { throw 'refused' }
  } catch { $failed++ }
}
exit [Math]::Min(1, $failed)`;

/**
 * The folders between the user's profile and each folder a command may use. Node, npm and most
 * runtimes look at every one of them to find the real path of a script, and the sandbox account is
 * refused there, so without this no script runs in a project inside the profile.
 */
export function parentsInProfile(env: NodeJS.ProcessEnv, folders: readonly string[]): string[] {
  const entry = Object.entries(env).find(([key]) => key.toUpperCase() === "USERPROFILE")?.[1];
  const profile = entry && normalizeLocalWindowsPath(entry);
  if (!profile) return [];
  const found = new Map<string, string>();
  for (const folder of folders) {
    const path = normalizeLocalWindowsPath(folder);
    if (!path || !isWindowsSameOrAncestor(profile, path)) continue;
    let parent = win32.dirname(path);
    while (parent.length > profile.length && !found.has(parent.toLowerCase())) {
      found.set(parent.toLowerCase(), parent);
      parent = win32.dirname(parent);
    }
  }
  return [...found.values()];
}

/**
 * Lets the sandbox account see that these folders exist (attributes and times, never what is in
 * them), or takes that back. Nothing below them changes. Rejects when a folder refused.
 */
export async function markParentFolders(
  env: NodeJS.ProcessEnv,
  folders: readonly string[],
  mode: "add" | "remove",
  signal?: AbortSignal,
): Promise<void> {
  const systemRoot = installedWindowsRoot(env);
  if (!systemRoot) throw new Error("windows_root_missing");
  const powershell = win32.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
  let failure: unknown;
  for (let at = 0; at < folders.length; at += BATCH) {
    try {
      await execFileAsync(
        powershell,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        {
          windowsHide: true,
          timeout: 30_000,
          signal,
          env: {
            ...env,
            PIBOT_FOLDERS: folders.slice(at, at + BATCH).join("|"),
            PIBOT_MODE: mode,
          },
        },
      );
    } catch (error) {
      // One folder that vanished must not keep the rest from being done.
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
