import { stat } from "node:fs/promises";
import { win32 } from "node:path";
import { listRegistrations, WSL_START_TIMEOUT_MS, type WslHost, wslHost } from "./host.ts";
import {
  powerShellArgs,
  runWslProcess,
  type WslHostOptions,
  type WslProcess,
  type WslProcessResult,
  windowsPowerShell,
  wslSystemRoot,
} from "./process.ts";

export interface WslDistribution {
  name: string;
  version: 1 | 2;
  default: boolean;
}

export type WslUnavailableReason =
  | "wsl_platform_unsupported"
  | "wsl_feature_disabled"
  | "wsl_kernel_missing"
  | "wsl_virtualization_unavailable"
  | "wsl_unavailable";

export type WslDetection =
  | {
      available: true;
      status: "wsl_ready";
      distributions: WslDistribution[];
      distribution?: string;
    }
  | { available: false; reason: WslUnavailableReason; distributions: WslDistribution[] };

/** Status/header labels are localized, so only names from --quiet and the numeric version count. */
export function parseWslDistributions(quiet: string, verbose: string): WslDistribution[] {
  const names = quiet
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter(Boolean);
  if (
    names.length > 64 ||
    new Set(names.map((name) => name.toLowerCase())).size !== names.length ||
    names.some((name) => name.length > 256 || /[\p{Cc}\p{Cf}]/u.test(name))
  )
    throw new Error("wsl_list_invalid");
  // Longest first keeps "Ubuntu" from claiming "Ubuntu Test".
  names.sort((a, b) => b.length - a.length);
  const rows: WslDistribution[] = [];
  for (const line of verbose.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const text = line.trimStart();
    const isDefault = text.startsWith("*");
    const content = (isDefault ? text.slice(1) : text).trimStart();
    const name = names.find(
      (candidate) => content.startsWith(candidate) && /^\s/.test(content.slice(candidate.length)),
    );
    if (!name) continue;
    const match = /\s([12])\s*$/.exec(content.slice(name.length));
    if (!match || rows.some((row) => row.name === name)) throw new Error("wsl_list_invalid");
    rows.push({ name, version: match[1] === "2" ? 2 : 1, default: isDefault });
  }
  if (rows.length !== names.length || rows.filter((row) => row.default).length > 1)
    throw new Error("wsl_list_invalid");
  return rows;
}

function facts(result: WslProcessResult): string {
  return `${result.stdout} ${result.stderr} ${(Number(result.code) >>> 0).toString(16)}`;
}

export function classifyWslFailure(
  result: WslProcessResult,
  options?: { fromStatus?: boolean },
): WslUnavailableReason | undefined {
  const text = facts(result);
  // Check explicit virtualization/policy denials first so a policy block with exit code 50
  // is never misclassified as an optional feature that can be enabled via UAC.
  if (
    /8037010[269]|800704ec|80070422|0xc0370102|HCS_E_(?:HYPERV_NOT_INSTALLED|SERVICE_NOT_AVAILABLE|VIRTUALIZATION_DISABLED)|WSL_E_(?:.*POLICY.*|VIRTUAL_MACHINE_PLATFORM_REQUIRED|WSL2_NOT_SUPPORTED)|ERROR_(?:ACCESS_DISABLED_BY_POLICY|SERVICE_DISABLED)/i.test(
      text,
    )
  )
    return "wsl_virtualization_unavailable";
  if (
    /800701bc|\b1bc\b|WSL_E_WSL2_KERNEL_(?:FILE_)?NOT_FOUND|WSL_E_KERNEL_UPDATE_REQUIRED/i.test(
      text,
    )
  )
    return "wsl_kernel_missing";
  if (
    result.missing ||
    /8007019e|WSL_E_(?:WSL_)?OPTIONAL_COMPONENT_REQUIRED|WSL_E_WSL_NOT_INSTALLED/i.test(text) ||
    /wsl(?:\.exe)?\s+--install\b|aka\.ms\/wslinstall/i.test(text) ||
    // Windows 11 24H2+/26300 `wsl.exe --status` exits with ERROR_NOT_SUPPORTED (50 / 0x32)
    // and localized guidance when the WSL component has not been installed yet.
    (options?.fromStatus === true && result.code === 50)
  )
    return "wsl_feature_disabled";
  return undefined;
}

/**
 * `wsl --system` needs a registered distribution. Without one, a working WSL answers with localized
 * advice that also names `wsl.exe --install <Distro>`, so it must not be read as "WSL is off".
 */
