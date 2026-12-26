/*
 * How short of memory the computer is, where the system says so itself: macOS and Linux. Anywhere
 * else, and when it cannot be read, the answer is "normal" and the voice process keeps its usual
 * idle time.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

export type MemoryPressure = "normal" | "warning" | "critical";

const TIMEOUT_MS = 1_500;

async function darwin(): Promise<MemoryPressure> {
  const { stdout } = await promisify(execFile)(
    "/usr/sbin/sysctl",
    ["-n", "kern.memorystatus_vm_pressure_level"],
    { timeout: TIMEOUT_MS },
  );
  const level = stdout.trim();
  return level === "4" ? "critical" : level === "2" ? "warning" : "normal";
}

/** Share of the last ten seconds in which programs waited for memory; older kernels lack it. */
async function linux(): Promise<MemoryPressure> {
  const text = await readFile("/proc/pressure/memory", "utf8");
  const share = (kind: string) =>
    Number(new RegExp(`^${kind} avg10=([\\d.]+) `, "m").exec(text)?.[1] ?? 0);
  if (share("full") >= 1 || share("some") >= 10) return "critical";
  return share("some") >= 1 ? "warning" : "normal";
}

export async function memoryPressure(): Promise<MemoryPressure> {
  try {
    if (process.platform === "darwin") return await darwin();
    if (process.platform === "linux") return await linux();
  } catch {
    // Not readable here: as if there were enough.
  }
  return "normal";
}
