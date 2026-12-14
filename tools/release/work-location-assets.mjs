import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const targets = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"];
const [mode, release, value, archive, executable] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(release ?? "")) {
  throw new Error("Expected a release version");
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}

const archiveName = (target, digest) => `PiBot-Work-Location-${release}-${target}-${digest}.tar.gz`;

async function archiveEntry(file) {
  const { size } = await stat(file);
  if (size < 1 || size > 256 * 1024 * 1024) throw new Error("Unexpected archive size");
  return { bytes: size, sha256: await digest(file) };
}

if (mode === "record" && targets.includes(value) && archive && executable) {
  const result = {
    release,
    ...await archiveEntry(archive),
    executable: await digest(executable),
  };
  await rename(archive, join(dirname(archive), archiveName(value, result.sha256)));
  await writeFile(join(dirname(archive), value + ".json"), JSON.stringify(result) + "\n");
} else if (mode === "pin" && value) {
  const assets = {};
  for (const target of targets) {
    const entry = JSON.parse(await readFile(join(value, target + ".json"), "utf8"));
    if (!/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error(`Invalid archive digest: ${target}`);
    const file = join(value, archiveName(target, entry.sha256));
    const expected = await archiveEntry(file);
    if (entry.release !== release || entry.bytes !== expected.bytes ||
        entry.sha256 !== expected.sha256 || !/^[a-f0-9]{64}$/.test(entry.executable)) {
      throw new Error(`The archive differs from its recorded digest: ${target}`);
    }
    assets[target] = { ...expected, executable: entry.executable };
  }
  await writeFile(join(value, "work-location-assets.json"), JSON.stringify({ release, assets }, null, 2) + "\n");
} else {
  throw new Error("Use record <version> <target> <archive> <executable> or pin <version> <directory>");
}
