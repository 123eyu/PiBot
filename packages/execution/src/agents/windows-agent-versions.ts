import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { z } from "zod";
import { windowsSystemRoot } from "../core/windows-environment.ts";

const query = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$paths = @(ConvertFrom-Json -InputObject $env:PIBOT_AGENT_VERSION_PATHS)",
  "$versions = @(foreach ($path in $paths) {",
  "  try { [string][System.Diagnostics.FileVersionInfo]::GetVersionInfo($path).ProductVersion }",
  "  catch { '' }",
  "})",
  "ConvertTo-Json -InputObject $versions -Compress",
].join("\n");

const results = z.array(z.string().max(200)).max(32);

/** Version resources are read without starting any of the installed executables. */
export async function windowsAgentFileVersions(
  programs: readonly string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const paths = programs.filter((path) => win32.isAbsolute(path) && /\.exe$/i.test(path));
  const versions = new Map<string, string>();
  if (!paths.length) return versions;
  const root = windowsSystemRoot(env);
  const powershell = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // Keep the whole environment block small, including very long or non-ASCII paths.
  for (let start = 0; start < paths.length; start += 8) {
    signal.throwIfAborted();
    const batch = paths.slice(start, start + 8);
    const stdout = await new Promise<string | undefined>((resolve) => {
      execFile(
        powershell,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", query],
        {
          env: { SystemRoot: root, PIBOT_AGENT_VERSION_PATHS: JSON.stringify(batch) },
          timeout: 5_000,
          signal,
          maxBuffer: 32 * 1024,
          windowsHide: true,
        },
        (error, output) => resolve(error ? undefined : output),
      );
    });
    if (!stdout) continue;
    let decoded: unknown;
    try {
      decoded = JSON.parse(stdout);
    } catch {
      // An executable without a usable version resource can still be recognized by its CLI probe.
      continue;
    }
    const parsed = results.safeParse(decoded);
    if (!parsed.success || parsed.data.length !== batch.length) continue;
    for (const [index, path] of batch.entries()) {
      const value = parsed.data[index]?.trim();
      if (
        value &&
        /^v?\d+\.\d+\.\d+(?:[.+-][\w.+-]+)?$/.test(value) &&
        !/^v?0\.0\.0(?:\.0)?$/.test(value)
      )
        versions.set(path, value.slice(0, 100));
    }
  }
  return versions;
}
