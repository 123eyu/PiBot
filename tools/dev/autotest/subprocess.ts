import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const MAX_TAIL_CHARS = 4096;
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
const KILL_GRACE_MS = 12_000;

export interface LoggedProcessResult {
  code: number;
  aborted: boolean;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  tail: string;
}

export function resolvePnpmInvocation(args: readonly string[]): {
  command: string;
  args: string[];
} {
  // Mirror tools/dev/process.ts: pnpm 12 is a native binary, whereas older JS entries run via node.
  const entry = process.env.npm_execpath;
  if (!entry) return { command: "pnpm", args: [...args] };
  if (!/\.[cm]?js$/i.test(entry)) return { command: entry, args: [...args] };
  return { command: process.execPath, args: [entry, ...args] };
}

function appendTail(current: string, chunk: string): string {
  const combined = current + chunk;
  if (combined.length <= MAX_TAIL_CHARS) return combined;
  return combined.slice(combined.length - MAX_TAIL_CHARS);
}

function forceKillProcessTree(pid: number): void {
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.unref();
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Process group may already have exited; attempt direct PID kill as fallback.
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
}

export async function runLoggedProcess(input: {
  command: string;
  args: readonly string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  logFile: string;
  timeoutMs: number;
  signal: AbortSignal;
  captureStdout?: boolean;
}): Promise<LoggedProcessResult> {
  await mkdir(dirname(input.logFile), { recursive: true, mode: 0o700 });
  const started = performance.now();
  const logStream = createWriteStream(input.logFile, { flags: "w", mode: 0o600 });

  const timeoutController = new AbortController();
  let timedOut = false;
  let aborted = false;
  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    timeoutController.abort(new Error(`Timed out after ${input.timeoutMs}ms`));
  }, input.timeoutMs);
  timeoutHandle.unref();

  const combinedSignal = AbortSignal.any([input.signal, timeoutController.signal]);

  return new Promise<LoggedProcessResult>((resolveRun, rejectRun) => {
    // Detach on POSIX so escalated SIGKILL can reap the child's entire process group on abort.
    const child = spawn(input.command, [...input.args], {
      cwd: input.cwd,
      env: input.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let tail = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const handleData = (streamName: "stdout" | "stderr", chunk: Buffer) => {
      logStream.write(chunk);
      const text = chunk.toString("utf8");
      tail = appendTail(tail, text);
      if (streamName === "stdout" && input.captureStdout && stdoutBytes < MAX_CAPTURE_BYTES) {
        const remaining = MAX_CAPTURE_BYTES - stdoutBytes;
        const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => handleData("stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => handleData("stderr", chunk));

    const terminateChild = () => {
      aborted = true;
      if (!child.pid) return;
      // Send SIGTERM to the direct child first so acceptance:replay can run its own test-env cleanup.
      try {
        child.kill("SIGTERM");
      } catch {
        // Child may already have exited.
      }
      const pid = child.pid;
      killTimer = setTimeout(() => {
        forceKillProcessTree(pid);
      }, KILL_GRACE_MS);
      killTimer.unref();
    };

    if (combinedSignal.aborted) {
      terminateChild();
    } else {
      combinedSignal.addEventListener("abort", terminateChild, { once: true });
    }

    const cleanup = () => {
      clearTimeout(timeoutHandle);
      if (killTimer) clearTimeout(killTimer);
      combinedSignal.removeEventListener("abort", terminateChild);
    };

    const finalizeStream = (done: () => void) => {
      logStream.end(() => done());
    };

    child.once("error", (error) => {
      cleanup();
      finalizeStream(() => rejectRun(error));
    });

    child.once("close", (code) => {
      cleanup();
      const durationMs = Math.round(performance.now() - started);
      finalizeStream(() => {
        resolveRun({
          code: code ?? (aborted ? 130 : 1),
          aborted,
          timedOut,
          durationMs,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          tail: tail.trim(),
        });
      });
    });
  });
}
