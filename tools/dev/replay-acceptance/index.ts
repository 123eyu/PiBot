import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fail, projectRoot } from "../process.ts";
import { defaultBuildCandidates } from "../test-env/paths.ts";
import { currentSupportedPlatform } from "../test-env/platforms.ts";
import type { SupportedPlatform } from "../test-env/types.ts";
import { REPLAY_CATALOG, selectCatalogItems, validateCatalogItems } from "./catalog.ts";
import {
  formatCatalogList,
  formatDryRunPlan,
  formatRunSummary,
  HELP_TEXT,
  parseReplayArgs,
} from "./cli.ts";
import { executeReplayRun } from "./runner.ts";
import type { ReplayDryRunPlan } from "./types.ts";

function defaultReportDir(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  // Keep default reports outside tracked repository files so replay runs never pollute git status.
  return join(tmpdir(), "pibot-replay-report", stamp);
}

function resolveDryRunBuildInfo(
  platform: SupportedPlatform,
  explicitBuild: string | undefined,
): { buildSource: string; warnings: string[] } {
  if (explicitBuild) {
    const resolved = resolve(explicitBuild);
    const warnings: string[] = [];
    if (platform === currentSupportedPlatform() && !existsSync(resolved)) {
      warnings.push(`Specified --build path does not exist yet: ${resolved}`);
    }
    return { buildSource: resolved, warnings };
  }
  const candidates = defaultBuildCandidates(platform, projectRoot);
  if (platform === currentSupportedPlatform()) {
    const found = candidates.find((candidate) => existsSync(candidate));
    if (found) return { buildSource: found, warnings: [] };
  }
  return {
    buildSource: `${candidates[0] ?? "(unresolved)"} (not yet packaged)`,
    warnings: [
      `No unpacked build found under apps/desktop/dist for ${platform}; pass --build <path> or run "pnpm app:package" before live replay.`,
    ],
  };
}

async function main(): Promise<void> {
  const options = parseReplayArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP_TEXT);
    return;
  }

  if (options.list) {
    const items = options.only.length
      ? selectCatalogItems(REPLAY_CATALOG, options.only)
      : [...REPLAY_CATALOG];
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            count: items.length,
            only: options.only,
            items: items.map((item) => ({
              id: item.id,
              title: item.title,
              description: item.description,
              tags: item.tags,
              flowKind: item.flow.kind,
              flowPath: item.flow.modulePath,
              args: item.flow.args ?? [],
              scenario: item.scenario,
              fixture: item.fixture,
              interactive: item.interactive ?? false,
            })),
          },
          null,
          2,
        ),
      );
    } else {
      console.log(formatCatalogList(items, options.only));
    }
    return;
  }

  const selected = selectCatalogItems(REPLAY_CATALOG, options.only);
  const outDir = options.outDir ? resolve(options.outDir) : defaultReportDir();

  if (options.dryRun) {
    const platform = options.platformOverride ?? currentSupportedPlatform();
    const { issues, plans } = await validateCatalogItems(selected, projectRoot);
    const { buildSource, warnings } = resolveDryRunBuildInfo(platform, options.buildPath);
    const plan: ReplayDryRunPlan = {
      dryRun: true,
      platform,
      buildSource,
      outDir,
      keepScreenshots: options.keepScreenshots,
      approvalMetrics: options.approvalMetrics,
      only: options.only,
      selectedCount: selected.length,
      totalCatalogCount: REPLAY_CATALOG.length,
      valid: issues.length === 0,
      issues,
      warnings,
      items: plans,
    };
    if (options.json) console.log(JSON.stringify(plan, null, 2));
    else console.log(formatDryRunPlan(plan));
    if (!plan.valid) process.exitCode = 1;
    return;
  }

  const { issues } = await validateCatalogItems(selected, projectRoot);
  if (issues.length) {
    throw new Error(
      `Replay catalog validation failed:\n${issues.map((i) => `  - [${i.itemId}] ${i.message}`).join("\n")}`,
    );
  }

  const controller = new AbortController();
  const onSignal = () => controller.abort(new Error("Interrupted by signal"));
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    const report = await executeReplayRun({
      items: selected,
      only: options.only,
      buildPath: options.buildPath ? resolve(options.buildPath) : undefined,
      outDir,
      keepScreenshots: options.keepScreenshots,
      timeoutMs: options.timeoutMs,
      signal: controller.signal,
      onItemComplete: ({ id, status, durationMs, reason }) => {
        const detail = reason ? ` (${reason})` : "";
        console.error(`[replay] ${id}: ${status} in ${Math.round(durationMs / 1_000)}s${detail}`);
      },
    });
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else console.log(formatRunSummary(report));
    if (report.summary.failed > 0 || report.summary.skipped > 0) {
      process.exitCode = 1;
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

main().catch(fail);
