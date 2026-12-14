// Typechecks tool projects that only exist with the private development repository checked out;
// a public checkout skips them instead of failing on a missing tsconfig.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// typescript's exports map hides bin/tsc; locate it from the package's main entry instead.
const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript")), "..", "bin", "tsc");
// The independently versioned Jev tools are public, unlike the other eval suites.
// Check their project as part of the full tools pass even in public checkouts.
const configs = new Set([...process.argv.slice(2), "tools/jev-eval/tsconfig.json"]);
for (const config of configs) {
  if (!existsSync(config)) continue;
  const result = spawnSync(process.execPath, [tsc, "--noEmit", "-p", config], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
