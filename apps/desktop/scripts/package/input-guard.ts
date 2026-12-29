import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PackageArch, PackageMode } from "./package-options.ts";
import { verifyTargetBinary } from "./verify-target-binary.ts";

/**
 * The optional native engine (input guard and realtime capture, ADR-0092). Official builds take a
 * prebuilt module pinned below by size and SHA-256, the same way uv is pinned (ADR-0065); the
 * bytes come from private storage, never from this repository. Community builds have none and run
 * on the built-in paths.
 *
 * Where the bytes are read from: `PIBOT_INPUT_GUARD_DIR` (a folder holding `<platform>-<arch>/`),
 * else `.cache/pibot-input-guard/<commit>/` at the workspace root, which the release tooling fills.
 * `PIBOT_INPUT_GUARD=none` packages without it on purpose, release builds included.
 */
interface PinnedFile {
  size: number;
  sha256: string;
}
interface InputGuardManifest {
  /** Source commit the binaries were built from; recorded for the release notes and support. */
  commit: string;
  /** Per-target source during a staggered rollout. Other builds keep the existing pins. */
  targets: Partial<Record<string, { commit?: string; module: PinnedFile; notices: PinnedFile }>>;
}

/** Where the packaged app looks for it (computer-host.ts `inputGuardModule`). */
export const INPUT_GUARD_RESOURCE = join("native", "input-guard.node");
/** Licences of the Rust crates linked into the module, shipped next to the other notices. */
export const INPUT_GUARD_NOTICES = join("licenses", "input-guard.md");

const manifestUrl = new URL("./input-guard.json", import.meta.url);

export async function inputGuardManifest(): Promise<InputGuardManifest> {
  return JSON.parse(await readFile(manifestUrl, "utf8")) as InputGuardManifest;
}

export function inputGuardSourceDir(workspace: string, commit: string) {
  const override = process.env.PIBOT_INPUT_GUARD_DIR?.trim();
  return override || join(workspace, ".cache", "pibot-input-guard", commit);
}

async function pinned(file: string, pin: PinnedFile) {
  const bytes = await readFile(file);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (bytes.byteLength !== pin.size || sha256 !== pin.sha256)
    throw new Error(
      `${file}: size ${bytes.byteLength}, sha256 ${sha256}; the manifest pins size ${pin.size}, sha256 ${pin.sha256}`,
    );
}

/**
 * Copies the pinned module into the unpacked app's Resources before signing, so it is signed and
 * notarized with the app and loaded from inside the signed bundle only. Returns whether it shipped.
 *
 * A release build without a verified module fails unless `PIBOT_INPUT_GUARD=none` says so: an
 * official release that silently lost the engine would hand every user the slower fallback. Test
 * builds warn and continue, since the app works without it.
 */
export async function installInputGuard(options: {
  workspace: string;
  resources: string;
  platform: "darwin" | "win32" | "linux";
  arch: PackageArch;
  mode: PackageMode;
}): Promise<boolean> {
  const { workspace, resources, platform, arch, mode } = options;
  if (process.env.PIBOT_INPUT_GUARD === "none") {
    console.info("PIBOT_INPUT_GUARD=none: packaging without the native input engine.");
    return false;
  }
  const manifest = await inputGuardManifest();
  const key = `${platform}-${arch}`;
  const pin = manifest.targets[key];
  const commit = pin?.commit ?? manifest.commit;
  const source = join(inputGuardSourceDir(workspace, commit), key);
  const module = join(source, "skydive.node");
  const notices = join(source, "NOTICES.md");
  try {
    if (!pin) throw new Error(`the manifest pins no module for ${key}`);
    if (!existsSync(module) || !existsSync(notices))
      throw new Error(
        `${source} lacks skydive.node or NOTICES.md (fetch the pinned build, or run the release tooling's input-guard build)`,
      );
    await pinned(module, pin.module);
    await pinned(notices, pin.notices);
    verifyTargetBinary(module, platform, arch);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (mode === "release")
      throw new Error(
        `Native input engine for ${key}: ${reason}. Set PIBOT_INPUT_GUARD=none to release without it.`,
      );
    console.warn(`Packaging ${key} without the native input engine: ${reason}`);
    return false;
  }
  const target = join(resources, INPUT_GUARD_RESOURCE);
  await mkdir(join(resources, "native"), { recursive: true });
  await copyFile(module, target);
  await mkdir(join(resources, "licenses"), { recursive: true });
  await copyFile(notices, join(resources, INPUT_GUARD_NOTICES));
  console.info(`Bundled the native input engine ${key} (${commit.slice(0, 12)}).`);
  return true;
}

/**
 * Package check: the module, when present, must match the target and carry its notices; a release
 * must have it unless `PIBOT_INPUT_GUARD=none`.
 */
export function verifyInputGuard(
  resources: string,
  platform: "darwin" | "win32" | "linux",
  arch: PackageArch,
  mode: PackageMode,
): string | undefined {
  const module = join(resources, INPUT_GUARD_RESOURCE);
  if (!existsSync(module)) {
    if (mode === "release" && process.env.PIBOT_INPUT_GUARD !== "none")
      throw new Error(`Release package lacks ${INPUT_GUARD_RESOURCE}`);
    return undefined;
  }
  verifyTargetBinary(module, platform, arch);
  if (!existsSync(join(resources, INPUT_GUARD_NOTICES)))
    throw new Error(`Missing ${INPUT_GUARD_NOTICES} next to the native input engine`);
  return module;
}
