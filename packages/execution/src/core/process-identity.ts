import { execFile } from "node:child_process";
import { readFile, readlink } from "node:fs/promises";
import { basename, win32 } from "node:path";

/** When a process started (ms since the epoch); undefined when the OS does not say. */
export type ProcessStartReader = (pid: number, signal?: AbortSignal) => Promise<number | undefined>;

const READ_TIMEOUT_MS = 5_000;
/** A cold PowerShell on a busy Windows machine takes 10–20 s. */
const WINDOWS_READ_TIMEOUT_MS = 30_000;
/**
 * A claim is written right after its process started. The margin covers one-second start times,
 * coarse file times, a file server's clock and small clock corrections in between.
 */
const CLAIM_SLACK_MS = 60_000;
/** Linux reports start times in USER_HZ, which is 100 on every supported architecture. */
const LINUX_TICK_MS = 10;

function output(
  file: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
  signal?: AbortSignal,
) {
  return new Promise<string | undefined>((resolve) => {
    execFile(
      file,
      [...args],
      { env, timeout, maxBuffer: 4096, windowsHide: true, ...(signal ? { signal } : {}) },
      // An unreadable start time is "unknown", which every caller treats as still running.
      (error, stdout) => resolve(error ? undefined : stdout.trim()),
    );
  });
}

const readDarwin: ProcessStartReader = async (pid, signal) => {
  const text = await output(
    "/bin/ps",
    ["-o", "lstart=", "-p", String(pid)],
    // UTC avoids the repeated hour when daylight saving time ends.
    { LC_ALL: "C", TZ: "UTC" },
    READ_TIMEOUT_MS,
    signal,
  );
  return text ? parsed(Date.parse(`${text} UTC`)) : undefined;
};

const readLinux: ProcessStartReader = async (pid) => {
  try {
    const [stat, system] = await Promise.all([
      readFile(`/proc/${pid}/stat`, "utf8"),
      readFile("/proc/stat", "utf8"),
    ]);
    // The command name may contain spaces and parentheses; fields resume after the last one.
    const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    const boot = Number(/^btime (\d+)$/m.exec(system)?.[1]);
    return parsed(boot * 1000 + ticks * LINUX_TICK_MS);
  } catch {
    // The process ended in between, or /proc is hidden.
    return undefined;
  }
};

const readWindows: ProcessStartReader = async (pid, signal) => {
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root || !win32.isAbsolute(root)) return undefined;
  const text = await output(
    win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsProcessStartScript(pid)],
    process.env,
    WINDOWS_READ_TIMEOUT_MS,
    signal,
  );
  return text ? parsed(Number(text)) : undefined;
};

/** Prints the start time in ms since the epoch. WMI also answers for other users' processes. */
export function windowsProcessStartScript(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("process_id_invalid");
  return [
    "$ErrorActionPreference = 'Stop'",
    `$proc = [Management.ManagementObject]::new("root\\cimv2:Win32_Process.Handle='${pid}'")`,
    "$proc.Get()",
    "$created = [Management.ManagementDateTimeConverter]::ToDateTime([string]$proc['CreationDate'])",
    "[string][DateTimeOffset]::new($created).ToUnixTimeMilliseconds()",
  ].join("\n");
}

const parsed = (value: number) => (Number.isFinite(value) && value > 0 ? value : undefined);

export const readProcessStart: ProcessStartReader = (pid, signal) =>
  process.platform === "win32"
    ? readWindows(pid, signal)
    : process.platform === "linux"
      ? readLinux(pid, signal)
      : readDarwin(pid, signal);

/**
 * Linux derives a start time from the current clock, so correcting the clock (a Raspberry Pi has
 * none of its own) moves it. A process running our own program is therefore never ruled out.
 */
async function sameProgram(pid: number) {
  try {
    const path = await readlink(`/proc/${pid}/exe`);
    return basename(path).replace(/ \(deleted\)$/, "") === basename(process.execPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Another user's program is not readable, and a claim's owner ran as this user.
    if (code === "EACCES" || code === "EPERM") return !foreign(pid);
    return true;
  }
}

function foreign(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether the process that wrote an ownership claim is gone. After a crash or a power cut its PID
 * can belong to any other program, so a live PID alone proves nothing: a process that started
 * after the claim was written cannot have written it. Anything unknown counts as still running.
 */
export async function claimOwnerGone(
  pid: number,
  claimedAtMs: number,
  options: { read?: ProcessStartReader; signal?: AbortSignal } = {},
) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return true;
    // EPERM: some process has this PID under another user.
    if (code !== "EPERM") throw error;
  }
  const started = await (options.read ?? readProcessStart)(pid, options.signal);
  if (started === undefined || !(started > claimedAtMs + CLAIM_SLACK_MS)) return false;
  return process.platform !== "linux" || !(await sameProgram(pid));
}
