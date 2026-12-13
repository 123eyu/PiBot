import { execFile } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";

export interface ExecResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** Runs an executable directly without a shell, respecting timeout and AbortSignal. */
export function execCapture(
  file: string,
  args: readonly string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      [...args],
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        signal: options.signal,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, signal: null, stdout, stderr });
          return;
        }
        const err = error as NodeJS.ErrnoException & {
          code?: number | string | null;
          signal?: NodeJS.Signals | null;
        };
        if (err.name === "AbortError" || options.signal?.aborted) {
          reject(error);
          return;
        }
        if (typeof err.code === "number") {
          resolve({ code: err.code, signal: err.signal ?? null, stdout, stderr });
          return;
        }
        reject(error);
      },
    );
    child.stdin?.end();
  });
}

export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    // Missing or inaccessible candidate path.
    return false;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    // Missing or inaccessible candidate path.
    return false;
  }
}

export async function isExecutableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    if (process.platform !== "win32") await access(path, constants.X_OK);
    return true;
  } catch {
    // Missing or non-executable candidate path.
    return false;
  }
}
