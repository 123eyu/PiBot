import { createHash } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { withPublicDownload } from "../web/public-download.ts";
import { guestCommand, WslError, type WslHost, type WslRegistration } from "./host.ts";

// Alpine's v3.25 minirootfs entries and SHA-256 values:
// https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/latest-releases.yaml
// https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/aarch64/latest-releases.yaml
const ALPINE_VERSION = "3.25.0";
const ALPINE_ORIGIN = "https://dl-cdn.alpinelinux.org";
const ALPINE_BRANCH = "v3.25";
// https://dl-cdn.alpinelinux.org/alpine/v3.25/main/x86_64/ (also published for aarch64)
const BUBBLEWRAP_PACKAGE = "bubblewrap=0.13.1-r1";
const ALPINE_ASSETS = {
  x64: {
    arch: "x86_64",
    size: 3715252,
    sha256: "2ca566adec81d9e0002c2a50366c3a139236bfc9b5763165fd02809613bab568",
  },
  arm64: {
    arch: "aarch64",
    size: 4043683,
    sha256: "d5b86450b26f7c28fd3a9384615e5b7054d1fb16addcabd8444478598dfb7672",
  },
} as const;

export function wslAlpineRelease(arch: string) {
  const asset = arch === "x64" || arch === "arm64" ? ALPINE_ASSETS[arch] : undefined;
  if (!asset) return undefined;
  return {
    version: ALPINE_VERSION,
    bytes: asset.size,
    sha256: asset.sha256,
    url: `${ALPINE_ORIGIN}/alpine/${ALPINE_BRANCH}/releases/${asset.arch}/alpine-minirootfs-${ALPINE_VERSION}-${asset.arch}.tar.gz`,
  };
}

export async function downloadRootfs(arch: string, archive: string, callerSignal: AbortSignal) {
  const release = wslAlpineRelease(arch);
  if (!release) throw new WslError("wsl_arch_unsupported");
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(120_000)]);
  try {
    await withPublicDownload(
      {
        url: release.url,
        hosts: new Set([new URL(ALPINE_ORIGIN).hostname]),
        method: "GET",
        signal,
      },
      async (response) => {
        if (!response.ok || !response.body) throw new WslError("wsl_download_failed");
        const hash = createHash("sha256");
        let bytes = 0;
        const file = await open(archive, "wx", 0o600);
        try {
          for await (const chunk of response.body) {
            signal.throwIfAborted();
            bytes += chunk.length;
            if (bytes > release.bytes) throw new WslError("wsl_checksum_mismatch");
            hash.update(chunk);
            await file.writeFile(chunk);
          }
          if (bytes !== release.bytes || hash.digest("hex") !== release.sha256)
            throw new WslError("wsl_checksum_mismatch");
        } finally {
          await file.close();
        }
      },
    );
  } catch (error) {
    await rm(archive, { force: true });
    callerSignal.throwIfAborted();
    if (error instanceof WslError) throw error;
    throw new WslError("wsl_download_failed");
  }
}

const WSL_CONF = "[interop]\\nenabled=false\\nappendWindowsPath=false\\n";

export async function managedConfigured(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
) {
  const conf = await guestCommand(host, registration, ["/bin/cat", "/etc/wsl.conf"], signal, {
    root: true,
  });
  if (conf.code !== 0 || conf.stdout !== WSL_CONF.replaceAll("\\n", "\n")) return false;

  const installed = await guestCommand(
    host,
    registration,
    ["/sbin/apk", "info", "-e", BUBBLEWRAP_PACKAGE],
    signal,
    { root: true },
  );
  if (installed.code !== 0) return false;
  const bwrap = await guestCommand(host, registration, ["/usr/bin/bwrap", "--version"], signal);
  return bwrap.code === 0 && bwrap.stdout.trim() === "bubblewrap 0.13.1";
}

export async function configureManaged(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
) {
  const writeConf = await guestCommand(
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
  );
  if (writeConf.code !== 0) throw new WslError("wsl_initialize_failed");

  const apk = await guestCommand(
    host,
    registration,
    [
      "/usr/bin/timeout",
      "-k",
      "5",
      "180",
      "/sbin/apk",
      "--repositories-file",
      "/dev/null",
      "--repository",
      `${ALPINE_ORIGIN}/alpine/${ALPINE_BRANCH}/main`,
      "add",
      "--no-cache",
      BUBBLEWRAP_PACKAGE,
    ],
    signal,
    { root: true, timeout: 190_000 },
  );
  if (apk.code !== 0) throw new WslError("wsl_initialize_failed");

  const terminated = await host.run(host.program, ["--terminate", registration.name], signal);
  if (terminated.code !== 0 || !(await managedConfigured(host, registration, signal)))
    throw new WslError("wsl_initialize_failed");
}
