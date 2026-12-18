import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { pathLib } from "../test-env/paths.ts";
import { readJsonFile, writeJsonAtomic } from "../test-env/state.ts";
import type { SupportedPlatform } from "../test-env/types.ts";
import { formatSummaryLine } from "./cli.ts";
import { resolveBranchTipSha } from "./git.ts";
import { assertSafeAutotestPath, resolvePlatformPath, slugifySegment } from "./report.ts";
import { executeAutotestRun } from "./runner.ts";
import type { ParsedAutotestOptions, TargetRefInfo, WatchState } from "./types.ts";

export function resolveWatchStateFile(input: {
  stateFile?: string;
  platform: SupportedPlatform;
  commonRepoRoot: string;
  branch: string;
}): string {
  const lib = pathLib(input.platform);
  let targetPath: string;
  if (input.stateFile) {
    targetPath = resolvePlatformPath(input.platform, input.stateFile);
  } else {
    const repoHash = createHash("sha256").update(input.commonRepoRoot).digest("hex").slice(0, 10);
    const branchSlug = slugifySegment(input.branch, 32);
    const base =
      input.platform === "win32"
        ? lib.join(
            process.env.TEMP || process.env.TMP || lib.join(homedir(), "AppData", "Local", "Temp"),
            "pibot-autotest",
            "state",
          )
        : lib.join(tmpdir(), "pibot-autotest", "state");
    targetPath = lib.join(base, `${repoHash}-${branchSlug}.json`);
  }
  assertSafeAutotestPath(input.platform, targetPath, "--state-file");
  return targetPath;
}

export async function readWatchState(stateFile: string): Promise<WatchState | undefined> {
  const raw = await readJsonFile<Partial<WatchState>>(stateFile);
  if (
    raw?.version !== 1 ||
    typeof raw.branch !== "string" ||
    typeof raw.lastTestedSha !== "string" ||
    (raw.lastStatus !== "baseline" && raw.lastStatus !== "passed" && raw.lastStatus !== "failed")
  ) {
    return undefined;
  }
  return raw as WatchState;
}

async function saveWatchState(stateFile: string, state: WatchState): Promise<void> {
  await writeJsonAtomic(stateFile, state);
}

export async function runWatchLoop(input: {
  options: ParsedAutotestOptions;
  initialTarget: TargetRefInfo;
  platform: SupportedPlatform;
  stateFile: string;
  signal: AbortSignal;
}): Promise<void> {
  const { options, initialTarget, platform, stateFile, signal } = input;
  const branch = initialTarget.branch;

  const existing = await readWatchState(stateFile);
  let lastTestedSha = existing?.branch === branch ? existing.lastTestedSha : undefined;
  let pendingTip: { commitSha: string; shortSha: string; commitSubject: string } | undefined;

  if (options.runInitial) {
    pendingTip = {
      commitSha: initialTarget.commitSha,
      shortSha: initialTarget.shortSha,
      commitSubject: initialTarget.commitSubject,
    };
  } else if (lastTestedSha === undefined) {
    // First watch start without --run-initial records current tip as baseline and waits for merges.
    lastTestedSha = initialTarget.commitSha;
    await saveWatchState(stateFile, {
      version: 1,
      branch,
      lastTestedSha,
      lastStatus: "baseline",
      updatedAt: new Date().toISOString(),
    });
  } else if (lastTestedSha !== initialTarget.commitSha) {
    // A new commit landed on the local branch while the watcher was not running.
    pendingTip = {
      commitSha: initialTarget.commitSha,
      shortSha: initialTarget.shortSha,
      commitSubject: initialTarget.commitSubject,
    };
  }

  if (options.json) {
    console.log(
      JSON.stringify({
        event: "watch_started",
        branch,
        commitSha: initialTarget.commitSha,
        shortSha: initialTarget.shortSha,
        intervalSec: options.intervalSec,
        stateFile,
        runInitial: options.runInitial,
        queuedImmediateRun: Boolean(pendingTip),
      }),
    );
  } else {
    console.log(
      `autotest watch: branch=${branch} head=${initialTarget.shortSha} interval=${options.intervalSec}s state=${stateFile}${pendingTip ? " (running now)" : " (waiting for new commits)"}`,
    );
  }

  while (!signal.aborted) {
    if (pendingTip) {
      const tipToTest = pendingTip;
      pendingTip = undefined;

      const runTarget: TargetRefInfo = {
        ...initialTarget,
        commitSha: tipToTest.commitSha,
        shortSha: tipToTest.shortSha,
        commitSubject: tipToTest.commitSubject,
      };
      const report = await executeAutotestRun({
        options,
        target: runTarget,
        platform,
        mode: "watch",
        signal,
      });

      if (signal.aborted) break;

      lastTestedSha = tipToTest.commitSha;
      await saveWatchState(stateFile, {
        version: 1,
        branch,
        lastTestedSha,
        lastStatus: report.status,
        lastRunId: report.runId,
        lastReportDir: report.reportDir,
        updatedAt: new Date().toISOString(),
      });

      if (options.json) {
        console.log(JSON.stringify({ event: "run_completed", report }));
      } else if (report.status === "failed") {
        console.error(formatSummaryLine(report));
        if (options.notify && report.notification.attempted && !report.notification.sent) {
          console.error(
            `autotest notify warning (${report.notification.channel}): ${report.notification.reason ?? "unavailable"}`,
          );
        }
      } else if (options.verbose) {
        console.log(formatSummaryLine(report));
      }

      // Immediately re-check the local branch tip: if multiple commits landed while this run was
      // executing, advance directly to the latest commit next without overlapping runs.
      try {
        const latest = await resolveBranchTipSha(initialTarget.repoRoot, branch, signal);
        if (latest.commitSha !== lastTestedSha) {
          pendingTip = latest;
          continue;
        }
      } catch (error) {
        if (signal.aborted) break;
        console.error(
          `autotest watch poll error: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    try {
      await delay(options.intervalSec * 1000, undefined, { signal });
    } catch {
      // Expected AbortError when SIGINT/SIGTERM shuts down the watcher cleanly.
      break;
    }

    try {
      const latest = await resolveBranchTipSha(initialTarget.repoRoot, branch, signal);
      if (latest.commitSha !== lastTestedSha) {
        pendingTip = latest;
      }
    } catch (error) {
      if (signal.aborted) break;
      console.error(
        `autotest watch poll error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
