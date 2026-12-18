import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ReplayDryRunPlan, ReplayReport } from "../replay-acceptance/types.ts";
import { defaultBuildCandidates, pathLib, sanitizeEnvName } from "../test-env/paths.ts";
import { execCapture } from "../test-env/platform.ts";
import type { SupportedPlatform } from "../test-env/types.ts";
import { createDetachedWorktree, removeDetachedWorktree } from "./git.ts";
import { describeNotifyChannel, notifyOnFailure } from "./notify/index.ts";
import { resolvePlatformPath, resolveRunReportDir, writeAutotestReport } from "./report.ts";
import { resolvePnpmInvocation, runLoggedProcess } from "./subprocess.ts";
import type {
  AutotestFailedItemSummary,
  AutotestMode,
  AutotestPlan,
  AutotestReport,
  ParsedAutotestOptions,
  TargetRefInfo,
} from "./types.ts";

const PACKAGE_ARGS = ["--filter", "@pibot/desktop", "package", "--dir"] as const;

export function decideWorktreeStrategy(
  options: ParsedAutotestOptions,
  target: TargetRefInfo,
): { useWorktree: boolean; reason: string } {
  if (options.skipBuild) {
    return { useWorktree: false, reason: "build skipped (--skip-build or --build-path)" };
  }
  const matchesHead = target.commitSha === target.currentHeadSha;
  if (options.worktreeMode === "always") {
    return { useWorktree: true, reason: "forced via --worktree" };
  }
  if (options.worktreeMode === "never") {
    if (!matchesHead) {
      throw new Error(
        `Cannot use --no-worktree when target "${target.branch}" (${target.shortSha}) differs from current HEAD (${target.currentHeadSha.slice(0, 8)}). Remove --no-worktree to build in a temporary detached worktree.`,
      );
    }
    if (target.workingTreeDirty) {
      throw new Error(
        "Cannot use --no-worktree with a dirty working tree. Commit/stash changes or remove --no-worktree to build in a temporary detached worktree.",
      );
    }
    return { useWorktree: false, reason: "forced via --no-worktree (clean checkout matches HEAD)" };
  }
  if (options.watch) {
    return {
      useWorktree: true,
      reason: "watch mode uses a temporary detached worktree to avoid touching caller checkout",
    };
  }
  if (!matchesHead) {
    return {
      useWorktree: true,
      reason: `target "${target.branch}" (${target.shortSha}) differs from current HEAD (${target.currentHeadSha.slice(0, 8)})`,
    };
  }
  if (target.workingTreeDirty) {
    return {
      useWorktree: true,
      reason: "current working tree is dirty; isolating build at target commit",
    };
  }
  return { useWorktree: false, reason: "clean checkout matches target commit" };
}

function findExistingBuild(platform: SupportedPlatform, repoDir: string): string | undefined {
  for (const candidate of defaultBuildCandidates(platform, repoDir)) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function resolveRunnerRoot(buildRoot: string, fallbackRoot: string): string {
  const replayEntry = join(buildRoot, "tools", "dev", "replay-acceptance", "index.ts");
  const testEnvEntry = join(buildRoot, "tools", "dev", "test-env", "index.ts");
  if (existsSync(replayEntry) && existsSync(testEnvEntry)) return buildRoot;
  return fallbackRoot;
}

function parseReplayDryRunJson(raw: string): ReplayDryRunPlan {
  const parsed = JSON.parse(raw) as Partial<ReplayDryRunPlan>;
  if (
    parsed.dryRun !== true ||
    typeof parsed.valid !== "boolean" ||
    typeof parsed.selectedCount !== "number" ||
    typeof parsed.totalCatalogCount !== "number" ||
    !Array.isArray(parsed.issues) ||
    !Array.isArray(parsed.warnings)
  ) {
    throw new Error("Invalid JSON output from acceptance:replay --dry-run");
  }
  return parsed as ReplayDryRunPlan;
}

function parseReplayReportJson(raw: string): ReplayReport | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<ReplayReport>;
    if (
      parsed.version !== 1 ||
      !parsed.summary ||
      typeof parsed.summary.total !== "number" ||
      typeof parsed.summary.passed !== "number" ||
      typeof parsed.summary.failed !== "number" ||
      typeof parsed.summary.skipped !== "number" ||
      !Array.isArray(parsed.items)
    ) {
      return undefined;
    }
    return parsed as ReplayReport;
  } catch {
    return undefined;
  }
}

