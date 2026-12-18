// Fast, deterministic offline pre-release check runner (`pnpm prerelease:check`).
//
// Runs copy-quality (English plurals + 300-char release notes), i18n parity, prompt/doc/token
// sync, architecture boundaries, capability & tool-attribute registrations, policy matrix, Biome
// lint, tools/dev typecheck, and dry-run self-checks for the on-demand Android SMS & Chrome
// extension probes. Requires no network, no API keys, no app launch, and no emulator.
//
// Usage:
//   pnpm prerelease:check [--list] [--help]
import { setPriority } from "node:os";
import { parseArgs } from "node:util";
import { pnpm, runStages, type Step } from "./run-steps.ts";

const node = (label: string, ...args: string[]): Step => ({
  label,
  command: process.execPath,
  args,
});

const STAGES: Step[][] = [
  [
    node("copy-quality", "tools/dev/check-copy-quality.ts"),
    node("i18n-keys", "tools/dev/check-i18n-keys.ts"),
    node("prompts-sync", "tools/dev/prompts-gen.ts", "--check"),
    node("agents-sync", "scripts/sync-agent-docs.mjs", "--check"),
    node("theme-tokens", "packages/ui/scripts/generate-tokens.ts", "--check"),
    node("tsconfig-references", "tools/dev/tsconfig-references.ts", "--check"),
  ],
  [
    node("boundaries", "tools/dev/domain-boundaries.ts"),
    node("run-as-node", "tools/dev/run-as-node-check.ts"),
    node("capability-check", "tools/dev/capability-check.ts"),
    node("tool-attributes", "tools/dev/tool-attributes.ts"),
    node("builtin-pack", "tools/dev/builtin-pack.ts", "check"),
    node("builtin-tools", "tools/dev/builtin-tool-names.ts"),
  ],
  [
    node(
      "policy-matrix",
      "--import",
      "./tools/dev/ts-hooks.mjs",
      "tools/dev/policy-matrix/matrix.ts",
    ),
    pnpm("biome", "exec", "biome", "check", "."),
    pnpm("tools-lint", "exec", "biome", "check", "--config-path", "tools/biome.json", "tools"),
    pnpm("tools-types", "exec", "tsc", "--noEmit", "-p", "tools/dev/tsconfig.json"),
    node("android-sms-dry-run", "tools/dev/android-sms-smoke.ts", "--dry-run"),
    node("chrome-probe-dry-run", "tools/dev/probe-browser-extension.ts", "--dry-run"),
  ],
];

const { values } = parseArgs({
  options: {
    help: { type: "boolean", short: "h", default: false },
    list: { type: "boolean", default: false },
  },
});

if (values.help) {
  console.log(
    [
      "Usage: pnpm prerelease:check [--list] [--help]",
      "",
      "Runs all offline, deterministic pre-release hygiene, copy-quality, schema, boundary,",
      "policy-matrix, and probe dry-run checks.",
    ].join("\n"),
  );
  process.exit(0);
}

if (values.list) {
  for (let i = 0; i < STAGES.length; i++) {
    const stage = STAGES[i] ?? [];
    console.log(`Stage ${i + 1}: ${stage.map((step) => step.label).join(", ")}`);
  }
  process.exit(0);
}

try {
  setPriority(10);
} catch {
  // Lower scheduling priority is optional and some sandboxes disallow setpriority.
}
// Cap tsc 7 Go worker threads so running prerelease:check alongside other tasks stays responsive.
process.env.GOMAXPROCS ??= "2";

const started = Date.now();
try {
  await runStages(STAGES);
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(`prerelease:check: passed (${STAGES.flat().length} checks in ${seconds}s)`);
} catch (error) {
  console.error(`prerelease:check: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
