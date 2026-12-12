import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { unzipInto } from "../git/bundled-git-unzip.ts";
import type { NetworkProxy } from "../web/network-proxy.ts";
import { withPublicDownload } from "../web/public-download.ts";

// Chrome for Testing chrome-headless-shell 159.0.8154.59 (Stable channel, 2026-12-11):
// https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json
// Sizes and digests were computed from the official archives on storage.googleapis.com.
export const HEADLESS_SHELL_VERSION = "159.0.8154.59";
const ASSETS = {
  "linux-x64": [
    "linux64",
    131910365,
    "175781202ddace36fc99c5f7ea3d610bb43a6e0bebe318ac61fd4480b0d3f693",
  ],
  "linux-arm64": [
    "linux-arm64",
    130026028,
    "d5ab64c278bdc6902aa45101a5b35901436e6f1334c4792a5272a1f1976f1359",
  ],
  "darwin-x64": [
    "mac-x64",
    112067380,
    "a4d6ed656087e7465f2a72a59878680497b3b1771c38fa10292b576bd0bc6566",
  ],
  "darwin-arm64": [
    "mac-arm64",
    105776399,
    "ecc6d4de24a3b0319fd1c6b7c284d05c6798ce4649c4b74a7d657fd6ad1b4c3b",
  ],
  "win32-x64": [
    "win64",
    130024795,
    "634e2d077112b1e86f8cdea50aaecd6c47e53c247009fe9c200c54aa281f2ea2",
  ],
} as const;
const HOSTS = new Set(["storage.googleapis.com"]);

export interface HeadlessShellRelease {
  version: string;
  /** Chrome for Testing's platform name (linux64, mac-arm64, …). */
  platform: string;
  bytes: number;
  sha256: string;
  url: string;
  windows: boolean;
}

export class ChromiumDownloadError extends Error {
  constructor(
    readonly reason:
      | "chromium_download_failed"
      | "chromium_checksum_mismatch"
      | "chromium_network_failed"
      | "chromium_unsupported_platform",
  ) {
    super(reason);
  }
}

/** The pinned build for this platform and CPU, or undefined where Google publishes none. */
export function headlessShellRelease(
  platform: NodeJS.Platform,
  arch: string,
): HeadlessShellRelease | undefined {
  const key = `${platform}-${arch}` as keyof typeof ASSETS;
  const asset = ASSETS[key];
  if (!asset) return undefined;
  const [name, bytes, sha256] = asset;
  return {
    version: HEADLESS_SHELL_VERSION,
    platform: name,
    bytes,
    sha256,
    url: `https://storage.googleapis.com/chrome-for-testing-public/${HEADLESS_SHELL_VERSION}/${name}/chrome-headless-shell-${name}.zip`,
    windows: platform === "win32",
  };
}

export function headlessShellRoot(dataDir: string) {
  return join(dataDir, "runtimes", "chrome-headless-shell");
}

export function headlessShellExecutable(dataDir: string, release: HeadlessShellRelease) {
  return join(
    headlessShellRoot(dataDir),
    release.version,
    `chrome-headless-shell-${release.platform}`,
    release.windows ? "chrome-headless-shell.exe" : "chrome-headless-shell",
  );
}

async function privateDir(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory())
    throw new ChromiumDownloadError("chromium_download_failed");
}

let flight: Promise<string> | undefined;

/**
 * Downloads and unpacks the pinned chrome-headless-shell into `<dataDir>/runtimes/…/<version>`.
 * Only after the person agreed (the caller's consent card). The archive must match the pinned
 * size and SHA-256 before anything is unpacked; the copy is built in a private stage folder and
 * renamed into place, so an interrupted download never looks installed. One download at a time.
 */
export function downloadHeadlessShell(options: {
  dataDir: string;
  platform: NodeJS.Platform;
  arch: string;
  proxy?: NetworkProxy;
  signal: AbortSignal;
}): Promise<string> {
  flight ??= install(options).finally(() => {
    flight = undefined;
  });
  return flight;
}

async function install(options: {
  dataDir: string;
  platform: NodeJS.Platform;
  arch: string;
  proxy?: NetworkProxy;
  signal: AbortSignal;
}) {
  const release = headlessShellRelease(options.platform, options.arch);
  if (!release) throw new ChromiumDownloadError("chromium_unsupported_platform");
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(15 * 60_000)]);
  const root = headlessShellRoot(options.dataDir);
  await privateDir(root);
  const target = join(root, release.version);
  const executable = headlessShellExecutable(options.dataDir, release);
  if (await lstat(executable).catch(() => undefined)) return executable;
  const stage = await mkdtemp(join(root, ".download-"));
  try {
    const archive = join(stage, "release.zip");
    const hash = createHash("sha256");
    try {
      await withPublicDownload(
        { url: release.url, hosts: HOSTS, method: "GET", signal, proxy: options.proxy },
        async (response) => {
          if ([407, 502, 503, 504].includes(response.status))
            throw new ChromiumDownloadError("chromium_network_failed");
          if (!response.ok || !response.body)
            throw new ChromiumDownloadError("chromium_download_failed");
          const file = await open(archive, "wx", 0o600);
          try {
            let bytes = 0;
            for await (const chunk of response.body) {
              signal.throwIfAborted();
              bytes += chunk.length;
              if (bytes > release.bytes)
                throw new ChromiumDownloadError("chromium_checksum_mismatch");
              hash.update(chunk);
              await file.writeFile(chunk);
            }
            if (bytes !== release.bytes || hash.digest("hex") !== release.sha256)
              throw new ChromiumDownloadError("chromium_checksum_mismatch");
          } finally {
            await file.close();
          }
        },
      );
    } catch (error) {
      if (error instanceof ChromiumDownloadError) throw error;
      signal.throwIfAborted();
      throw new ChromiumDownloadError("chromium_network_failed");
    }
    const publish = join(stage, release.version);
    await mkdir(publish, { mode: 0o700 });
    try {
      await unzipInto(await readFile(archive), publish, signal, { executableBits: true });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      throw new ChromiumDownloadError("chromium_download_failed");
    }
    await rm(archive, { force: true });
    signal.throwIfAborted();
    // Another instance may have finished meanwhile; its copy is the same verified build.
    await rename(publish, target).catch(async (error: NodeJS.ErrnoException) => {
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code ?? "")) throw error;
    });
    return executable;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