export async function buildDryRunPlan(input: {
  options: ParsedAutotestOptions;
  target: TargetRefInfo;
  platform: SupportedPlatform;
  watchStateFile?: string;
  signal?: AbortSignal;
}): Promise<AutotestPlan> {
  const { options, target, platform } = input;
  const mode: AutotestMode = options.watch ? "watch" : "single";
  const worktree = decideWorktreeStrategy(options, target);
  const reportDir = resolveRunReportDir({
    outDir: options.outDir,
    platform,
    mode,
    branch: target.branch,
    shortSha: target.shortSha,
  });

  const replayEntry = join(target.repoRoot, "tools", "dev", "replay-acceptance", "index.ts");
  const replayArgs = [
    replayEntry,
    "--dry-run",
    "--json",
    "--platform",
    platform,
    "--timeout-ms",
    String(options.timeoutMs),
    ...(options.buildPath ? ["--build", resolvePlatformPath(platform, options.buildPath)] : []),
    ...options.only.flatMap((tag) => ["--only", tag]),
  ];
  const dryRes = await execCapture(process.execPath, replayArgs, {
    cwd: target.repoRoot,
    timeoutMs: 30_000,
    signal: input.signal,
  });
  if (!dryRes.stdout.trim()) {
    throw new Error(
      `acceptance:replay --dry-run failed (${dryRes.code}): ${dryRes.stderr.trim() || "no output"}`,
    );
  }
  const replayPlan = parseReplayDryRunJson(dryRes.stdout);

  const warnings: string[] = [];
  let buildSource: string;
  if (options.buildPath) {
    buildSource = resolvePlatformPath(platform, options.buildPath);
    if (!options.platformOverride && !existsSync(buildSource)) {
      warnings.push(`Specified --build-path does not exist yet: ${buildSource}`);
    }
  } else if (options.skipBuild) {
    const found = !options.platformOverride
      ? findExistingBuild(platform, target.repoRoot)
      : undefined;
    buildSource =
      found ?? `${defaultBuildCandidates(platform, target.repoRoot)[0] ?? "(unresolved)"}`;
    if (!found) {
      warnings.push(
        `--skip-build was passed but no unpacked build currently exists under apps/desktop/dist for ${platform}.`,
      );
    }
  } else {
    const candidate = defaultBuildCandidates(platform, target.repoRoot)[0] ?? "(unpacked build)";
    buildSource = worktree.useWorktree
      ? `<temp-worktree>/apps/desktop/dist/... (built at ${target.shortSha})`
      : `${candidate} (built at ${target.shortSha})`;
  }

  for (const w of replayPlan.warnings) {
    // When autotest runs the build step itself, a missing pre-existing dist/ build is expected.
    if (!options.skipBuild && w.includes("No unpacked build found under apps/desktop/dist")) {
      continue;
    }
    warnings.push(w);
  }

  const testEnvEntry = join(target.repoRoot, "tools", "dev", "test-env", "index.ts");
  const preflightCommand = [
    "node",
    testEnvEntry,
    "--dry-run",
    "--no-browser",
    "--build",
    buildSource,
    "--json",
  ];

  return {
    dryRun: true,
    mode,
    platform,
    target: {
      branch: target.branch,
      commitSha: target.commitSha,
      shortSha: target.shortSha,
      commitSubject: target.commitSubject,
      workingTreeDirty: target.workingTreeDirty,
      matchesCurrentHead: target.commitSha === target.currentHeadSha,
    },
    build: {
      skipBuild: options.skipBuild,
      useWorktree: worktree.useWorktree,
      worktreeReason: worktree.reason,
      buildSource,
      packageCommand: options.skipBuild ? [] : ["pnpm", ...PACKAGE_ARGS],
      buildTimeoutMs: options.buildTimeoutMs,
    },
    testEnvIsolation: {
      preflightCommand,
      guarantees: [
        "Isolated staged app copy per replay item (never touches /Applications/Pi Bot.app or installed app)",
        "Fresh temporary PIBOT_DATA_DIR per replay item (never touches ~/Library/Application Support/Pi Bot or ~/.pi)",
        "Strict 127.0.0.1 loopback CDP + local 127.0.0.1 fake-llm; no browser native-host manifest mutation",
      ],
    },
    replay: {
      only: [...options.only],
      timeoutMs: options.timeoutMs,
      catalogValid: replayPlan.valid,
      selectedCount: replayPlan.selectedCount,
      totalCatalogCount: replayPlan.totalCatalogCount,
      issues: replayPlan.issues,
      warnings: replayPlan.warnings,
    },
    reportDir,
    notify: {
      enabled: options.notify,
      onlyOnFailure: true,
      channel: describeNotifyChannel(platform, options.notify),
    },
    ...(options.watch && input.watchStateFile
      ? {
          watch: {
            intervalSec: options.intervalSec,
            runInitial: options.runInitial,
            stateFile: input.watchStateFile,
            localOnly: true,
          },
        }
      : {}),
    valid: replayPlan.valid,
    warnings,
  };
}

