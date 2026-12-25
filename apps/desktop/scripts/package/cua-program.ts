import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PackageArch, PackageMode } from "./package-options.ts";
import { verifyTargetBinary } from "./verify-target-binary.ts";

/**
 * The window driver with Pi Bot's own changes (cua-driver/README.md): the same version as the
 * official one, plus the commits of Pi Bot's public fork. On a Mac it is a program of its own, on
 * Linux the library that the SDK loads into Pi Bot's process. The manifest pins one file per target;
 * a target without an entry always gets the official file.
 *
 * Where the file is read from: `PIBOT_CUA_DRIVER_DIR` (a folder holding `<platform>-<arch>/`),
 * else `.cache/pibot-cua-driver/<source commit>/` at the workspace root, like the native input engine.
 * `PIBOT_CUA_DRIVER=official` packages the official file on purpose, release builds included.
 */
interface PinnedDriver {
  size: number;
  sha256: string;
  /** Macs only, of the sections alone (`machCodeSha256`): unlike `sha256` it survives signing. */
  code?: string;
  /** Optional https address to fetch it from when it is not in the folder; `sha256` still decides. */
  url?: string;
}
interface CuaProgramManifest {
  version: string;
  upstreamCommit: string;
  /** Pi Bot's fork: the upstream commit with Pi Bot's changes on top. */
  source: {
    repository: string;
    commit: string;
    /** The commit is not in the public fork yet: the licence text says so, and no release is built. */
    unpublished?: true;
  };
  /** `null`: this target has to carry Pi Bot's file, but none is pinned yet, so no release is built. */
  targets: Partial<Record<string, PinnedDriver | null>>;
}

const manifestUrl = new URL("./cua-driver/manifest.json", import.meta.url);

export function cuaProgramManifest(): CuaProgramManifest {
  return JSON.parse(readFileSync(manifestUrl, "utf8")) as CuaProgramManifest;
}

const officialOnly = () => process.env.PIBOT_CUA_DRIVER === "official";

export function cuaProgramSourceDir(workspace: string, commit: string) {
  const override = process.env.PIBOT_CUA_DRIVER_DIR?.trim();
  return override || join(workspace, ".cache", "pibot-cua-driver", commit.slice(0, 12));
}

const LC_SEGMENT_64 = 0x19;
/** Section types that take no room in the file: zero-filled, large and thread-local zero-filled. */
const ZERO_FILLED = new Set([0x1, 0xc, 0x12]);

/**
 * SHA-256 of a single-architecture Mach-O file's sections, each with its name. Signing only touches
 * the header and the link-edit data, so the program in a signed app still has the pinned value.
 */
export function machCodeSha256(bytes: Buffer): string {
  if (bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf)
    throw new Error("Expected a single-architecture 64-bit Mach-O file");
  const hash = createHash("sha256");
  let command = 32;
  for (let left = bytes.readUInt32LE(16); left > 0; left--) {
    if (bytes.readUInt32LE(command) === LC_SEGMENT_64) {
      const sections = bytes.readUInt32LE(command + 64);
      for (let index = 0; index < sections; index++) {
        const section = command + 72 + index * 80;
        hash.update(bytes.subarray(section, section + 32));
        if (ZERO_FILLED.has(bytes.readUInt32LE(section + 64) & 0xff)) continue;
        const start = bytes.readUInt32LE(section + 48);
        const end = start + Number(bytes.readBigUInt64LE(section + 40));
        if (end > bytes.length) throw new Error("Truncated Mach-O section");
        hash.update(bytes.subarray(start, end));
      }
    }
    command += bytes.readUInt32LE(command + 4);
  }
  return hash.digest("hex");
}

