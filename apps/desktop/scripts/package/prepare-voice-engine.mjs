import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** sherpa-onnx's per-target package names (Windows is "win", not "win32"). */
const PACKAGES = {
  "darwin-arm64": "sherpa-onnx-darwin-arm64",
  "darwin-x64": "sherpa-onnx-darwin-x64",
  "win32-x64": "sherpa-onnx-win-x64",
  "win32-arm64": "sherpa-onnx-win-arm64",
  "linux-x64": "sherpa-onnx-linux-x64",
  "linux-arm64": "sherpa-onnx-linux-arm64",
};

/**
 * On-device speech recognition for voice input: the target's sherpa-onnx addon and the ONNX
 * Runtime it links, copied into Resources/voice-engine before signing, so they are signed (and
 * notarized) with the app. voice-worker.js loads them by path; the JavaScript wrapper and the
 * other targets' 30-40 MB packages never ship. The addon finds its libraries beside itself
 * (@loader_path, $ORIGIN, the DLL's folder). Every file is pinned by size and SHA-256 per target
 * in voice-engine.json (as uv is, ADR-0065) on top of the lockfile's integrity check; notices are
 * in resources/licenses/voice-engine.md. Voice input is part of every build, so a missing or
 * different file fails packaging.
 *
 * @param {string} desktop
 * @param {string} platform electronPlatformName
 * @param {string} arch
 * @param {string} key electron-builder's platform configuration key (mac / win / linux)
 */
export async function prepareVoiceEngine(desktop, platform, arch, key) {
  const target = `${platform}-${arch}`;
  const output = join(desktop, "out/native-resources", `${key}-${arch}`, "voice-engine");
  await rm(output, { recursive: true, force: true });
  const manifest = JSON.parse(
    await readFile(new URL("./voice-engine.json", import.meta.url), "utf8"),
  );
  const pins = manifest.targets[target];
  const name = PACKAGES[target];
  if (!pins || !name) throw new Error(`No pinned voice engine for ${target}`);
  const node = createRequire(
    createRequire(join(desktop, "package.json")).resolve("sherpa-onnx-node/package.json"),
  );
  let source;
  try {
    source = dirname(node.resolve(`${name}/package.json`));
  } catch (cause) {
    throw new Error(
      `Missing ${name} (${manifest.package}); install optional dependencies for the target platform before packaging`,
      { cause },
    );
  }
  await mkdir(output, { recursive: true });
  for (const [file, pin] of Object.entries(pins)) {
    const bytes = await readFile(join(source, file));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== pin.size || sha256 !== pin.sha256)
      throw new Error(
        `${name}/${file}: size ${bytes.byteLength}, sha256 ${sha256}; voice-engine.json pins size ${pin.size}, sha256 ${pin.sha256}`,
      );
    await writeFile(join(output, file), bytes, { mode: 0o755 });
  }
}
