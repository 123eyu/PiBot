import { win32 } from "node:path";
import { z } from "zod";
import {
  powerShellArgs,
  type WslProcess,
  type WslProcessResult,
  windowsPowerShell,
} from "./process.ts";

export const MANAGED_WSL_DISTRIBUTION = "pibot-sandbox";

const MANAGED_WSL_NAME_PATTERN = /^pibot-sandbox(?:-[a-z0-9]{1,16})?$/i;

/** Matches Pi Bot's default managed distro name and per-dataDir / fallback managed variants. */
export function isManagedWslDistributionName(name: string): boolean {
  return MANAGED_WSL_NAME_PATTERN.test(name.trim());
}

export type WslFailure =
  | "wsl_platform_unsupported"
  | "wsl_virtualization_unavailable"
  | "wsl_unavailable"
  | "wsl_unresponsive"
  | "wsl_arch_unsupported"
  | "wsl_busy"
  | "wsl_cancelled"
  | "wsl_install_denied"
  | "wsl_install_failed"
  | "wsl_restart_required"
  | "wsl_confirmation_required"
  | "wsl_state_invalid"
  | "wsl_distribution_not_found"
  | "wsl_distribution_v1"
  | "wsl_distribution_conflict"
  | "wsl_distribution_not_initialized"
  | "wsl_distribution_unsupported"
  | "wsl_download_failed"
  | "wsl_checksum_mismatch"
  | "wsl_import_failed"
  | "wsl_initialize_failed"
  | "wsl_tools_failed"
  | "wsl_unregister_failed"
  | "wsl_path_unsupported";

export class WslError extends Error {
  constructor(readonly reason: WslFailure) {
    super(reason);
  }
}

export type WslDistributionChoice = { kind: "managed" } | { kind: "existing"; name: string };

