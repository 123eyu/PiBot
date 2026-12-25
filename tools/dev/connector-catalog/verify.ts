// Verify a catalog directory before publishing: signature, schema, every pinned package.
// Usage: connector-catalog:verify <dir> [--release]
// --release accepts only the compiled-in release keys, exactly as a packaged app does, so a catalog
// signed only with the staging key fails here.
import { verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CONNECTOR_CATALOG_RELEASE_KEYS,
  CONNECTOR_CATALOG_TEST_KEYS,
} from "../../../packages/plugins-contract/src/api/connector-catalog.ts";
import { checkArchive, readCatalog } from "./common.ts";

export async function verifyCatalog(directory: string, release: boolean) {
  const keys = release
    ? CONNECTOR_CATALOG_RELEASE_KEYS
    : [...CONNECTOR_CATALOG_RELEASE_KEYS, ...CONNECTOR_CATALOG_TEST_KEYS];
  if (!keys.length)
    throw new Error("no release key is compiled in yet (CONNECTOR_CATALOG_RELEASE_KEYS)");
  const raw = await readFile(join(directory, "catalog.json"));
  const signature = await readFile(join(directory, "catalog.json.sig"));
  if (!keys.some((key) => verify(null, raw, key, signature)))
    throw new Error(
      release ? "catalog is not signed with a release key" : "catalog signature invalid",
    );
  const catalog = await readCatalog(directory);
  if (!catalog) throw new Error("catalog.json missing");
  for (const item of catalog.entries)
    checkArchive(await readFile(join(directory, item.archive)), item);
  return catalog;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const directory = process.argv[2] ?? "connector-catalog";
  const catalog = await verifyCatalog(directory, process.argv.includes("--release"));
  console.log(
    `verified ${catalog.entries.length} pinned versions, ${catalog.revoked.length} revoked`,
  );
}