/** Writes the file only once its hash is right, so a broken download never looks like the program. */
async function download(url: string, file: string, sha256: string) {
  if (!url.startsWith("https://")) throw new Error("the program's download address must be https");
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw new Error("the downloaded program is not the pinned one");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.part`, bytes);
  await rename(`${file}.part`, file);
}

const LIBRARY = "libcua_driver_sdk.so";
/** In a Linux package: outside the archive, where the SDK opens it (packages/computer, loader.ts). */
const libraryIn = (resources: string, arch: PackageArch) =>
  join(
    resources,
    "app.asar.unpacked",
    "node_modules",
    "@trycua",
    `cua-driver-linux-${arch}-gnu`,
    LIBRARY,
  );

/** Puts the pinned program at `destination`; false when the official one has to be used. */
export async function installCuaProgram(options: {
  workspace: string;
  destination: string;
  arch: PackageArch;
  mode: PackageMode;
}): Promise<boolean> {
  return installPinned({ ...options, platform: "darwin", name: "cua-driver" });
}

/** Puts the pinned library in the place of the official one; false when that one has to stay. */
export async function installCuaLibrary(options: {
  workspace: string;
  resources: string;
  arch: PackageArch;
  mode: PackageMode;
}): Promise<boolean> {
  const { workspace, resources, arch, mode } = options;
  const destination = libraryIn(resources, arch);
  if (!existsSync(destination)) throw new Error(`Missing ${destination}`);
  return installPinned({ workspace, destination, arch, mode, platform: "linux", name: LIBRARY });
}

/**
 * A release without its pinned file fails: it would silently lose the changes the app was measured
 * with. Test builds warn, since the app works with the official file too.
 */
async function installPinned(options: {
  workspace: string;
  destination: string;
  platform: "darwin" | "linux";
  name: string;
  arch: PackageArch;
  mode: PackageMode;
}): Promise<boolean> {
  const { workspace, destination, platform, name, arch, mode } = options;
  const manifest = cuaProgramManifest();
  const key = `${platform}-${arch}`;
  const pin = manifest.targets[key];
  if (pin === undefined) return false;
  if (officialOnly()) {
    console.info("PIBOT_CUA_DRIVER=official: packaging the official window driver.");
    return false;
  }
  if (mode === "release" && manifest.source.unpublished)
    throw new Error(
      `Window driver for ${key}: its source commit ${manifest.source.commit} is not published. Publish it and take "unpublished" out of the manifest, or set PIBOT_CUA_DRIVER=official.`,
    );
  const source = join(cuaProgramSourceDir(workspace, manifest.source.commit), key, name);
  try {
    if (!pin) throw new Error("the manifest has no size and hash for it yet");
    if (!existsSync(source) && pin.url) await download(pin.url, source, pin.sha256);
    if (!existsSync(source))
      throw new Error("the pinned file is missing (build it with cua-driver/build.sh)");
    const bytes = await readFile(source);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== pin.size || sha256 !== pin.sha256)
      throw new Error(
        `size ${bytes.byteLength}, sha256 ${sha256}; the manifest pins size ${pin.size}, sha256 ${pin.sha256}`,
      );
    if (platform === "darwin" && machCodeSha256(bytes) !== pin.code)
      throw new Error("its code is not what the manifest pins");
    verifyTargetBinary(source, platform, arch);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (mode === "release")
      throw new Error(
        `Window driver for ${key}: ${reason}. Set PIBOT_CUA_DRIVER=official to release with the official one.`,
      );
    console.warn(`Packaging ${key} with the official window driver: ${reason}`);
    return false;
  }
  await mkdir(dirname(destination), { recursive: true });
  // The packager may have hard-linked the official file: writing into it would change the installed
  // npm package too.
  await rm(destination, { force: true });
  await copyFile(source, destination);
  await chmod(destination, 0o755);
  console.info(
    `Bundled Pi Bot's window driver ${key} (${manifest.version}, source ${manifest.source.commit.slice(0, 12)}).`,
  );
  return true;
}

/** Package check, after signing: which program the app really carries. A release must have the pinned one. */
export function verifyCuaProgram(
  file: string,
  arch: PackageArch,
  mode: PackageMode,
): "patched" | "official" {
  const pin = cuaProgramManifest().targets[`darwin-${arch}`];
  if (pin === undefined || officialOnly()) return "official";
  const bytes = readFileSync(file);
  // The official file holds both architectures.
  const single = bytes.readUInt32LE(0) === 0xfeedfacf;
  return carried(!!pin && single && machCodeSha256(bytes) === pin.code, mode);
}

