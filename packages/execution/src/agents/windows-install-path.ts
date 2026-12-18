import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { installedWindowsRoot } from "../core/windows-environment.ts";

const query = promisify(execFile);

// Read raw REG_EXPAND_SZ/REG_SZ values as UTF-8 so non-ASCII folders (for example Chinese profile
// names or drives) are not corrupted by reg.exe's OEM codepage.
const script = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "$opts = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames",
  "$m = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')",
  "$u = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')",
  "$rows = @()",
  "if ($m) { $v = $m.GetValue('Path', '', $opts); if ($v) { $rows += [string]$v }; $m.Close() }",
  "if ($u) { $v = $u.GetValue('Path', '', $opts); if ($v) { $rows += [string]$v }; $u.Close() }",
  "ConvertTo-Json -InputObject $rows -Compress",
].join("\n");

const PathRowsSchema = z.array(z.string().max(64 * 1024)).max(4);

/** The running desktop can have an older PATH than the one an installer just wrote. */
export async function windowsInstalledPath(
  env: Readonly<NodeJS.ProcessEnv>,
  signal?: AbortSignal,
): Promise<string[]> {
  const root = installedWindowsRoot(env);
  if (!root) return [];
  const values = new Map(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]));
  const powershell = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const stdout = await query(
    powershell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      timeout: 3_000,
      maxBuffer: 256 * 1024,
      env: { SystemRoot: root },
      signal,
    },
  ).then(
    ({ stdout }) => stdout,
    // Unset values and inaccessible keys add no candidates. The running PATH still works.
    () => "",
  );
  if (!stdout.trim()) return [];
  let rows: string[];
  try {
    rows = PathRowsSchema.parse(JSON.parse(stdout));
  } catch {
    // Malformed registry query output adds no candidates; the running PATH still works.
    return [];
  }
  return rows.flatMap((row) =>
    row
      .split(";")
      .map((entry) =>
        entry
          .trim()
          .replace(/^"(.*)"$/, "$1")
          .replace(/%([^%]+)%/g, (name, key: string) => values.get(key.toUpperCase()) ?? name),
      )
      .filter((entry) => /^[A-Za-z]:[\\/]/.test(entry) && !/[%\p{Cc}]/u.test(entry)),
  );
}
