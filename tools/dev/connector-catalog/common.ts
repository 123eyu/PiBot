// Shared paths and the checks every connector-catalog step repeats. The library itself (packages,
// catalog.json, its signature) lives outside the repository; nothing here holds a key.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readZip } from "../../../packages/brain/src/resources/packages/skill-zip.ts";
import { packageMatches } from "../../../packages/plugins/src/brain/catalog/package-check.ts";
import { catalogToolPolicy } from "../../../packages/plugins/src/brain/catalog/policy.ts";
import {
  type ConnectorCatalog,
  type ConnectorCatalogItem,
  ConnectorCatalogSchema,
} from "../../../packages/plugins-contract/src/api/connector-catalog.ts";

export const root = fileURLToPath(new URL("../../../", import.meta.url));
export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export async function readCatalog(directory: string): Promise<ConnectorCatalog | undefined> {
  const raw = await readFile(join(directory, "catalog.json"), "utf8").catch(() => undefined);
  if (raw === undefined) return undefined;
  const written = JSON.parse(raw);
  const catalog = ConnectorCatalogSchema.parse(written);
  // The app leaves out entries it cannot read; a catalog being published may have none of those.
  if (catalog.entries.length !== written.entries.length)
    throw new Error("the catalog has an entry this format refuses");
  return catalog;
}

/** Size, digest and manifest-against-permissions, exactly as the app checks at install time. */
export function checkArchive(data: Buffer, item: ConnectorCatalogItem) {
  if (data.length !== item.bytes) throw new Error(`${item.id}@${item.version}: size mismatch`);
  if (sha256(data) !== item.sha256) throw new Error(`${item.id}@${item.version}: digest mismatch`);
  const files = new Map(
    readZip(data, {
      maxTotal: 128 * 1024 * 1024,
      maxFiles: 200,
      maxFile: 128 * 1024 * 1024,
      skip: () => false,
    }).map((entry) => [entry.path, entry.data]),
  );
  if (!packageMatches(files, item))
    throw new Error(`${item.id}@${item.version}: package does not match its permissions`);
  const writes = new Set(item.permissions.writeTools);
  for (const tool of item.permissions.outwardTools)
    if (!writes.has(tool)) throw new Error(`${item.id}: outward tool ${tool} is not a write tool`);
  for (const tool of item.policy.readOnlyTools)
    if (!item.permissions.readTools.includes(tool))
      throw new Error(`${item.id}: policy read-only tool ${tool} is not a declared read tool`);
  if (!item.family) {
    // Without abilities the person could not turn writing on where the app is set up.
    if (writes.size) throw new Error(`${item.id}: writes, but lists no abilities`);
  } else {
    // Signing in starts turned on, so nothing that reaches other people may count as signing in.
    const outward = catalogToolPolicy(item.policy, [], false).outward;
    for (const tool of item.family.connectTools)
      if (item.permissions.outwardTools.includes(tool) || outward(tool))
        throw new Error(`${item.id}: ${tool} sends or publishes, so it is not a sign-in tool`);
    // A tool in no ability could not be switched on; one in two would be switched by either.
    const placed = [
      ...item.family.connectTools,
      ...item.family.abilities.flatMap((ability) => ability.tools),
    ].sort();
    const declared = [...item.permissions.readTools, ...item.permissions.writeTools].sort();
    if (JSON.stringify(placed) !== JSON.stringify(declared))
      throw new Error(`${item.id}: abilities do not cover its tools exactly once`);
  }
}
