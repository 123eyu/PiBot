import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { NetworkProxy } from "../web/network-proxy.ts";
import { withPublicDownload } from "../web/public-download.ts";
import {
  collectLocation,
  type LocationEndpoint,
  type LocationHost,
  LocationProcessError,
  locationCommand,
  locationFailure,
} from "./transport.ts";

const target = z.enum(["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"]);
const release = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const bundle = z.strictObject({
  bytes: z
    .number()
    .int()
    .positive()
    .max(256 * 1024 * 1024),
  sha256,
  executable: sha256,
});
const manifestSchema = z.strictObject({
  release: z.string().regex(release),
  assets: z.record(target, bundle),
});
export type LocationAsset = z.infer<typeof bundle> & {
  release: string;
  target: z.infer<typeof target>;
};
const DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

// Each guest command takes only a desktop-generated id, a fixed release and pinned digests.
// Keep the state separate from the binary so restarting or upgrading preserves command receipts.
const guest = [
  "set -eu",
  "umask 077",
  'base="$HOME/.pibot-runner"',
  '[ ! -L "$base" ]',
  'mkdir -p "$base"',
  'base="$base/work-locations"',
  '[ ! -L "$base" ]',
  'mkdir -p "$base"',
  'base="$base/$1"',
  '[ ! -L "$base" ]',
  'mkdir -p "$base"',
  "verified() {",
  '  [ -f "$1" ] && [ ! -L "$1" ] || return 1',
  '  if command -v sha256sum >/dev/null 2>&1; then actual=$(sha256sum "$1")',
  '  else actual=$(shasum -a 256 "$1"); fi',
  `  [ "\${actual%% *}" = "$2" ]`,
  "}",
].join("\n");

const installScript =
  guest +
  "\n" +
  [
    'release="$2"; executable="$3"; archive="$4"',
    'destination="$base/v$release"',
    '[ ! -L "$destination" ]',
    'stage=$(mktemp -d "$base/.install.XXXXXXXX")',
    "trap 'rm -rf \"$stage\"' EXIT",
    "trap 'exit 1' HUP INT TERM",
    'cat > "$stage/archive"',
    'verified "$stage/archive" "$archive"',
    'mkdir "$stage/payload"',
    'tar -xzf "$stage/archive" -C "$stage/payload"',
    'verified "$stage/payload/pibot" "$executable"',
    'chmod 700 "$stage/payload/pibot"',
    // Publish the verified bundle atomically and keep the last activated release for rollback.
    'if ! verified "$destination/pibot" "$executable"; then',
    '  if [ -e "$destination" ]; then mv "$destination" "$stage/damaged"; fi',
    '  mv "$stage/payload" "$destination"',
    "fi",
    'previous=""',
    'if [ -f "$base/current" ] && [ ! -L "$base/current" ]; then read -r previous < "$base/current" || true; fi',
    'printf "%s\\n" "$release" > "$stage/current"',
    'mv "$stage/current" "$base/current"',
    'for old in "$base"/v[0-9]*; do',
    '  [ -d "$old" ] && [ ! -L "$old" ] || continue',
    `  case "\${old##*/}" in *[!0-9.a-z-]*) continue ;; esac`,
    '  if [ "$old" != "$destination" ] && [ "$old" != "$base/v$previous" ]; then rm -rf "$old"; fi',
    "done",
  ].join("\n");

const probe = `${guest}\n[ ! -L "$base/v$2" ] && verified "$base/v$2/pibot" "$3" || exit 42`;
const start =
  probe +
  '\n[ ! -L "$base/state" ]\nbinary="$base/v$2/pibot"; id="$1"; shift 3\nexec "$binary" stdio --location-id "$id" --data-dir "$base/state" "$@"';
const remove = `${guest}\nrm -rf "$base"`;
const shell = (script: string, id: string, ...args: string[]) => [
  "/bin/sh",
  "-c",
  script,
  "pibot-location",
  id,
  ...args,
];

function validateId(id: string) {
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id))
    throw new LocationProcessError("invalid_address");
}

export async function probeLocation(
  host: LocationHost,
  endpoint: LocationEndpoint,
  signal: AbortSignal,
) {
  const checked = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  const result = await collectLocation(
    await locationCommand(host, endpoint, ["uname", "-sm"], "check", checked),
    checked,
  );
  if (result.code !== 0) throw locationFailure(endpoint, result.stderr);
  const match = /^(Linux|Darwin)\s+(x86_64|aarch64|arm64)$/.exec(
    result.output.toString("utf8").trim(),
  );
  if (!match || (endpoint.kind === "wsl" && match[1] !== "Linux"))
    throw new LocationProcessError("unsupported");
  const arch = match[2] === "x86_64" ? "x64" : "arm64";
  return target.parse(`${match[1]?.toLowerCase()}-${arch}`);
}

export class WorkLocationAssets {
  constructor(
    private readonly stateDir: string,
    private readonly resourcesDir: string | undefined,
    private readonly version: string,
    private readonly proxy: (() => NetworkProxy | undefined) | undefined,
  ) {}

