import { parseArgs } from "node:util";
import type { SupportedPlatform } from "../test-env/types.ts";
import type { ParsedReplayOptions, ReplayDryRunPlan, ReplayItem, ReplayReport } from "./types.ts";

const PLATFORMS = new Set<SupportedPlatform>(["darwin", "win32", "linux"]);

function parsePositiveInt(raw: string | undefined, flag: string, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${flag} value "${raw}". Expected a positive integer.`);
  }
  return parsed;
}

export function parseReplayArgs(argv: readonly string[]): ParsedReplayOptions {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: "boolean", short: "h", default: false },
      only: { type: "string", multiple: true },
      build: { type: "string" },
      list: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      out: { type: "string" },
      "keep-screenshots": { type: "boolean", default: false },
      "approval-metrics": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      platform: { type: "string" },
      "timeout-ms": { type: "string" },
    },
  });

  const only = (values.only ?? [])
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (values.only?.length && !only.length) {
    throw new Error("--only requires at least one non-empty item id or tag.");
  }

  let platformOverride: SupportedPlatform | undefined;
  if (values.platform !== undefined) {
    if (!PLATFORMS.has(values.platform as SupportedPlatform)) {
      throw new Error(
        `Invalid --platform value "${values.platform}". Choose one of: darwin, win32, linux.`,
      );
    }
    if (!values["dry-run"]) {
      throw new Error("--platform may only be used together with --dry-run.");
    }
    platformOverride = values.platform as SupportedPlatform;
  }

  return {
    only,
    buildPath: values.build,
    list: values.list,
    dryRun: values["dry-run"],
    outDir: values.out,
    keepScreenshots: values["keep-screenshots"],
    approvalMetrics: values["approval-metrics"],
    json: values.json,
    platformOverride,
    timeoutMs: parsePositiveInt(values["timeout-ms"], "--timeout-ms", 15 * 60_000),
    help: values.help,
  };
}

export const HELP_TEXT = `pnpm acceptance:replay — Replay saved UI acceptance flows against an isolated test-env + fake-llm

Usage:
  pnpm acceptance:replay [options]
  pnpm acceptance:replay --list [--only <tag>] [--json]
  pnpm acceptance:replay --dry-run [--only <tag>] [--build <path>] [--out <dir>] [--json]

Options:
  --only <tag|id>     Filter by item id or tag (repeatable or comma-separated, e.g. --only routines,noise).
  --build <path>      App build (.app, .dmg, mac-arm64, win-unpacked, linux-unpacked, .AppImage).
  --list              Print catalog items, tags, flows, and fake-llm scenarios without running Electron.
  --dry-run           Validate catalog, flows, fake-llm scenarios, and print execution plan without launching.
  --out <dir>         Report output directory (reports and screenshots).
  --keep-screenshots  Keep successful step screenshots as well as failure evidence.
  --approval-metrics Record approval counts, reason codes and wait times in the JSON report.
  --timeout-ms <ms>   Overall run timeout in milliseconds (default: 900000).
  --platform <os>     With --dry-run: simulate target platform (darwin | win32 | linux).
  --json              Emit machine-readable JSON output.
  -h, --help          Show this help.

Flows that are not in this checkout (maintainer flows) are skipped with one line naming them; asking
for such a flow by id fails.

Examples:
  pnpm acceptance:replay --list
  pnpm acceptance:replay --dry-run --only routines
  pnpm acceptance:replay --only routine-fixes,routine-check-noise --build apps/desktop/dist/mac-arm64
`;

export function formatCatalogList(items: readonly ReplayItem[], only: readonly string[]): string {
  const header = only.length
    ? `Replay acceptance catalog (${items.length} matching: ${only.join(", ")})`
    : `Replay acceptance catalog (${items.length} items)`;
  const lines = [header];
  for (const item of items) {
    const mode = item.interactive ? "manual" : "auto";
    lines.push(
      `  - ${item.id} [${mode}]  tags=${item.tags.join(",")}  scenario=${item.scenario}  fixture=${item.fixture}`,
    );
    lines.push(
      `    flow: ${item.flow.modulePath}${item.flow.args?.length ? ` (${item.flow.args.join(" ")})` : ""}`,
    );
  }
  const allTags = [...new Set(items.flatMap((item) => item.tags))].sort();
  lines.push(`Tags: ${allTags.join(", ")}`);
  return lines.join("\n");
}

export function formatDryRunPlan(plan: ReplayDryRunPlan): string {
  const lines = [
    `acceptance:replay dry-run (${plan.platform})`,
    `  status:        ${plan.valid ? "VALID" : "INVALID"}`,
    `  build source:  ${plan.buildSource}`,
    `  report dir:    ${plan.outDir}`,
    `  selected:      ${plan.selectedCount} / ${plan.totalCatalogCount}${plan.only.length ? ` (--only ${plan.only.join(", ")})` : " (default auto items)"}`,
    "  isolation:     test-env isolated copy + temp PIBOT_DATA_DIR + loopback 127.0.0.1 CDP + local 127.0.0.1 fake-llm",
    `  screenshots:   ${plan.keepScreenshots ? "all steps" : "failure items only"}`,
    "  plan:",
  ];
  for (const [index, item] of plan.items.entries()) {
    const flowMark = item.flowExists ? "ok" : "MISSING";
    const scenarioMark = item.scenarioValid ? "ok" : "INVALID";
    lines.push(
      `    ${index + 1}. ${item.id}  [flow:${flowMark} scenario:${scenarioMark}]  tags=${item.tags.join(",")}  scenario=${item.scenario}  fixture=${item.fixture}`,
    );
  }
  if (plan.warnings.length) {
    lines.push("  warnings:");
    for (const warning of plan.warnings) lines.push(`    - ${warning}`);
  }
  if (plan.issues.length) {
    lines.push("  validation issues:");
    for (const issue of plan.issues) lines.push(`    - [${issue.itemId}] ${issue.message}`);
  }
  return lines.join("\n");
}

export function formatRunSummary(report: ReplayReport): string {
  const lines = [
    `acceptance:replay ${report.summary.failed === 0 ? "PASSED" : "FAILED"} (${report.summary.passed}/${report.summary.total} passed, ${report.summary.failed} failed, ${Math.round(report.durationMs / 1000)}s)`,
  ];
  for (const item of report.items) {
    const tag = item.status === "passed" ? "PASS" : item.status === "skipped" ? "SKIP" : "FAIL";
    const extra = item.reason ? ` — ${item.reason}` : "";
    const shots = item.screenshots.length ? ` (${item.screenshots.length} screenshot(s))` : "";
    lines.push(`  ${tag}  ${item.id} (${item.durationMs}ms)${extra}${shots}`);
  }
  lines.push(`report.json: ${report.outDir}/report.json`);
  lines.push(`report.md:   ${report.outDir}/report.md`);
  return lines.join("\n");
}
