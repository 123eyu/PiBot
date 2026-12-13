import { type ChildProcess, spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { pnpmCommand } from "./process.ts";

const IDLE_TIMEOUT_MS = 20 * 60_000;
const OUTPUT_LIMIT = 16 * 1024 * 1024;
const DIAGNOSTIC_LIMIT = 4096;
const DETAILED_FAILURE =
  /^(?:fatal:|error:|Error:|ERR_PNPM_|FAIL\s|[×✖])|\berror TS\d+\b|\[error\]|\bFAIL\s+\S+\s+\(\d+ms\)/i;

export interface QueueProcessOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export interface QueueResult {
  code: number;
  output: string;
  failure: string;
}

function stopChild(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.once("error", () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export function queueCommand(
  executable: string,
  args: string[],
  { cwd, env, signal }: QueueProcessOptions,
  captureOutput = false,
): Promise<QueueResult> {
  signal?.throwIfAborted();
  const child = spawn(executable, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    let output = "";
    let firstFailure: string | undefined;
    let lastLine: string | undefined;
    let stopReason: string | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(idle);
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
    };
    const stop = (reason: string) => {
      if (stopReason) return;
      stopReason = reason;
      clearTimeout(idle);
      stopChild(child, "SIGTERM");
      // The check-slot supervisor also needs time to stop its own detached workers.
      killTimer = setTimeout(() => stopChild(child, "SIGKILL"), 15_000);
      killTimer.unref();
    };
    const idle = setTimeout(() => stop("No command output for 20 minutes"), IDLE_TIMEOUT_MS);
    const abort = () => stop("Interrupted");
    const inspect = (line: string) => {
      const clean = stripVTControlCharacters(line).trim().slice(0, 700);
      if (!clean) return;
      lastLine = clean;
      if (!firstFailure && DETAILED_FAILURE.test(clean)) firstFailure = clean;
    };
    for (const stream of [child.stdout, child.stderr]) {
      let remainder = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        if (!stopReason) idle.refresh();
        if (captureOutput && stream === child.stdout) {
          if (output.length + chunk.length > OUTPUT_LIMIT) stop("Command output exceeded limit");
          else output += chunk;
          return;
        }
        const lines = (remainder + chunk).split(/[\r\n]/);
        remainder = (lines.pop() ?? "").slice(0, DIAGNOSTIC_LIMIT);
        for (const line of lines) inspect(line);
      });
      stream.on("end", () => inspect(remainder));
    }
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.once("error", (error) => {
      cleanup();
      reject(error);
    });
    child.once("close", (status, stoppedBy) => {
      cleanup();
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const code = stopReason ? 1 : (status ?? 1);
      resolve({
        code,
        output,
        failure: stopReason ?? firstFailure ?? lastLine ?? `Exit ${stoppedBy ?? code}`,
      });
    });
  });
}

export function queuePnpm(args: string[], options: QueueProcessOptions) {
  const [executable, inputs] = pnpmCommand(args);
  return queueCommand(executable, inputs, options);
}
