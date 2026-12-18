import { z } from "zod";
import { WslError, type WslHost } from "./host.ts";
import { powerShellArgs, windowsPowerShell } from "./process.ts";

/** Only the built-in WSL executable and fixed arguments cross the UAC boundary. */
export async function enableWslFeature(host: WslHost, signal: AbortSignal) {
  const program = host.program.replaceAll("'", "''");
  const result = await host.run(
    windowsPowerShell(host.systemRoot),
    powerShellArgs(`
try {
  $process = Start-Process -FilePath '${program}' -ArgumentList @('--install', '--no-distribution') -Verb RunAs -PassThru -Wait
  if ($process.ExitCode -eq 0 -or $process.ExitCode -eq 3010) { 'pibot-wsl-installed'; exit 0 }
  exit 1
} catch {
  $errorDetail = $_.Exception
  while ($errorDetail) {
    if ($errorDetail -is [ComponentModel.Win32Exception] -and $errorDetail.NativeErrorCode -eq 1223 -or $errorDetail.HResult -eq -2147023673) {
      'pibot-wsl-declined'; exit 0
    }
    $errorDetail = $errorDetail.InnerException
  }
  exit 1
}
`),
    signal,
    15 * 60_000,
  );
  const outcome = result.stdout.trim();
  if (result.code === 0 && outcome === "pibot-wsl-declined")
    throw new WslError("wsl_install_denied");
  if (result.code !== 0 || outcome !== "pibot-wsl-installed")
    throw new WslError("wsl_install_failed");
}

/** A pending reboot belongs to the Windows session that ran the installer. */
export async function wslBootSession(host: WslHost, signal: AbortSignal) {
  const result = await host.run(
    windowsPowerShell(host.systemRoot),
    powerShellArgs(
      "(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')",
    ),
    signal,
  );
  if (result.code !== 0) return undefined;
  return z.iso.datetime().safeParse(result.stdout.trim()).data;
}
