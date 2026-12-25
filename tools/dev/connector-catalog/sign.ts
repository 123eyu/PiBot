// Sign the exact catalog bytes; the private key comes only from the environment, never the repo.
import { sign } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const directory = process.argv[2] ?? "connector-catalog";
const keyPath = process.env.PIBOT_CONNECTOR_CATALOG_KEY;
if (!keyPath)
  throw new Error("PIBOT_CONNECTOR_CATALOG_KEY (path to the Ed25519 private key) is required");
const catalog = await readFile(join(directory, "catalog.json"));
await writeFile(join(directory, "catalog.json.sig"), sign(null, catalog, await readFile(keyPath)));
console.log("signed catalog.json");
