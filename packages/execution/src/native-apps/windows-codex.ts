import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { z } from "zod";
import { windowsSystemRoot } from "../core/windows-environment.ts";

// The Store directory cannot be enumerated by a normal user. Query this user's registered
// package, even when its GUI is closed or the package has moved to another drive.
const query = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$packages = @(Get-AppxPackage -Name 'OpenAI.*' |",
  "  Where-Object { $_.PackageFamilyName -match '^OpenAI\\.(Codex|ChatGPT(-Desktop)?)_2p2nqsd0c76g0$' -and $_.Status -eq 'Ok' } |",
  "  Sort-Object Version -Descending | Select-Object -ExpandProperty InstallLocation)",
  "ConvertTo-Json -InputObject $packages -Compress",
].join("\n");
const locations = z
  .array(
    z
      .string()
      .max(4096)
      .regex(/^[a-z]:[\\/][^\p{Cc}]+$/iu),
  )
  .max(16);

/** Finds the CLI bundled with the official Store app without starting either executable. */
export async function findWindowsStoreCodex(
  env: Readonly<NodeJS.ProcessEnv>,
  signal?: AbortSignal,
) {
  const root = windowsSystemRoot(env);
  const powershell = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const stdout = await new Promise<string | undefined>((resolve) => {
    execFile(
      powershell,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", query],
      {
        env: { SystemRoot: root },
        signal,
        timeout: 5_000,
        maxBuffer: 32 * 1024,
        windowsHide: true,
      },
      (error, output) => resolve(error ? undefined : output),
    );
  });
  if (!stdout) return undefined;
  let packages: string[];
  try {
    packages = locations.parse(JSON.parse(stdout));
  } catch {
    // Invalid package metadata does not identify a launchable CLI.
    return undefined;
  }
  const relativeCandidates = [
    ["app", "resources", "codex.exe"],
    ["resources", "codex.exe"],
    ["app", "resources", "bin", "codex.exe"],
    ["codex.exe"],
  ] as const;
  for (const location of packages) {
    if (signal?.aborted) return undefined;
    let folder: string;
    try {
      folder = await realpath(location);
    } catch {
      // A stale package registration may point to a removed version. Try the next one.
      continue;
    }
    for (const parts of relativeCandidates) {
      try {
        const candidate = win32.join(folder, ...parts);
        const program = await realpath(candidate);
        if (win32.relative(candidate, program) === "" && (await stat(program)).isFile())
          return program;
      } catch {
        // Layout varies across Store package revisions; try the next relative location.
      }
    }
  }
  return undefined;
}
