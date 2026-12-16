import { parseArgs } from "node:util";
import type { SupportedPlatform } from "../test-env/types.ts";
import type { AutotestPlan, AutotestReport, ParsedAutotestOptions, WorktreeMode } from "./types.ts";

const PLATFORMS = new Set<SupportedPlatform>(["darwin", "win32", "linux"]);
export const DEFAULT_WATCH_INTERVAL_SEC = 30;
export const MIN_WATCH_INTERVAL_SEC = 5;
export const DEFAULT_REPLAY_TIMEOUT_MS = 15 * 60_000;
export const DEFAULT_BUILD_TIMEOUT_MS = 20 * 60_000;

function parsePositiveInt(raw: string | undefined, flag: string, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${flag} value "${raw}". Expected a positive integer.`);
  }
  return parsed;
}

export function parseAutotestArgs(argv: readonly string[]): ParsedAutotestOptions {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: "boolean", short: "h", default: false },
      base: { type: "string" },
      watch: { type: "boolean", default: false },
      interval: { type: "string" },
      "run-initial": { type: "boolean", default: false },
      "state-file": { type: "string" },
      out: { type: "string" },
      "build-path": { type: "string" },
      build: { type: "string" },
      "skip-build": { type: "boolean", default: false },
      worktree: { type: "boolean", default: false },
      "no-worktree": { type: "boolean", default: false },
      only: { type: "string", multiple: true },
      "keep-screenshots": { type: "boolean", default: false },
      "timeout-ms": { type: "string" },
      "build-timeout-ms": { type: "string" },
      notify: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      platform: { type: "string" },
      json: { type: "boolean", default: false },
      verbose: { type: "boolean", default: false },
    },
  });

  if (values.worktree && values["no-worktree"]) {
    throw new Error("Choose either --worktree or --no-worktree, not both.");
  }

  if (values["build-path"] !== undefined && values.build !== undefined) {
    throw new Error("Pass only one of --build-path or --build.");
  }
  const buildPath = values["build-path"] ?? values.build;
  if (buildPath !== undefined && !buildPath.trim()) {
    throw new Error("--build-path requires a non-empty path.");
  }

  const intervalSec = parsePositiveInt(values.interval, "--interval", DEFAULT_WATCH_INTERVAL_SEC);
  if (values.interval !== undefined && !values.watch) {
    throw new Error("--interval may only be used together with --watch.");
  }
  if (values.watch && intervalSec < MIN_WATCH_INTERVAL_SEC) {
    throw new Error(
      `Invalid --interval value "${intervalSec}". Minimum polling interval is ${MIN_WATCH_INTERVAL_SEC} seconds.`,
    );
  }

  if (values["run-initial"] && !values.watch) {
    throw new Error("--run-initial may only be used together with --watch.");
  }
  if (values["state-file"] !== undefined && !values.watch) {
    throw new Error("--state-file may only be used together with --watch.");
  }
  if (values["state-file"] !== undefined && !values["state-file"].trim()) {
    throw new Error("--state-file requires a non-empty file path.");
  }
  if (values.out !== undefined && !values.out.trim()) {
    throw new Error("--out requires a non-empty directory path.");
  }

  const only = (values.only ?? [])
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (values.only?.length && !only.length) {
    throw new Error("--only requires at least one non-empty replay item id or tag.");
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

  const worktreeMode: WorktreeMode = values.worktree
    ? "always"
    : values["no-worktree"]
      ? "never"
      : "auto";

  return {
    base: values.base,
    watch: values.watch,
    intervalSec,
    runInitial: values["run-initial"],
    stateFile: values["state-file"],
    outDir: values.out,
    buildPath,
    skipBuild: values["skip-build"] || buildPath !== undefined,
    worktreeMode,
    only,
    keepScreenshots: values["keep-screenshots"],
    timeoutMs: parsePositiveInt(values["timeout-ms"], "--timeout-ms", DEFAULT_REPLAY_TIMEOUT_MS),
    buildTimeoutMs: parsePositiveInt(
      values["build-timeout-ms"],
      "--build-timeout-ms",
      DEFAULT_BUILD_TIMEOUT_MS,
    ),
    notify: values.notify,
    dryRun: values["dry-run"],
    json: values.json,
    verbose: values.verbose,
    platformOverride,
    help: values.help,
  };
}

export const HELP_TEXT = `pnpm autotest — Build an isolated Pi Bot test package and run replay acceptance locally

Usage:
  pnpm autotest [--base <branch>] [options]
  pnpm autotest --watch [--base <branch>] [--interval <seconds>] [options]
  pnpm autotest --dry-run [--base <branch>] [--only <tag>] [--json]

Target & Watch Options:
  --base <branch>         Local branch or ref to test (default: current local branch; single-run
                          falls back to HEAD if detached; --watch requires a branch when detached).
  --watch                 Poll the local branch ref for new commits and run sequentially (no git
                          fetch/push, no overlapping runs; if multiple commits land, tests latest).
  --interval <seconds>    Watch polling interval in seconds (default: 30, minimum: 5).
  --run-initial           With --watch: run immediately on startup for the current branch tip.
  --state-file <path>     With --watch: JSON file tracking last tested commit SHA across restarts.

Build & Isolation Options:
  --skip-build            Skip packaging; reuse existing unpacked build or --build-path.
  --build-path <path>     Use a specific build (.app, .dmg, mac-arm64, win-unpacked, linux-unpacked,
                          .AppImage). Alias: --build. Implies --skip-build.
  --worktree              Always build inside a temporary detached git worktree (cleaned on exit).
  --no-worktree           Build in the current checkout; fails if --base != HEAD or tree is dirty.
                          (Default: auto — uses a temporary worktree when --watch, --base != HEAD,
                          or working tree is dirty; never mutates caller's tree or branches.)
  --build-timeout-ms <ms> Timeout for worktree install + packaging build (default: 1200000).

Replay & Report Options:
  --only <tag|id>         Pass through to acceptance:replay --only (repeatable or comma-separated).
  --keep-screenshots      Keep successful replay screenshots as well as failure evidence.
  --timeout-ms <ms>       Overall replay timeout passed to acceptance:replay (default: 900000).
  --out <dir>             Consolidated report folder (single-run) or parent dir (--watch).
                          Default: <tmpdir>/pibot-autotest/reports/<timestamp>-<branch>-<sha>.

Notification & Output Options:
  --notify                Opt-in desktop notification ONLY on failure (macOS osascript, Windows
                          PowerShell toast/balloon, Linux notify-send). Never notifies on pass.
  --dry-run               Inspect branch/worktree/build plan and validate replay catalog without
                          building, mutating git/disk, or launching Electron.
  --platform <os>         With --dry-run: simulate target platform (darwin | win32 | linux).
  --verbose               In --watch mode, also print a summary line when a run passes.
  --json                  Emit machine-readable JSON output (NDJSON per run in --watch mode).
  -h, --help              Show this help.

Examples:
  pnpm autotest --dry-run
  pnpm autotest --base dev/0.3.0 --only routines
  pnpm autotest --skip-build --build-path apps/desktop/dist/mac-arm64 --only smoke
  pnpm autotest --watch --base dev/0.3.0 --interval 60 --notify
  pnpm autotest --watch --base dev/0.3.0 --run-initial --state-file /tmp/pibot-watch.json
`;

export function formatDryRunPlan(plan: AutotestPlan): string {
  const lines = [
    `autotest dry-run (${plan.mode}, ${plan.platform})`,
    `  status:        ${plan.valid ? "VALID" : "INVALID"}`,
    `  branch:        ${plan.target.branch}`,
    `  commit:        ${plan.target.shortSha} (${plan.target.commitSha})${plan.target.commitSubject ? ` — ${plan.target.commitSubject}` : ""}`,
    `  working tree:  ${plan.target.workingTreeDirty ? "dirty" : "clean"} (${plan.target.matchesCurrentHead ? "matches HEAD" : "differs from HEAD"})`,
    `  build:         ${plan.build.skipBuild ? `SKIPPED (${plan.build.buildSource})` : `${plan.build.packageCommand.join(" ")} (timeout ${Math.round(plan.build.buildTimeoutMs / 1000)}s)`}`,
    `  worktree:      ${plan.build.useWorktree ? "temporary detached worktree (removed in finally)" : "current checkout"} — ${plan.build.worktreeReason}`,
    `  test-env:      isolated copy + temp PIBOT_DATA_DIR + 127.0.0.1 CDP + local fake-llm`,
    `  replay:        ${plan.replay.selectedCount}/${plan.replay.totalCatalogCount} items (${plan.replay.catalogValid ? "catalog valid" : "CATALOG INVALID"})${plan.replay.only.length ? ` [--only ${plan.replay.only.join(", ")}]` : ""}`,
    `  report dir:    ${plan.reportDir}`,
    `  notify:        ${plan.notify.enabled ? `failure-only via ${plan.notify.channel}` : "disabled (use --notify for failure-only desktop alerts)"}`,
  ];
  if (plan.watch) {
    lines.push(
      `  watch:         local poll every ${plan.watch.intervalSec}s (runInitial=${plan.watch.runInitial}, state=${plan.watch.stateFile})`,
    );
  }
  if (plan.warnings.length) {
    lines.push("  warnings:");
    for (const warning of plan.warnings) lines.push(`    - ${warning}`);
  }
  if (plan.replay.issues.length) {
    lines.push("  replay catalog issues:");
    for (const issue of plan.replay.issues) {
      lines.push(`    - [${issue.itemId}] ${issue.message}`);
    }
  }
  return lines.join("\n");
}

export function formatSummaryLine(report: AutotestReport): string {
  const seconds = Math.max(0, Math.round(report.durationMs / 1000));
  if (report.status === "passed") {
    const counts = report.replay.summary
      ? `${report.replay.summary.passed}/${report.replay.summary.total}`
      : "ok";
    return `autotest PASS  branch=${report.branch} commit=${report.shortSha} replay=${counts} (${seconds}s) report=${report.reportDir}`;
  }
  const stage = report.failedStage ?? "unknown";
  const counts = report.replay.summary
    ? ` passed=${report.replay.summary.passed}/${report.replay.summary.total} failed=${report.replay.summary.failed}`
    : "";
  const reason = report.failureReason ? ` — ${report.failureReason}` : "";
  return `autotest FAIL  branch=${report.branch} commit=${report.shortSha} stage=${stage}${counts} (${seconds}s) report=${report.reportDir}${reason}`;
}
