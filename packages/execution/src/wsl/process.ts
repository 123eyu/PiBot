import { execFile } from "node:child_process";
import { win32 } from "node:path";

export interface WslProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  missing?: boolean;
  /** The time limit ended the Windows client; says nothing about the guest's own answer. */
  timedOut?: boolean;
}

export type WslProcess = (
  program: string,
  args: string[],
  signal: AbortSignal,
  timeout?: number,
) => Promise<WslProcessResult>;

function decode(buffer: Buffer): string {
  // WSL writes UTF-16LE on some builds and UTF-8 on others; check BOM as well as NUL bytes
  // so localized non-ASCII UTF-16LE output still decodes cleanly even without ASCII characters.
  const isUtf16Le =
    (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) || buffer.includes(0);
  return buffer.toString(isUtf16Le ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

export const runWslProcess: WslProcess = (program, args, signal, timeout = 15_000) => {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let result: WslProcessResult | undefined;
    const child = execFile(
      program,
      args,
      {
        encoding: "buffer",
        maxBuffer: 64 * 1024,
        timeout,
        windowsHide: true,
        signal,
        env: { ...process.env, WSLENV: "", WSL_UTF8: "1" },
      },
      (error, stdout, stderr) => {
        result = {
          code: error ? (typeof error.code === "number" ? error.code : null) : 0,
          stdout: decode(stdout),
          stderr: decode(stderr),
          missing: error?.code === "ENOENT",
          // An output overflow also kills the client, but carries its own string code.
          timedOut: !!error?.killed && typeof error.code !== "string" && !signal.aborted,
        };
      },
    );
    child.stdin?.end();
    // On abort, execFile can call its callback before the Windows client has exited.
    child.once("close", () => {
      if (signal.aborted) reject(signal.reason);
      else if (result) resolve(result);
      else reject(new Error("wsl_process_failed"));
    });
  });
};

export interface WslHostOptions {
  platform: NodeJS.Platform;
  systemRoot?: string;
}

export function wslSystemRoot(options: WslHostOptions): string | undefined {
  const { platform, systemRoot } = options;
  if (
    platform !== "win32" ||
    !systemRoot ||
    !/^[a-z]:[\\/]/i.test(systemRoot) ||
    /[\p{Cc}\p{Cf}]/u.test(systemRoot) ||
    systemRoot.slice(2).includes(":") ||
    systemRoot.split(/[\\/]/).some((part) => part === "." || part === "..")
  )
    return undefined;
  const normalized = win32.normalize(systemRoot);
  return normalized[0]?.toUpperCase() + normalized.slice(1);
}

export function windowsPowerShell(systemRoot: string) {
  return win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

export function powerShellArgs(script: string) {
  return [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    Buffer.from(
      "$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n" +
        script,
      "utf16le",
    ).toString("base64"),
  ];
}