/** The same for a Linux package, whose files are not signed: the whole file has to be the pinned one. */
export function verifyCuaLibrary(
  resources: string,
  arch: PackageArch,
  mode: PackageMode,
): "patched" | "official" {
  const file = libraryIn(resources, arch);
  verifyTargetBinary(file, "linux", arch);
  const pin = cuaProgramManifest().targets[`linux-${arch}`];
  if (pin === undefined || officialOnly()) return "official";
  const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  return carried(sha256 === pin?.sha256, mode);
}

function carried(pinned: boolean, mode: PackageMode): "patched" | "official" {
  if (!pinned && mode === "release")
    throw new Error("Release package does not carry the pinned window driver");
  return pinned ? "patched" : "official";
}

const NOTICE = join("licenses", "cua-driver.md");
const UNMODIFIED =
  "Pi Bot bundles the following unmodified files to operate apps on this computer.";
/** The shipped licence text describes the official files; these parts change with Pi Bot's file. */
const MAC_NOTICE_CHANGES = [
  [
    UNMODIFIED,
    "Pi Bot bundles the following files to operate apps on this computer. The macOS daemon is built from\nthe 0.71.1 source with Pi Bot's own changes, under the same MIT License; the other files are\nunmodified.",
  ],
  [
    "| `Contents/Resources/cua-driver` 0.71.1 (macOS daemon, re-signed with the application) |",
    "| `Contents/Resources/cua-driver` 0.71.1 with Pi Bot's changes (macOS daemon) |",
  ],
  [
    "https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.71.1 |",
    "{source}: https://github.com/trycua/cua, commit {commit}, with Pi Bot's changes |",
  ],
] as const;
const TABLE = "| Files | License | Source |\n|---|---|---|\n";
const LINUX_NOTICE_CHANGES = [
  [
    UNMODIFIED,
    "Pi Bot bundles the following files to operate apps on this computer. The Linux library is built from\nthe 0.71.1 source with Pi Bot's own changes, under the same MIT License, and takes the place of the\nofficial `libcua_driver_sdk.so`; the other files are unmodified.",
  ],
  [
    TABLE,
    `${TABLE}| \`libcua_driver_sdk.so\` 0.71.1 with Pi Bot's changes (Linux) | MIT | {source}: https://github.com/trycua/cua, commit {commit}, with Pi Bot's changes |\n`,
  ],
] as const;

/** Where the changed source is; a link only once it leads there. */
const sourceOf = ({ repository, commit, unpublished }: CuaProgramManifest["source"]) =>
  unpublished
    ? `Pi Bot's commit ${commit} (test build, this source is not published yet)`
    : `${repository}, commit ${commit}`;

/** Before signing: makes the app's licence text fit the driver it carries. */
export async function fitCuaNotice(
  resources: string,
  platform: "darwin" | "linux",
  arch: PackageArch,
  mode: PackageMode,
) {
  const mac = platform === "darwin";
  const driver = mac
    ? verifyCuaProgram(join(resources, "cua-driver"), arch, mode)
    : verifyCuaLibrary(resources, arch, mode);
  if (driver === "official") return;
  const { upstreamCommit, source } = cuaProgramManifest();
  let text = await readFile(join(resources, NOTICE), "utf8");
  for (const [official, own] of mac ? MAC_NOTICE_CHANGES : LINUX_NOTICE_CHANGES) {
    if (!text.includes(official)) throw new Error(`${NOTICE} no longer contains: ${official}`);
    text = text.replace(
      official,
      own.replace("{commit}", upstreamCommit).replace("{source}", sourceOf(source)),
    );
  }
  await writeFile(join(resources, NOTICE), text);
}

/** Package check: the licence text names our source exactly when the app carries Pi Bot's driver. */
export function verifyCuaNotice(resources: string, program: "patched" | "official") {
  const text = readFileSync(join(resources, NOTICE), "utf8");
  if (text.includes(sourceOf(cuaProgramManifest().source)) !== (program === "patched"))
    throw new Error(`${NOTICE} does not describe the ${program} window driver in this package`);
}

// `node cua-program.ts <file>` prints a new file's entry for the manifest.
if (process.argv[2] && import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const bytes = readFileSync(process.argv[2]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const elf = bytes.subarray(0, 4).toString("hex") === "7f454c46";
  const code = elf ? {} : { code: machCodeSha256(bytes) };
  console.info(JSON.stringify({ size: bytes.length, sha256, ...code }, null, 2));
}
