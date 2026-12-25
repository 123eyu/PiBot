// Publish a verified catalog directory to the library host.
// Usage: connector-catalog:publish <dir> --env staging|production
// Production accepts only a catalog signed with a compiled-in release key (verify --release), and
// only the catalog, its signature and the pinned packages are uploaded, under /v1/.
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyCatalog } from "./verify.ts";

const args = process.argv.slice(2);
const envIndex = args.indexOf("--env");
const environment = envIndex >= 0 ? args[envIndex + 1] : undefined;
const directory = args.find((arg, index) => !arg.startsWith("--") && index !== envIndex + 1);
if (!directory || (environment !== "staging" && environment !== "production"))
  throw new Error("usage: connector-catalog:publish <dir> --env staging|production");

const catalog = await verifyCatalog(directory, environment === "production");
const stage = await mkdtemp(join(tmpdir(), "pibot-connector-catalog-"));
try {
  await mkdir(join(stage, "v1"));
  for (const name of ["catalog.json", "catalog.json.sig"])
    await cp(join(directory, name), join(stage, "v1", name));
  await mkdir(join(stage, "v1", "packages"));
  for (const item of catalog.entries)
    await cp(join(directory, item.archive), join(stage, "v1", item.archive));
  // The catalog changes; a pinned package never does.
  await writeFile(
    join(stage, "_headers"),
    [
      "/v1/catalog.json*",
      "  Cache-Control: no-cache",
      "/v1/packages/*",
      "  Cache-Control: public, max-age=31536000, immutable",
      "",
    ].join("\n"),
  );
  const config = fileURLToPath(new URL("./wrangler.jsonc", import.meta.url));
  const wrangler = process.env.PIBOT_WRANGLER;
  const command = wrangler ?? "npx";
  const prefix = wrangler ? [] : ["--yes", "wrangler@4"];
  const result = spawnSync(
    command,
    [
      ...prefix,
      "deploy",
      "--config",
      config,
      "--assets",
      stage,
      ...(environment === "staging" ? ["--env", "staging"] : []),
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0) throw new Error(`wrangler deploy failed (${result.status})`);
  console.log(`published ${catalog.entries.length} pinned versions to ${environment}`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