function lacksDistribution(result: WslProcessResult): boolean {
  return /wsl(?:\.exe)?\s+--list\s+--online\b|aka\.ms\/wslstore|WSL_E_DEFAULT_DISTRO_NOT_FOUND/i.test(
    facts(result),
  );
}

/**
 * Checks whether hardware virtualization is available on Windows.
 * Inside a Hyper-V / VBS / WSL2 root partition Windows masks VirtualizationFirmwareEnabled to False
 * while HypervisorPresent is True (and either VBS is active or the vmcompute service is installed).
 * Conversely, inside a third-party VM guest without nested virtualization (such as Parallels on the
 * Apple hypervisor), HypervisorPresent is also True (reflecting the host hypervisor), while
 * VirtualizationFirmwareEnabled is False, VBS is off, and vmcompute is absent.
 */
async function probeVirtualization(
  systemRoot: string,
  run: WslProcess,
  signal: AbortSignal,
): Promise<"available" | "unavailable" | "unknown"> {
  try {
    const result = await run(
      windowsPowerShell(systemRoot),
      powerShellArgs(`
$hostInfo = Get-CimInstance Win32_ComputerSystem
$processors = @(Get-CimInstance Win32_Processor)
$hypervisor = $hostInfo.HypervisorPresent
$firmware = @($processors | ForEach-Object { $_.VirtualizationFirmwareEnabled })
if ($firmware -contains $true) {
  'available'
} elseif ($hypervisor -eq $true) {
  $vmcompute = Get-Service -Name vmcompute -ErrorAction SilentlyContinue
  $dg = Get-CimInstance -Namespace root\\Microsoft\\Windows\\DeviceGuard -ClassName Win32_DeviceGuard -ErrorAction SilentlyContinue
  $vbsActive = $null -ne $dg -and $dg.VirtualizationBasedSecurityStatus -ge 1
  if ($vbsActive -or ($null -ne $vmcompute -and $vmcompute.StartType -ne 'Disabled')) {
    'available'
  } elseif ($firmware.Count -gt 0 -and ($firmware | Where-Object { $_ -ne $false }).Count -eq 0) {
    'unavailable'
  } else {
    'unknown'
  }
} elseif ($hypervisor -eq $false -and $firmware.Count -gt 0 -and ($firmware | Where-Object { $_ -ne $false }).Count -eq 0) {
  'unavailable'
} else {
  'unknown'
}
`),
      signal,
      10_000,
    );
    if (result.code !== 0) return "unknown";
    const outcome = result.stdout.trim();
    return outcome === "available" || outcome === "unavailable" ? outcome : "unknown";
  } catch {
    signal.throwIfAborted();
    // Query failure or timeout must fall through to wsl.exe classification rather than falsely
    // claiming virtualization is unsupported.
    return "unknown";
  }
}

async function listDistributions(host: WslHost, signal: AbortSignal) {
  const { run, program } = host;
  const [quiet, verbose] = await Promise.all([
    run(program, ["--list", "--all", "--quiet"], signal),
    run(program, ["--list", "--verbose"], signal),
  ]);
  if (quiet.code === 0 && verbose.code === 0 && quiet.stdout.trim() && verbose.stdout.trim()) {
    try {
      return parseWslDistributions(quiet.stdout, verbose.stdout);
    } catch {
      // A registration can change between the two commands, so fall through to a single read.
    }
  }
  // A genuinely empty list can be a localized error. Some WSL releases also emit nothing
  // with redirected stdout, even when registered distros exist.
  const rows = await listRegistrations(host, signal);
  return rows.map(({ name, version, default: isDefault }) => ({
    name,
    version,
    default: isDefault,
  }));
}

/** Whether the virtual machine service WSL2 starts its VM with is installed and can be used. */
async function vmPlatform(
  systemRoot: string,
  run: WslProcess,
  signal: AbortSignal,
): Promise<"ready" | "unavailable" | "unknown"> {
  const result = await run(
    windowsPowerShell(systemRoot),
    powerShellArgs(`
$service = Get-Service -Name vmcompute -ErrorAction SilentlyContinue
$hostInfo = Get-CimInstance Win32_ComputerSystem
$processors = @(Get-CimInstance Win32_Processor)
if (!$service -or $service.StartType -eq 'Disabled' -or
    (!$hostInfo.HypervisorPresent -and !($processors | Where-Object { $_.VirtualizationFirmwareEnabled }))) {
  'unavailable'
} else { 'ready' }
`),
    signal,
  );
  const outcome = result.code === 0 ? result.stdout.trim() : "";
  return outcome === "ready" || outcome === "unavailable" ? outcome : "unknown";
}

