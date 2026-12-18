import { createHash } from "node:crypto";
import { open, rm } from "node:fs/promises";
import type { NetworkProxy } from "../web/network-proxy.ts";
import { withPublicDownload } from "../web/public-download.ts";
import {
  answered,
  guestCommand,
  WSL_START_TIMEOUT_MS,
  WslError,
  type WslHost,
  type WslRegistration,
  wakeGuest,
} from "./host.ts";

// Alpine's v3.25 minirootfs entries and SHA-256 values:
// https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/latest-releases.yaml
// https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/aarch64/latest-releases.yaml
const ALPINE_VERSION = "3.25.0";
const ALPINE_BRANCH = "v3.25";
/**
 * Official CDN first, then well-known China mirrors serving the identical signed release tarball.
 * Every mirror is verified against the exact pinned byte count and SHA-256 below.
 */
export const ALPINE_MIRRORS = [
  "https://dl-cdn.alpinelinux.org",
  "https://mirrors.tuna.tsinghua.edu.cn",
  "https://mirrors.aliyun.com",
  "https://mirrors.ustc.edu.cn",
] as const;

// https://dl-cdn.alpinelinux.org/alpine/v3.25/main/x86_64/ (also published for aarch64)
const BUBBLEWRAP_PACKAGE = "bubblewrap=0.13.1-r1";
const PROXY_PACKAGES = ["socat", "ca-certificates"] as const;
/**
 * What Bots reach for in ordinary work. The minimal image has none of them, so every such command
 * failed with "not found". npm is published in the community repository.
 */
const TOOL_PACKAGES = ["python3", "nodejs", "npm", "git", "curl"] as const;
const TOOL_PROGRAMS = ["python3", "node", "npm", "git", "curl"] as const;
const TOOLS_TIMEOUT_SEC = 240;
const ALPINE_ASSETS = {
  x64: {
    arch: "x86_64",
    size: 3715252,
    /** Download size of every package added below with its dependencies (v3.25 index, 2026-12). */
    packages: 46_985_185,
    sha256: "2ca566adec81d9e0002c2a50366c3a139236bfc9b5763165fd02809613bab568",
  },
  arm64: {
    arch: "aarch64",
    size: 4043683,
    packages: 45_834_757,
    sha256: "d5b86450b26f7c28fd3a9384615e5b7054d1fb16addcabd8444478598dfb7672",
  },
} as const;

/** Abort a slow mirror and try the next one when sustained speed stays below 64 KB/s after 6 s. */
const SLOW_CHECK_MS = 6_000;
const MIN_BYTES_PER_SEC = 64 * 1024;
const IDLE_STALL_MS = 12_000;
const CONNECT_TIMEOUT_MS = 18_000;
const MIRROR_TOTAL_TIMEOUT_MS = 180_000;

export interface WslDownloadProgress {
  phase: "downloading";
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  mirror: string;
}

export function wslAlpineRelease(arch: string) {
  const asset = arch === "x64" || arch === "arm64" ? ALPINE_ASSETS[arch] : undefined;
  if (!asset) return undefined;
  const path = `/alpine/${ALPINE_BRANCH}/releases/${asset.arch}/alpine-minirootfs-${ALPINE_VERSION}-${asset.arch}.tar.gz`;
  return {
    version: ALPINE_VERSION,
    bytes: asset.size,
    /** Everything setup downloads, for the note shown before it starts. */
    setupBytes: asset.size + asset.packages,
    sha256: asset.sha256,
    url: `${ALPINE_MIRRORS[0]}${path}`,
    mirrors: ALPINE_MIRRORS.map((origin) => ({
      origin,
      host: new URL(origin).hostname,
      url: `${origin}${path}`,
    })),
  };
}

