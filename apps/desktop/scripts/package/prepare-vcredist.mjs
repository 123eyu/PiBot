// Windows builds ship Microsoft Visual C++ Runtime (`vcruntime140.dll`) right next to
// `srt-win.exe` so the Windows native sandbox fallback works out of the box on clean Windows
// installs that have not installed the VC++ Redistributable separately.
//
// PE import-table inspection of both `vendor/srt-win/x64/srt-win.exe` and
// `vendor/srt-win/arm64/srt-win.exe` confirms `VCRUNTIME140.dll` is the ONLY non-system VC++
// runtime DLL imported (neither `vcruntime140_1.dll`, `msvcp140.dll`, nor `concrt140.dll` is
// imported, and both binaries have an empty delay-load import directory).
//
// Source: Official Microsoft Visual Studio 2022 17.14 (`14.44.35211`, CRT `14.44.35112`)
// redistributable VSIX archives from `download.visualstudio.microsoft.com`, permitted for
// app-local deployment under the Microsoft Visual Studio Redistributable license.
// Pinned at build time by both VSIX SHA-256 and extracted DLL SHA-256 — never downloaded at runtime.
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";

export const VCREDIST_VERSION = "14.44.35211";
export const VCREDIST_CRT_VERSION = "14.44.35112";
export const VCREDIST_ASSETS = {
  x64: {
    archive: "Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.vsix",
    url: "https://download.visualstudio.microsoft.com/download/pr/45d3b8dd-bced-4b37-9974-142f748d710c/4aaf54db0bfc9435f7c3660e1a00237a4b556042bfeea64bde44c2e0194e6ee5/Microsoft.VC.14.44.17.14.CRT.Redist.X64.base.vsix",
    archiveSha256: "4aaf54db0bfc9435f7c3660e1a00237a4b556042bfeea64bde44c2e0194e6ee5",
    archiveSize: 3224191,
    entry: "Contents/VC/Redist/MSVC/14.44.35112/x64/Microsoft.VC143.CRT/vcruntime140.dll",
    dllName: "vcruntime140.dll",
    dllSha256: "d5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066",
    dllSize: 124544,
  },
  arm64: {
    archive: "Microsoft.VC.14.44.17.14.CRT.Redist.ARM64.base.vsix",
    url: "https://download.visualstudio.microsoft.com/download/pr/45d3b8dd-bced-4b37-9974-142f748d710c/fc8f37250188509818258582758a3b704810c77b6d25845486d583ea99d9aa1f/Microsoft.VC.14.44.17.14.CRT.Redist.ARM64.base.vsix",
    archiveSha256: "fc8f37250188509818258582758a3b704810c77b6d25845486d583ea99d9aa1f",
    archiveSize: 5046547,
    entry: "Contents/VC/Redist/MSVC/14.44.35112/arm64/Microsoft.VC143.CRT/vcruntime140.dll",
    dllName: "vcruntime140.dll",
    dllSha256: "d8a8513921544569837e400d37cc71302819967ae6defa932266a7ecb41dbaf9",
    dllSize: 199200,
  },
};

const MAX_ARCHIVE = 16 * 1024 * 1024;

export function preparedVcRedistPath(desktop, arch) {
  return join(desktop, "out/native-resources", `win-${arch}`, "srt-win", "vcruntime140.dll");
}

/**
 * Downloads (or reuses from `.cache/pibot-vcredist/`) and verifies Microsoft's pinned VC++
 * redistributable VSIX for one Windows architecture, extracts `vcruntime140.dll`, verifies its
 * SHA-256, and writes it to `out/native-resources/win-<arch>/srt-win/vcruntime140.dll`.
 */
export async function prepareVcRedist(desktop, arch) {
  const asset = VCREDIST_ASSETS[arch];
  if (!asset) throw new Error(`No pinned VC++ redistributable for win-${arch}`);
  const cache = join(desktop, "../../.cache/pibot-vcredist", VCREDIST_VERSION);
  await mkdir(cache, { recursive: true });
  const archivePath = join(cache, asset.archive);
  let bytes;
  let downloaded = false;
  try {
    bytes = await readFile(archivePath);
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
      throw error;
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`VC++ redistributable download failed (${response.status})`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > MAX_ARCHIVE) throw new Error("VC++ redistributable exceeds limit");
    bytes = buffer;
    downloaded = true;
  }
  const actualArchiveSha = createHash("sha256").update(bytes).digest("hex");
  if (bytes.byteLength !== asset.archiveSize || actualArchiveSha !== asset.archiveSha256) {
    await rm(archivePath, { force: true });
    throw new Error(`VC++ redistributable checksum mismatch for win-${arch}`);
  }
  if (downloaded) await writeFile(archivePath, bytes, { mode: 0o600 });

  const entries = unzipSync(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
    filter: (file) => file.name === asset.entry,
  });
  const dll = entries[asset.entry];
  if (!dll) throw new Error(`VC++ redistributable for win-${arch} lacks ${asset.entry}`);
  const actualDllSha = createHash("sha256").update(dll).digest("hex");
  if (dll.byteLength !== asset.dllSize || actualDllSha !== asset.dllSha256) {
    throw new Error(`Extracted vcruntime140.dll checksum mismatch for win-${arch}`);
  }

  const target = preparedVcRedistPath(desktop, arch);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, dll);
  await chmod(target, 0o644);
  console.info(
    JSON.stringify({
      event: "package.vcredist",
      version: VCREDIST_VERSION,
      crtVersion: VCREDIST_CRT_VERSION,
      dll: asset.dllName,
      sha256: actualDllSha,
      size: dll.byteLength,
      target: `win-${arch}`,
    }),
  );
  return target;
}

/**
 * Copies the verified `vcruntime140.dll` next to the unpacked `srt-win.exe` in the packaged
 * Windows application so both elevated UAC calls and staged `srt-sandbox` runs load it app-locally.
 */
export async function installBundledVcRedist(appOutDir, desktop, arch) {
  const source = preparedVcRedistPath(desktop, arch);
  const srtWinDir = join(
    appOutDir,
    "resources",
    "app.asar.unpacked",
    "node_modules",
    "@anthropic-ai",
    "sandbox-runtime",
    "vendor",
    "srt-win",
    arch,
  );
  const dest = join(srtWinDir, "vcruntime140.dll");
  await copyFile(source, dest);
  await chmod(dest, 0o644);
  return dest;
}