export async function executeAutotestRun(input: {
  options: ParsedAutotestOptions;
  target: TargetRefInfo;
  platform: SupportedPlatform;
  mode: AutotestMode;
  signal: AbortSignal;
}): Promise<AutotestReport> {
  const { options, target, platform, mode, signal } = input;
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const runStart = performance.now();
  const reportDir = resolveRunReportDir({
    outDir: options.outDir,
    platform,
    mode,
    branch: target.branch,
    shortSha: target.shortSha,
  });
  const logsDir = join(reportDir, "logs");
  const replayOutDir = join(reportDir, "replay");
  await mkdir(logsDir, { recursive: true, mode: 0o700 });

  const worktreeStrategy = decideWorktreeStrategy(options, target);
  let worktreeDir: string | undefined;
  let worktreeCreated = false;
  let worktreeCleaned = !worktreeStrategy.useWorktree;

  let failedStage: AutotestReport["failedStage"];
  let failureReason: string | undefined;

  let buildStatus: "passed" | "failed" | "skipped" = options.skipBuild ? "skipped" : "passed";
  let buildDurationMs = 0;
  let buildSource = options.buildPath ? resolve(options.buildPath) : "";
  let installLog: string | undefined;
  let buildLog: string | undefined;
  let buildReason: string | undefined;

  let preflightStatus: "passed" | "failed" | "skipped" = "skipped";
  let preflightDurationMs = 0;
  let preflightLog: string | undefined;
  const preflightWarnings: string[] = [];
  let preflightReason: string | undefined;

  let replayStatus: "passed" | "failed" | "skipped" = "skipped";
  let replayDurationMs = 0;
  let replayLog: string | undefined;
  let replayReportJsonPath: string | undefined;
  let replayReportMdPath: string | undefined;
  let replaySummary: ReplayReport["summary"] | undefined;
  let failedItems: AutotestFailedItemSummary[] = [];
  let failureScreenshots: string[] = [];
  let replayReason: string | undefined;

  try {
    let buildRoot = target.repoRoot;
    const buildStart = performance.now();

    if (!options.skipBuild) {
      if (worktreeStrategy.useWorktree) {
        const wtName = `wt-${target.shortSha}-${randomBytes(3).toString("hex")}`;
        worktreeDir = join(tmpdir(), "pibot-autotest", "worktrees", wtName);
        await mkdir(join(tmpdir(), "pibot-autotest", "worktrees"), {
          recursive: true,
          mode: 0o700,
        });
        try {
          await createDetachedWorktree(target.repoRoot, target.commitSha, worktreeDir, signal);
          worktreeCreated = true;
          buildRoot = worktreeDir;
        } catch (error) {
          failedStage = "worktree";
          buildStatus = "failed";
          buildReason = error instanceof Error ? error.message : String(error);
          failureReason = buildReason;
        }

        if (!failedStage) {
          installLog = join(logsDir, "install.log");
          const installCmd = resolvePnpmInvocation([
            "install",
            "--frozen-lockfile",
            "--prefer-offline",
          ]);
          // Share the repository's local pnpm store/cache so temporary worktrees link offline fast.
          const installEnv: NodeJS.ProcessEnv = {
            ...process.env,
            pnpm_config_store_dir: join(target.commonRepoRoot, ".pnpm-store"),
            pnpm_config_cache_dir: join(target.commonRepoRoot, ".cache", "pnpm"),
          };
          const installRes = await runLoggedProcess({
            command: installCmd.command,
            args: installCmd.args,
            cwd: buildRoot,
            env: installEnv,
            logFile: installLog,
            timeoutMs: options.buildTimeoutMs,
            signal,
          });
          if (installRes.code !== 0 || installRes.aborted) {
            failedStage = "install";
            buildStatus = "failed";
            buildReason = installRes.timedOut
              ? `worktree pnpm install timed out (${options.buildTimeoutMs}ms)`
              : installRes.aborted
                ? "worktree pnpm install aborted"
                : `worktree pnpm install exited with code ${installRes.code}`;
            failureReason = buildReason;
          }
        }
      }

      if (!failedStage) {
        buildLog = join(logsDir, "build.log");
        const pkgCmd = resolvePnpmInvocation(PACKAGE_ARGS);
        const buildEnv: NodeJS.ProcessEnv = worktreeCreated
          ? {
              ...process.env,
              pnpm_config_store_dir: join(target.commonRepoRoot, ".pnpm-store"),
              pnpm_config_cache_dir: join(target.commonRepoRoot, ".cache", "pnpm"),
            }
          : process.env;
        const pkgRes = await runLoggedProcess({
          command: pkgCmd.command,
          args: pkgCmd.args,
          cwd: buildRoot,
          env: buildEnv,
          logFile: buildLog,
          timeoutMs: options.buildTimeoutMs,
          signal,
        });
        if (pkgRes.code !== 0 || pkgRes.aborted) {
          failedStage = "build";
          buildStatus = "failed";
          buildReason = pkgRes.timedOut
            ? `desktop packaging timed out (${options.buildTimeoutMs}ms)`
            : pkgRes.aborted
              ? "desktop packaging aborted"
              : `desktop packaging exited with code ${pkgRes.code}`;
          failureReason = buildReason;
        } else {
          const produced = findExistingBuild(platform, buildRoot);
          if (!produced) {
            failedStage = "build";
            buildStatus = "failed";
            buildReason = `packaging succeeded but no unpacked build found under ${pathLib(platform).join(buildRoot, "apps", "desktop", "dist")}`;
            failureReason = buildReason;
          } else {
            buildSource = produced;
            buildStatus = "passed";
          }
        }
      }
      buildDurationMs = Math.round(performance.now() - buildStart);
    } else {
      if (options.buildPath) {
        buildSource = resolve(options.buildPath);
        if (!existsSync(buildSource)) {
          failedStage = "build";
          buildStatus = "failed";
          buildReason = `specified --build-path does not exist: ${buildSource}`;
          failureReason = buildReason;
        }
      } else {
        const existing = findExistingBuild(platform, target.repoRoot);
        if (!existing) {
          failedStage = "build";
          buildStatus = "failed";
          buildReason = `no existing unpacked build found under apps/desktop/dist for ${platform}; pass --build-path or omit --skip-build`;
          failureReason = buildReason;
        } else {
          buildSource = existing;
        }
      }
    }

    if (!failedStage) {
      const runnerRoot = resolveRunnerRoot(buildRoot, target.repoRoot);
      const preflightStart = performance.now();
      preflightLog = join(logsDir, "test-env-preflight.log");
      const preflightName = sanitizeEnvName(`at-${randomBytes(3).toString("hex")}`);
      const testEnvEntry = join(runnerRoot, "tools", "dev", "test-env", "index.ts");
      const preflightRes = await runLoggedProcess({
        command: process.execPath,
        args: [
          testEnvEntry,
          "--dry-run",
          "--no-browser",
          "--name",
          preflightName,
          "--build",
          buildSource,
          "--json",
        ],
        cwd: runnerRoot,
        logFile: preflightLog,
        timeoutMs: 30_000,
        signal,
        captureStdout: true,
      });
      preflightDurationMs = Math.round(performance.now() - preflightStart);

      if (preflightRes.code !== 0 || preflightRes.aborted) {
        failedStage = "test-env-preflight";
        preflightStatus = "failed";
        preflightReason = preflightRes.aborted
          ? "test-env isolation preflight aborted"
          : `test-env preflight failed (${preflightRes.code}): ${preflightRes.tail.slice(0, 240)}`;
        failureReason = preflightReason;
      } else {
        try {
          const parsed = JSON.parse(preflightRes.stdout) as {
            plan?: { warnings?: unknown };
          };
          if (Array.isArray(parsed.plan?.warnings)) {
            for (const w of parsed.plan.warnings) {
              if (typeof w === "string") preflightWarnings.push(w);
            }
          }
          preflightStatus = "passed";
        } catch {
          failedStage = "test-env-preflight";
          preflightStatus = "failed";
          preflightReason = "test-env preflight returned unreadable JSON";
          failureReason = preflightReason;
        }
      }

      if (!failedStage) {
        const replayStart = performance.now();
        replayLog = join(logsDir, "replay.log");
        const replayEntry = join(runnerRoot, "tools", "dev", "replay-acceptance", "index.ts");
        const replayArgs = [
          replayEntry,
          "--build",
          buildSource,
          "--out",
          replayOutDir,
          "--timeout-ms",
          String(options.timeoutMs),
          "--json",
          ...(options.keepScreenshots ? ["--keep-screenshots"] : []),
          ...options.only.flatMap((tag) => ["--only", tag]),
        ];
        // Give the outer subprocess slightly more grace than replay's own timeout so replay can
        // write report.json and cleanly stop/purge its ephemeral test-env before forced termination.
        const replayRes = await runLoggedProcess({
          command: process.execPath,
          args: replayArgs,
          cwd: runnerRoot,
          logFile: replayLog,
          timeoutMs: options.timeoutMs + 60_000,
          signal,
          captureStdout: true,
        });
        replayDurationMs = Math.round(performance.now() - replayStart);

        const candidateJson = join(replayOutDir, "report.json");
        const candidateMd = join(replayOutDir, "report.md");
        if (existsSync(candidateJson)) replayReportJsonPath = candidateJson;
        if (existsSync(candidateMd)) replayReportMdPath = candidateMd;

        const parsedReplay = replayReportJsonPath
          ? parseReplayReportJson(await readFile(replayReportJsonPath, "utf8"))
          : parseReplayReportJson(replayRes.stdout);

        if (parsedReplay) {
          replaySummary = parsedReplay.summary;
          failedItems = parsedReplay.items
            .filter((item) => item.status !== "passed")
            .map((item) => ({
              id: item.id,
              title: item.title,
              ...(item.reason ? { reason: item.reason } : {}),
              screenshots: item.screenshots.map((shot) => `replay/${shot}`),
            }));
          failureScreenshots = failedItems.flatMap((item) => item.screenshots);
        }

        const replayHasFailures =
          replayRes.code !== 0 ||
          replayRes.aborted ||
          !parsedReplay ||
          parsedReplay.summary.failed > 0 ||
          parsedReplay.summary.skipped > 0;

        if (replayHasFailures) {
          failedStage = "replay";
          replayStatus = "failed";
          if (replayRes.timedOut) {
            replayReason = `acceptance:replay timed out (${options.timeoutMs}ms)`;
          } else if (replayRes.aborted) {
            replayReason = "acceptance:replay aborted";
          } else if (parsedReplay && parsedReplay.summary.failed > 0) {
            const first = failedItems[0];
            replayReason = first
              ? `${parsedReplay.summary.failed} replay item(s) failed (first: ${first.id}${first.reason ? ` — ${first.reason}` : ""})`
              : `${parsedReplay.summary.failed} replay item(s) failed`;
          } else if (parsedReplay && parsedReplay.summary.skipped > 0) {
            replayReason = `${parsedReplay.summary.skipped} replay item(s) skipped`;
          } else {
            replayReason = `acceptance:replay exited with code ${replayRes.code}`;
          }
          failureReason = replayReason;
        } else {
          replayStatus = "passed";
        }
      }
    }
  } finally {
    if (worktreeCreated && worktreeDir) {
      try {
        await removeDetachedWorktree(target.repoRoot, worktreeDir);
        worktreeCleaned = true;
      } catch (error) {
        worktreeCleaned = false;
        const cleanupMsg = error instanceof Error ? error.message : String(error);
        failureReason = failureReason
          ? `${failureReason}; worktree_cleanup_error:${cleanupMsg}`
          : `worktree_cleanup_error:${cleanupMsg}`;
        failedStage ??= "worktree";
      }
    }
  }

  const finishedAt = new Date().toISOString();
  const status: "passed" | "failed" = failedStage ? "failed" : "passed";

  const report: AutotestReport = {
    version: 1,
    runId,
    mode,
    platform,
    startedAt,
    finishedAt,
    durationMs: Math.round(performance.now() - runStart),
    status,
    ...(failedStage ? { failedStage } : {}),
    ...(failureReason ? { failureReason } : {}),
    branch: target.branch,
    commitSha: target.commitSha,
    shortSha: target.shortSha,
    commitSubject: target.commitSubject,
    reportDir,
    logsDir,
    build: {
      status: buildStatus,
      skipped: options.skipBuild,
      source: buildSource || "(not built)",
      worktreeUsed: worktreeCreated,
      worktreeCleaned,
      durationMs: buildDurationMs,
      ...(installLog ? { installLog } : {}),
      ...(buildLog ? { buildLog } : {}),
      ...(buildReason ? { reason: buildReason } : {}),
    },
    testEnvPreflight: {
      status: preflightStatus,
      durationMs: preflightDurationMs,
      ...(preflightLog ? { logFile: preflightLog } : {}),
      warnings: preflightWarnings,
      ...(preflightReason ? { reason: preflightReason } : {}),
    },
    replay: {
      status: replayStatus,
      durationMs: replayDurationMs,
      only: [...options.only],
      reportDir: replayOutDir,
      ...(replayReportJsonPath ? { reportJsonPath: replayReportJsonPath } : {}),
      ...(replayReportMdPath ? { reportMdPath: replayReportMdPath } : {}),
      ...(replayLog ? { logFile: replayLog } : {}),
      ...(replaySummary ? { summary: replaySummary } : {}),
      failedItems,
      screenshots: failureScreenshots,
      ...(replayReason ? { reason: replayReason } : {}),
    },
    notification: {
      attempted: false,
      sent: false,
      platform,
      channel: "none",
      reason: status === "passed" ? "passed" : "disabled",
    },
  };

  // Avoid firing a desktop failure notification when the user intentionally cancelled via SIGINT/SIGTERM.
  if (signal.aborted && report.status === "failed") {
    report.notification = {
      attempted: false,
      sent: false,
      platform,
      channel: "none",
      reason: "aborted",
    };
  } else {
    report.notification = await notifyOnFailure({
      enabled: options.notify,
      platform,
      report,
    });
  }

  await writeAutotestReport(report);
  return report;
}