  async pinned(platform: z.infer<typeof target>): Promise<LocationAsset> {
    if (!this.resourcesDir) throw new LocationProcessError("asset_unavailable");
    try {
      const path = join(this.resourcesDir, "work-location-assets", "work-location-assets.json");
      if ((await lstat(path)).size > 16 * 1024) throw new Error("invalid_asset_manifest");
      const manifest = manifestSchema.parse(JSON.parse(await readFile(path, "utf8")));
      if (manifest.release.split("-")[0] !== this.version.split("-")[0])
        throw new Error("asset_version_mismatch");
      return { ...manifest.assets[platform], release: manifest.release, target: platform };
    } catch {
      // A development or older desktop build may not carry the new signed release manifest.
      throw new LocationProcessError("asset_unavailable");
    }
  }

  private async verified(path: string, asset: LocationAsset, signal: AbortSignal) {
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isFile() || info.size !== asset.bytes) return false;
    const hash = createHash("sha256");
    for await (const piece of createReadStream(path, { signal })) hash.update(piece);
    return hash.digest("hex") === asset.sha256;
  }

  async archive(asset: LocationAsset, signal: AbortSignal) {
    const cache = join(this.stateDir, "work-location-assets");
    await mkdir(cache, { recursive: true, mode: 0o700 });
    const file = join(cache, `${asset.sha256}.tar.gz`);
    if (await this.verified(file, asset, signal)) return file;
    const stage = await mkdtemp(join(cache, ".fetch-"));
    try {
      const partial = join(stage, "archive");
      const url = `https://github.com/pibotspace/PiBot/releases/download/v${asset.release}/PiBot-Work-Location-${asset.release}-${asset.target}-${asset.sha256}.tar.gz`;
      await withPublicDownload(
        {
          url,
          signal,
          method: "GET",
          hosts: DOWNLOAD_HOSTS,
          workLocationRelease: true,
          proxy: this.proxy?.(),
        },
        async (response) => {
          if (!response.ok || !response.body) throw new LocationProcessError("asset_unavailable");
          const handle = await open(partial, "wx", 0o600);
          try {
            let bytes = 0;
            for await (const chunk of response.body) {
              signal.throwIfAborted();
              bytes += chunk.length;
              if (bytes > asset.bytes) throw new LocationProcessError("asset_unavailable");
              await handle.writeFile(chunk);
            }
          } finally {
            await handle.close();
          }
        },
      );
      if (!(await this.verified(partial, asset, signal)))
        throw new LocationProcessError("asset_unavailable");
      await rename(partial, file);
      return file;
    } catch {
      signal.throwIfAborted();
      throw new LocationProcessError("asset_unavailable");
    } finally {
      await rm(stage, { force: true, recursive: true });
    }
  }
}

export async function ensureLocationInstalled(
  host: LocationHost,
  endpoint: LocationEndpoint,
  id: string,
  asset: LocationAsset,
  assets: WorkLocationAssets,
  signal: AbortSignal,
) {
  validateId(id);
  const status = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const result = await collectLocation(
    await locationCommand(
      host,
      endpoint,
      shell(probe, id, asset.release, asset.executable),
      "check",
      status,
    ),
    status,
  );
  if (result.code === 0) return;
  if (result.code !== 42) throw locationFailure(endpoint, result.stderr);
  const install = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]);
  host.audit({ kind: endpoint.kind, operation: "install", outcome: "started" });
  let bundle: string;
  try {
    bundle = await assets.archive(asset, install);
  } catch (error) {
    host.audit({
      kind: endpoint.kind,
      operation: "install",
      outcome: install.aborted ? "cancelled" : "failed",
    });
    throw error;
  }
  host.audit({ kind: endpoint.kind, operation: "install", outcome: "completed" });
  const uploaded = await collectLocation(
    await locationCommand(
      host,
      endpoint,
      shell(installScript, id, asset.release, asset.executable, asset.sha256),
      "install",
      install,
    ),
    install,
    createReadStream(bundle, { signal: install }),
  );
  if (uploaded.code !== 0)
    throw uploaded.code === 255
      ? locationFailure(endpoint, uploaded.stderr)
      : new LocationProcessError("install_failed");
}

export function connectLocation(
  host: LocationHost,
  endpoint: LocationEndpoint,
  id: string,
  asset: LocationAsset,
  signal: AbortSignal,
  protectedRoots: readonly string[] = [],
) {
  validateId(id);
  return locationCommand(
    host,
    endpoint,
    shell(start, id, asset.release, asset.executable, ...protectedRoots),
    "connect",
    signal,
  );
}

export async function removeLocationInstall(
  host: LocationHost,
  endpoint: LocationEndpoint,
  id: string,
  signal: AbortSignal,
) {
  validateId(id);
  const time = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const result = await collectLocation(
    await locationCommand(host, endpoint, shell(remove, id), "remove", time),
    time,
  );
  if (result.code !== 0) throw locationFailure(endpoint, result.stderr);
}
