import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import type { Readable, Writable } from "node:stream";
import type { ChromiumInstall } from "./chromium-find.ts";

/** Why a launched browser stopped before it answered, in words the status line can explain. */
export type ChromiumLaunchFailure =
  /** Chromium's own sandbox cannot start here (no user namespaces, no setuid helper). */
  | "chromium_sandbox_unavailable"
  /** Running as root: Chromium refuses to keep its sandbox on. */
  | "chromium_root_needs_no_sandbox"
  /** Missing shared libraries or a binary for another CPU. */
  | "chromium_libraries_missing"
  | "chromium_exited";

export class ChromiumLaunchError extends Error {
  constructor(readonly reason: ChromiumLaunchFailure) {
    super(reason);
  }
}

/** The DevTools protocol over the launched browser's own pipe; nothing listens on a port. */
export interface ChromiumProcess {
  send(message: string): void;
  onMessage(listener: (message: string) => void): () => void;
  /** Resolves once the process is gone (crash, close or stop). */
  readonly exited: Promise<{ reason?: ChromiumLaunchFailure }>;
  /** Ends the process: after `graceMs` for a clean Browser.close, then a kill. */
  stop(graceMs?: number): Promise<void>;
}

export interface ChromiumLaunchOptions {
  install: ChromiumInstall;
  /** Pi Bot's own per-Bot profile folder; never a system browser profile. */
  userDataDir: string;
  platform: NodeJS.Platform;
  /** HOME and TMPDIR for the browser; it inherits nothing else from this process. */
  home: string;
  tempDir: string;
  /** Extra switches decided by the caller (proxy, languages, user agent). */
  args: readonly string[];
  /** Operator flag only (PIBOT_CHROMIUM_NO_SANDBOX): containers without user namespaces. */
  noSandbox: boolean;
}

const BASE_ARGS = [
  "--remote-debugging-pipe",
  "--no-first-run",
  "--no-default-browser-check",
  // No pings, updates, sync, crash uploads or Safe Browsing lists: nothing leaves without a page.
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-breakpad",
  "--disable-crash-reporter",
  "--disable-domain-reliability",
  "--disable-client-side-phishing-detection",
  "--metrics-recording-only",
  "--disable-default-apps",
  "--disable-extensions",
  "--no-service-autorun",
  "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,InterestFeedContentSuggestions",
  // Keeps saved site data out of the system keyring (no prompts on a desktop session).
  "--password-store=basic",
  "--use-mock-keychain",
  // Sites see an ordinary browser, as with the desktop Bot browser.
  "--disable-blink-features=AutomationControlled",
  "--window-size=1280,800",
  "--mute-audio",
];

function classify(stderr: string): ChromiumLaunchFailure {
  if (/Running as root without --no-sandbox/i.test(stderr)) return "chromium_root_needs_no_sandbox";
  if (/No usable sandbox|sandbox.*(failed|not supported)|setuid sandbox/i.test(stderr))
    return "chromium_sandbox_unavailable";
  if (/error while loading shared libraries|cannot execute binary|Exec format error/i.test(stderr))
    return "chromium_libraries_missing";
  return "chromium_exited";
}

/**
 * Starts a headless Chromium on one profile with the DevTools protocol on fds 3/4. Chromium keeps
 * its own sandbox (unless the operator turned it off for a container); it gets a minimal
 * environment, so no key or token of this process reaches it.
 */
export async function launchChromium(options: ChromiumLaunchOptions): Promise<ChromiumProcess> {
  await mkdir(options.userDataDir, { recursive: true, mode: 0o700 });
  const args = [
    ...(options.install.shell ? [] : ["--headless=new"]),
    ...BASE_ARGS,
    ...(options.platform === "linux" ? ["--disable-dev-shm-usage"] : []),
    ...(options.noSandbox ? ["--no-sandbox"] : []),
    `--user-data-dir=${options.userDataDir}`,
    ...options.args,
    "about:blank",
  ];
  const env: Record<string, string> =
    options.platform === "win32"
      ? { USERPROFILE: options.home, TEMP: options.tempDir, TMP: options.tempDir }
      : { HOME: options.home, TMPDIR: options.tempDir, PATH: "/usr/bin:/bin" };
  const child = spawn(options.install.executable, args, {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
    env,
    windowsHide: true,
  });
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const stderr = child.stdio[2] as Readable;
  // Only the tail is kept, to tell a missing sandbox from missing libraries; it is never logged.
  let tail = "";
  stderr.setEncoding("utf8");
  stderr.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-4096);
  });
  const listeners = new Set<(message: string) => void>();
  let pending: Buffer[] = [];
  output.on("data", (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      pending.push(chunk.subarray(start, end));
      const message = Buffer.concat(pending).toString("utf8");
      pending = [];
      start = end + 1;
      for (const listener of [...listeners]) listener(message);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });
  // A write after the browser went away is reported by `exited`, not as an unhandled error.
  input.on("error", () => {});
  output.on("error", () => {});
  let gone = false;
  const exited = new Promise<{ reason?: ChromiumLaunchFailure }>((resolve) => {
    const done = (code: number | null) => {
      gone = true;
      listeners.clear();
      resolve(code === 0 ? {} : { reason: classify(tail) });
    };
    child.once("error", () => done(1));
    child.once("exit", (code) => done(code));
  });
  return {
    send(message) {
      if (gone) return;
      input.write(message);
      input.write("\0");
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    exited,
    async stop(graceMs = 3000) {
      if (gone) return;
      const timer = setTimeout(() => child.kill(), graceMs);
      const hard = setTimeout(() => child.kill("SIGKILL"), graceMs + 5000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
        clearTimeout(hard);
      }
    },
  };
}