async function downloadFromMirror(input: {
  url: string;
  host: string;
  expectedBytes: number;
  expectedSha256: string;
  archive: string;
  callerSignal: AbortSignal;
  proxy?: NetworkProxy;
  allowSlowFallback: boolean;
  onProgress?: (progress: WslDownloadProgress) => void;
}): Promise<void> {
  const attemptAbort = new AbortController();
  const signal = AbortSignal.any([
    input.callerSignal,
    attemptAbort.signal,
    AbortSignal.timeout(MIRROR_TOTAL_TIMEOUT_MS),
  ]);
  const startedAt = Date.now();
  let lastChunkAt = startedAt;
  let bytes = 0;
  let connected = false;
  let lastProgressAt = 0;

  const watchdog = setInterval(() => {
    const now = Date.now();
    if (!connected && now - startedAt >= CONNECT_TIMEOUT_MS) {
      attemptAbort.abort(new Error("connect_timeout"));
      return;
    }
    if (connected && now - lastChunkAt >= IDLE_STALL_MS) {
      attemptAbort.abort(new Error("idle_stall"));
      return;
    }
    if (input.allowSlowFallback && connected && now - startedAt >= SLOW_CHECK_MS) {
      const elapsedSec = (now - startedAt) / 1000;
      if (bytes / elapsedSec < MIN_BYTES_PER_SEC) {
        attemptAbort.abort(new Error("slow_mirror"));
      }
    }
  }, 1_000);

  input.onProgress?.({
    phase: "downloading",
    percent: 0,
    downloadedBytes: 0,
    totalBytes: input.expectedBytes,
    mirror: input.host,
  });

  try {
    await withPublicDownload(
      {
        url: input.url,
        hosts: new Set([input.host]),
        method: "GET",
        signal,
        ...(input.proxy ? { proxy: input.proxy } : {}),
      },
      async (response) => {
        connected = true;
        lastChunkAt = Date.now();
        if (!response.ok || !response.body) throw new WslError("wsl_download_failed");
        const hash = createHash("sha256");
        const file = await open(input.archive, "wx", 0o600);
        try {
          for await (const chunk of response.body) {
            signal.throwIfAborted();
            lastChunkAt = Date.now();
            bytes += chunk.length;
            if (bytes > input.expectedBytes) throw new WslError("wsl_checksum_mismatch");
            hash.update(chunk);
            await file.writeFile(chunk);
            const now = Date.now();
            if (now - lastProgressAt >= 350 || bytes === input.expectedBytes) {
              lastProgressAt = now;
              input.onProgress?.({
                phase: "downloading",
                percent: Math.min(100, Math.round((bytes / input.expectedBytes) * 100)),
                downloadedBytes: bytes,
                totalBytes: input.expectedBytes,
                mirror: input.host,
              });
            }
          }
          if (bytes !== input.expectedBytes || hash.digest("hex") !== input.expectedSha256)
            throw new WslError("wsl_checksum_mismatch");
        } finally {
          await file.close();
        }
      },
    );
  } catch (error) {
    await rm(input.archive, { force: true });
    if (input.callerSignal.aborted) throw new WslError("wsl_cancelled");
    if (error instanceof WslError) throw error;
    throw new WslError("wsl_download_failed");
  } finally {
    clearInterval(watchdog);
  }
}

export async function downloadRootfs(
  arch: string,
  archive: string,
  callerSignal: AbortSignal,
  options?: {
    proxy?: () => NetworkProxy | undefined;
    onProgress?: (progress: WslDownloadProgress) => void;
  },
): Promise<{ origin: string; host: string }> {
  const release = wslAlpineRelease(arch);
  if (!release) throw new WslError("wsl_arch_unsupported");
  const proxy = options?.proxy?.();
  let lastError: WslError = new WslError("wsl_download_failed");

  for (let i = 0; i < release.mirrors.length; i++) {
    const mirror = release.mirrors[i];
    if (!mirror) continue;
    if (callerSignal.aborted) throw new WslError("wsl_cancelled");
    try {
      await downloadFromMirror({
        url: mirror.url,
        host: mirror.host,
        expectedBytes: release.bytes,
        expectedSha256: release.sha256,
        archive,
        callerSignal,
        proxy,
        allowSlowFallback: i < release.mirrors.length - 1,
        onProgress: options?.onProgress,
      });
      return { origin: mirror.origin, host: mirror.host };
    } catch (error) {
      if (callerSignal.aborted) throw new WslError("wsl_cancelled");
      lastError = error instanceof WslError ? error : new WslError("wsl_download_failed");
      // Try the next mirror on download failure, slow stall, or corrupted mirror file.
    }
  }
  throw lastError;
}

const WSL_CONF = "[interop]\\nenabled=false\\nappendWindowsPath=false\\n";

