import { fail, projectRoot } from "../process.ts";
import { currentSupportedPlatform } from "../test-env/platforms.ts";
import { formatDryRunPlan, formatSummaryLine, HELP_TEXT, parseAutotestArgs } from "./cli.ts";
import { resolveTargetRef } from "./git.ts";
import { buildDryRunPlan, executeAutotestRun } from "./runner.ts";
import { resolveWatchStateFile, runWatchLoop } from "./watch.ts";

async function main(): Promise<void> {
  const options = parseAutotestArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP_TEXT);
    return;
  }

  const platform = options.platformOverride ?? currentSupportedPlatform();
  const target = await resolveTargetRef(projectRoot, options.base, { watch: options.watch });
  const watchStateFile = options.watch
    ? resolveWatchStateFile({
        stateFile: options.stateFile,
        platform,
        commonRepoRoot: target.commonRepoRoot,
        branch: target.branch,
      })
    : undefined;

  if (options.dryRun) {
    const plan = await buildDryRunPlan({
      options,
      target,
      platform,
      watchStateFile,
    });
    if (options.json) console.log(JSON.stringify(plan, null, 2));
    else console.log(formatDryRunPlan(plan));
    if (!plan.valid) process.exitCode = 1;
    return;
  }

  const controller = new AbortController();
  const onSignal = (sig: NodeJS.Signals) => {
    controller.abort(new Error(`Interrupted by ${sig}`));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    if (options.watch) {
      await runWatchLoop({
        options,
        initialTarget: target,
        platform,
        stateFile: watchStateFile as string,
        signal: controller.signal,
      });
      return;
    }

    const report = await executeAutotestRun({
      options,
      target,
      platform,
      mode: "single",
      signal: controller.signal,
    });

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.status === "passed") {
      console.log(formatSummaryLine(report));
    } else {
      console.error(formatSummaryLine(report));
      if (options.notify && report.notification.attempted && !report.notification.sent) {
        console.error(
          `autotest notify warning (${report.notification.channel}): ${report.notification.reason ?? "unavailable"}`,
        );
      }
    }

    if (report.status !== "passed") {
      process.exitCode = 1;
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

main().catch(fail);