async function inboxReadiness(systemRoot: string, run: WslProcess, signal: AbortSignal) {
  try {
    if (!(await stat(win32.join(systemRoot, "System32", "lxss", "tools", "kernel"))).isFile())
      return "wsl_kernel_missing";
  } catch (error) {
    // The Windows inbox client has no system distro, but stores its separately installed kernel here.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "wsl_kernel_missing";
    return "wsl_unavailable";
  }
  const platform = await vmPlatform(systemRoot, run, signal);
  if (platform === "ready") return undefined;
  return platform === "unavailable" ? "wsl_virtualization_unavailable" : "wsl_unavailable";
}

/** Check the WSL2 VM without booting a user's distro or changing the Windows default version. */
export async function detectWsl(
  options: WslHostOptions & { signal: AbortSignal; run?: WslProcess },
): Promise<WslDetection> {
  const { signal, run = runWslProcess } = options;
  const unavailable = (
    reason: WslUnavailableReason,
    distributions: WslDistribution[] = [],
  ): WslDetection => ({ available: false, reason, distributions });
  signal.throwIfAborted();
  if (options.platform !== "win32") return unavailable("wsl_platform_unsupported");
  const root = wslSystemRoot(options);
  if (!root) return unavailable("wsl_unavailable");
  const program = win32.join(root, "System32", "wsl.exe");
  try {
    const status = await run(program, ["--status"], signal);
    const statusFailure = classifyWslFailure(status, { fromStatus: true });
    if (statusFailure || status.code !== 0) {
      if (statusFailure === "wsl_virtualization_unavailable") return unavailable(statusFailure);
      // Verify hardware virtualization before offering "Enable WSL": on machines without nested
      // virtualization (e.g. a VM without VT-x) wsl --status also fails with feature-not-installed.
      if ((await probeVirtualization(root, run, signal)) === "unavailable")
        return unavailable("wsl_virtualization_unavailable");
      return unavailable(statusFailure ?? "wsl_unavailable");
    }
    const probe = await run(
      program,
      ["--system", "--cd", "/", "--exec", "/bin/sh", "-c", "printf pibot-wsl-ready"],
      signal,
      WSL_START_TIMEOUT_MS,
    );
    const distributions = await listDistributions(wslHost(root, run), signal);
    if (probe.code !== 0 || probe.stdout.trim() !== "pibot-wsl-ready") {
      const failure = classifyWslFailure(probe);
      if (
        distributions.length === 0 &&
        (!failure || failure === "wsl_feature_disabled") &&
        lacksDistribution(probe)
      ) {
        // A fresh install right after the restart: Pi Bot brings its own distribution, and turning
        // isolation on still runs the self-test, so only the VM platform has to be there.
        if ((await probeVirtualization(root, run, signal)) === "unavailable")
          return unavailable("wsl_virtualization_unavailable");
        return (await vmPlatform(root, run, signal)) === "ready"
          ? { available: true, status: "wsl_ready", distributions }
          : unavailable("wsl_feature_disabled");
      }
      if (failure) return unavailable(failure, distributions);
      const version = await run(program, ["--version"], signal);
      if (/^\s*[^:\r\n]+:\s*\d+\.\d+/m.test(version.stdout)) {
        if ((await probeVirtualization(root, run, signal)) === "unavailable")
          return unavailable("wsl_virtualization_unavailable", distributions);
        return unavailable("wsl_unavailable", distributions);
      }
      const inboxFailure = await inboxReadiness(root, run, signal);
      if (inboxFailure) return unavailable(inboxFailure, distributions);
    }
    const current = distributions.find((item) => item.default && item.version === 2);
    return { available: true, status: "wsl_ready", distributions, distribution: current?.name };
  } catch {
    signal.throwIfAborted();
    return unavailable("wsl_unavailable");
  }
}

export function createWslDetector(options: WslHostOptions & { run?: WslProcess }) {
  let cached: { result: WslDetection; expires: number } | undefined;
  return async (signal: AbortSignal, refresh = false): Promise<WslDetection> => {
    signal.throwIfAborted();
    if (!refresh && cached && cached.expires > Date.now()) return structuredClone(cached.result);
    const result = await detectWsl({ ...options, signal });
    cached = { result, expires: Date.now() + 30_000 };
    return structuredClone(result);
  };
}