const Registration = z.object({
  id: z.string().regex(/^\{[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}$/i),
  name: z
    .string()
    .min(1)
    .max(256)
    .refine((name) => !/[\p{Cc}\p{Cf}]/u.test(name)),
  basePath: z
    .string()
    .min(1)
    .max(32767)
    .refine((path) => !/[\p{Cc}\p{Cf}]/u.test(path)),
  version: z.union([z.literal(1), z.literal(2)]),
  default: z.boolean(),
});

export type WslRegistration = z.infer<typeof Registration>;

export interface WslHost {
  program: string;
  systemRoot: string;
  run: WslProcess;
}

export async function findRegistration(
  host: WslHost,
  choice: WslDistributionChoice,
  signal: AbortSignal,
  managedName?: string,
) {
  const name = choice.kind === "managed" ? (managedName ?? MANAGED_WSL_DISTRIBUTION) : choice.name;
  if (choice.kind === "existing" && isManagedWslDistributionName(name))
    throw new WslError("wsl_distribution_conflict");
  const rows = await listRegistrations(host, signal);
  return rows.find((row) => row.name.toLowerCase() === name.toLowerCase());
}

export async function listRegistrations(host: WslHost, signal: AbortSignal) {
  // Reading registration IDs and BasePath is essential before mutating a name that may collide.
  // This is read-only, including for distros in an incomplete import or uninstall.
  const result = await host.run(
    windowsPowerShell(host.systemRoot),
    powerShellArgs(`
$key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
$rows = @(if (Test-Path -LiteralPath $key) {
  $defaultDistro = (Get-ItemProperty -LiteralPath $key).DefaultDistribution
  Get-ChildItem -LiteralPath $key | ForEach-Object {
    if ($_.PSChildName -match '^\\{[a-fA-F0-9-]+\\}$') {
      $distro = Get-ItemProperty -LiteralPath $_.PSPath
      if ($distro.DistributionName) {
        @{id=$_.PSChildName;name=$distro.DistributionName;basePath=$distro.BasePath;version=$distro.Version;default=($_.PSChildName -eq $defaultDistro)}
      }
    }
  }
})
ConvertTo-Json -InputObject $rows -Compress
`),
    signal,
  );
  if (result.code !== 0) throw new WslError("wsl_unavailable");
  try {
    const rows = z.array(Registration).max(64).parse(JSON.parse(result.stdout));
    if (new Set(rows.map((row) => row.name.toLowerCase())).size !== rows.length)
      throw new WslError("wsl_state_invalid");
    return rows;
  } catch {
    throw new WslError("wsl_state_invalid");
  }
}

export function requireWsl2(registration: WslRegistration | undefined): WslRegistration {
  if (!registration) throw new WslError("wsl_distribution_not_found");
  if (registration.version !== 2) throw new WslError("wsl_distribution_v1");
  return registration;
}

export function guestCommand(
  host: WslHost,
  registration: WslRegistration,
  command: string[],
  signal: AbortSignal,
  options?: { root?: true; timeout?: number },
): Promise<WslProcessResult> {
  const args = ["--distribution", registration.name, "--cd", "/"];
  if (options?.root) args.push("--user", "root");
  return host.run(host.program, [...args, "--exec", ...command], signal, options?.timeout);
}

/**
 * The first command after WSL went idle or was terminated also starts its virtual machine. WSL
 * stops that after about a minute without use, and a slow or busy computer can need far longer
 * than an ordinary command's 15 seconds to bring it back. A caller's signal still ends it earlier.
 */
export const WSL_START_TIMEOUT_MS = 60_000;

/** A missing answer is not a "no": reading it as one reported healthy setups as broken. */
export function answered(result: WslProcessResult): WslProcessResult {
  if (result.timedOut) throw new WslError("wsl_unresponsive");
  return result;
}

/** Starts the distribution if it is stopped, so the short checks that follow find it running. */
export async function wakeGuest(host: WslHost, registration: WslRegistration, signal: AbortSignal) {
  // Any other failure is left to the caller's own checks, which name it better.
  answered(
    await guestCommand(host, registration, ["/bin/sh", "-c", ":"], signal, {
      timeout: WSL_START_TIMEOUT_MS,
    }),
  );
}

/** Only wsl.exe's own error name; the message around it can name paths and is never kept. */
export function wslHostCode(result: Pick<WslProcessResult, "stdout" | "stderr">) {
  return /\bWsl(?:\/[A-Za-z0-9_]{1,64}){1,8}/.exec(`${result.stderr}\n${result.stdout}`)?.[0];
}

/** GetDriveType alone reports SUBST as local, so check SUBST separately before translating. */
export async function localWslDrives(host: WslHost, signal: AbortSignal) {
  const read = () =>
    host.run(
      windowsPowerShell(host.systemRoot),
      powerShellArgs(`
$substitutes = @(& (Join-Path $PSHOME '..\\..\\subst.exe'))
if ($LASTEXITCODE -ne 0) { exit 1 }
if ($substitutes | Where-Object { $_ -notmatch '^[a-zA-Z]:\\\\: => ' }) { exit 1 }
$rows = @([IO.DriveInfo]::GetDrives() | Where-Object {
  $_.DriveType -eq 'Fixed' -or $_.DriveType -eq 'Removable'
} | ForEach-Object {
  $letter = $_.Name.Substring(0, 1).ToUpperInvariant()
  if (!($substitutes | Where-Object { $_.StartsWith($letter + ':', [StringComparison]::OrdinalIgnoreCase) })) {
    $letter
  }
})
ConvertTo-Json -InputObject $rows -Compress
`),
      signal,
    );
  let result = await read();
  // PowerShell did not finish in time on a busy computer. That says nothing about the
  // drives, and calling them unsupported would move the command out of its isolation.
  if (result.timedOut) result = await read();
  if (result.timedOut) throw new WslError("wsl_unavailable");
  if (result.code === 0) {
    try {
      const drives = z
        .array(z.string().regex(/^[A-Z]$/))
        .max(26)
        .parse(JSON.parse(result.stdout));
      return new Set(drives);
    } catch {
      // Malformed host output must never authorize a mount.
    }
  }
  throw new WslError("wsl_path_unsupported");
}

export async function requireLocalDrive(host: WslHost, drive: string, signal: AbortSignal) {
  if (!(await localWslDrives(host, signal)).has(drive.toUpperCase()))
    throw new WslError("wsl_path_unsupported");
}

export function wslHost(systemRoot: string, run: WslProcess): WslHost {
  return { program: win32.join(systemRoot, "System32", "wsl.exe"), systemRoot, run };
}

/** The WSL VM uses the host CPU, which can be Arm64 even when Pi Bot runs as an x64 process. */
export async function wslNativeArchitecture(host: WslHost, signal: AbortSignal) {
  const result = await host.run(
    windowsPowerShell(host.systemRoot),
    powerShellArgs(`
$architectures = @(Get-CimInstance Win32_Processor | Select-Object -ExpandProperty Architecture -Unique)
if ($architectures.Count -ne 1) { exit 1 }
$architectures[0]
`),
    signal,
  );
  if (result.code === 0) {
    if (result.stdout.trim() === "9") return "x64";
    if (result.stdout.trim() === "12") return "arm64";
  }
  throw new WslError("wsl_arch_unsupported");
}