export async function managedConfigured(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
) {
  await wakeGuest(host, registration, signal);
  const run = async (command: string[], options?: { root: true }) =>
    answered(await guestCommand(host, registration, command, signal, options));
  const conf = await run(["/bin/cat", "/etc/wsl.conf"], { root: true });
  if (conf.code !== 0 || conf.stdout !== WSL_CONF.replaceAll("\\n", "\n")) return false;

  const installed = await run(["/sbin/apk", "info", "-e", BUBBLEWRAP_PACKAGE], { root: true });
  if (installed.code !== 0) return false;
  const bwrap = await run(["/usr/bin/bwrap", "--version"]);
  if (bwrap.code !== 0 || bwrap.stdout.trim() !== "bubblewrap 0.13.1") return false;
  if ((await run(["/usr/bin/socat", "-V"])).code !== 0) return false;
  const tools = await run([
    "/bin/sh",
    "-c",
    'for tool in "$@"; do command -v "$tool" >/dev/null || exit 1; done',
    "pibot-wsl",
    ...TOOL_PROGRAMS,
  ]);
  return tools.code === 0;
}

/** Adds packages from the first mirror that delivers them all; signatures are checked by apk. */
async function addPackages(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
  origins: readonly string[],
  input: { repositories: readonly string[]; packages: readonly string[]; timeoutSec: number },
) {
  for (const origin of origins) {
    if (signal.aborted) throw new WslError("wsl_cancelled");
    const apk = await guestCommand(
      host,
      registration,
      [
        "/usr/bin/timeout",
        "-k",
        "5",
        String(input.timeoutSec),
        "/sbin/apk",
        "--repositories-file",
        "/dev/null",
        ...input.repositories.flatMap((name) => [
          "--repository",
          `${origin}/alpine/${ALPINE_BRANCH}/${name}`,
        ]),
        "add",
        "--no-cache",
        ...input.packages,
      ],
      signal,
      { root: true, timeout: (input.timeoutSec + 10) * 1000 },
    );
    if (apk.code === 0) return true;
  }
  if (signal.aborted) throw new WslError("wsl_cancelled");
  return false;
}

export async function configureManaged(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
  preferredOrigin?: string,
) {
  // A retry after a slow restart finds everything in place and must not need the network again.
  if (!(await managedConfigured(host, registration, signal)))
    await installManaged(host, registration, signal, preferredOrigin);

  // The restart is what puts wsl.conf in force, so it also runs when nothing had to be installed.
  const terminated = answered(
    await host.run(host.program, ["--terminate", registration.name], signal, WSL_START_TIMEOUT_MS),
  );
  if (terminated.code !== 0 || !(await managedConfigured(host, registration, signal)))
    throw new WslError("wsl_initialize_failed");
}

async function installManaged(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
  preferredOrigin?: string,
) {
  const writeConf = answered(
    await guestCommand(
      host,
      registration,
      [
        "/bin/sh",
        "-c",
        "umask 022; printf '%b' \"$1\" > /etc/.pibot-wsl.conf && /bin/mv -f /etc/.pibot-wsl.conf /etc/wsl.conf",
        "pibot-wsl",
        WSL_CONF,
      ],
      signal,
      { root: true },
    ),
  );
  if (writeConf.code !== 0) throw new WslError("wsl_initialize_failed");

  const origins = preferredOrigin
    ? [preferredOrigin, ...ALPINE_MIRRORS.filter((origin) => origin !== preferredOrigin)]
    : [...ALPINE_MIRRORS];

  const isolation = await addPackages(host, registration, signal, origins, {
    repositories: ["main"],
    packages: [BUBBLEWRAP_PACKAGE, ...PROXY_PACKAGES],
    timeoutSec: 90,
  });
  // Nearly always the connection, so both downloads say so instead of "choose another distribution".
  if (!isolation) throw new WslError("wsl_tools_failed");
  // A separate step, so a retry after a slow connection keeps what is already here.
  const tools = await addPackages(host, registration, signal, origins, {
    repositories: ["main", "community"],
    packages: TOOL_PACKAGES,
    timeoutSec: TOOLS_TIMEOUT_SEC,
  });
  if (!tools) throw new WslError("wsl_tools_failed");
}
