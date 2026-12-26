// Add new pinned package versions to a connector catalog directory.
// Usage: connector-catalog:build <PiBot-Connectors dist> [catalog dir] [--min-app 0.3.2]
// --min-app marks only the versions this run adds; everything else in the library stays usable.
// Every package whose bytes changed becomes a new version; nothing is ever replaced, and
// revocations.json in the catalog directory (hand-edited) becomes the catalog's revoked list.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type ConnectorCatalogItem,
  ConnectorCatalogItemSchema,
  ConnectorCatalogSchema,
  type ConnectorRevocation,
  ConnectorRevocationSchema,
} from "../../../packages/plugins-contract/src/api/connector-catalog.ts";
import { checkArchive, readCatalog, root, sha256 } from "./common.ts";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const [value] = args.splice(index, 2).slice(1);
  return value;
};
const minApp = flag("--min-app");
// The first app with this library. It never goes up: that would close the library to older apps.
const FIRST_APP = "0.4.0";
const [source, output = join(root, "connector-catalog")] = args;
if (!source) throw new Error("usage: connector-catalog:build <connectors dist> [catalog dir]");

// The connectors build's claims; each becomes a full entry and is checked by the catalog schema.
type Input = {
  format: 1;
  entries: Array<
    Omit<ConnectorCatalogItem, "version" | "archive" | "sha256" | "bytes"> & {
      package: { file: string; version: string };
    }
  >;
};

const input = JSON.parse(await readFile(join(source, "catalog-entries.json"), "utf8")) as Input;
if (input.format !== 1 || !Array.isArray(input.entries)) throw new Error("unknown catalog-entries");
const previous = await readCatalog(output);
const entries: ConnectorCatalogItem[] = [...(previous?.entries ?? [])];
await mkdir(join(output, "packages"), { recursive: true });
let added = 0;
for (const { package: built, ...entry } of input.entries) {
  const data = await readFile(join(source, built.file));
  const digest = sha256(data);
  const same = entries.filter((item) => item.id === entry.id);
  if (same.some((item) => item.sha256 === digest)) continue;
  const version = Math.max(0, ...same.map((item) => item.version)) + 1;
  const archive = `packages/${entry.id}.v${version}.zip`;
  const written = JSON.parse(
    JSON.stringify({
      ...entry,
      ...(minApp ? { minApp } : {}),
      version,
      archive,
      sha256: digest,
      bytes: data.length,
    }),
  );
  const item = ConnectorCatalogItemSchema.parse(written);
  // The app drops display fields it does not know; here one is a spelling mistake.
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(item)), written))
    throw new Error(`${entry.id}: a field or value the catalog format does not know`);
  checkArchive(data, item);
  await copyFile(join(source, built.file), join(output, archive));
  entries.push(item);
  added++;
}
const revocations = JSON.parse(
  await readFile(join(output, "revocations.json"), "utf8").catch(() => "[]"),
) as Array<Omit<ConnectorRevocation, "sha256">>;
const revoked = revocations.map((item) => {
  const target = entries.find((entry) => entry.id === item.id && entry.version === item.version);
  if (!target) throw new Error(`revocations.json names unknown ${item.id}@${item.version}`);
  const written = { ...item, sha256: target.sha256 };
  // The app drops what it does not know here, so a misspelt field would go unnoticed.
  if (!isDeepStrictEqual(ConnectorRevocationSchema.parse(written), written))
    throw new Error(`revocations.json: ${item.id}@${item.version} has an unknown field`);
  return written;
});
entries.sort((a, b) => a.id.localeCompare(b.id) || a.version - b.version);
const catalog = ConnectorCatalogSchema.parse({
  format: 1,
  generatedAt: new Date().toISOString(),
  minApp: FIRST_APP,
  entries,
  revoked,
});
// Reading a catalog leaves out entries it cannot use; writing one must not.
if (catalog.entries.length !== entries.length) throw new Error("an entry was refused");
await writeFile(join(output, "catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`);
console.log(
  `catalog: ${entries.length} pinned versions (${added} new), ${revoked.length} revoked; sign it next`,
);
