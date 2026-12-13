import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReplayReport } from "./types.ts";

function formatMarkdown(report: ReplayReport, keepScreenshots: boolean): string {
  const status = report.summary.failed === 0 && report.summary.skipped === 0 ? "PASSED" : "FAILED";
  const lines: string[] = [
    `# Replay Acceptance Report (${status})`,
    "",
    `- Run ID: \`${report.runId}\``,
    `- Platform: \`${report.platform}\``,
    `- Started: \`${report.startedAt}\``,
    `- Duration: \`${(report.durationMs / 1000).toFixed(1)}s\``,
    `- Build: \`${report.buildPath}\``,
    `- Filter: ${report.only.length ? report.only.map((t) => `\`${t}\``).join(", ") : "`default (auto)`"}`,
    `- Summary: **${report.summary.passed} passed**, **${report.summary.failed} failed**, **${report.summary.skipped} skipped** (of ${report.summary.total})`,
    `- Screenshots: ${keepScreenshots ? "retained for all executed items when available" : "retained for failed items only"}`,
    "",
    "## Results",
    "",
    "| Item | Status | Duration | Tags | Scenario | Notes |",
    "| --- | --- | ---: | --- | --- | --- |",
  ];

  for (const item of report.items) {
    const icon = item.status === "passed" ? "PASS" : item.status === "skipped" ? "SKIP" : "FAIL";
    const notes = item.reason ? item.reason.replace(/\|/g, "\\|").slice(0, 160) : "";
    lines.push(
      `| \`${item.id}\` | ${icon} | ${item.durationMs}ms | ${item.tags.join(", ")} | \`${item.scenario}\` | ${notes} |`,
    );
  }

  const failedItems = report.items.filter((item) => item.status === "failed");
  if (failedItems.length) {
    lines.push("", "## Failure Diagnostics");
    for (const item of failedItems) {
      lines.push("", `### \`${item.id}\` — ${item.title}`, "");
      if (item.reason) lines.push(`- Reason: \`${item.reason}\``);
      lines.push(`- Flow: \`${item.flowPath}\``);
      lines.push(`- Scenario: \`${item.scenario}\``);
      if (item.steps.length) {
        lines.push("", "#### Steps", "");
        for (const step of item.steps) {
          lines.push(
            `- ${step.ok ? "ok" : "FAIL"} \`${step.name}\`${step.detail ? ` — ${step.detail}` : ""}${step.screenshot ? ` ([screenshot](${step.screenshot}))` : ""}`,
          );
        }
      }
      if (item.consoleErrors.length) {
        lines.push("", "#### Console / Runtime Errors", "");
        for (const err of item.consoleErrors.slice(0, 20)) {
          lines.push(`- \`${err.replace(/`/g, "'")}\``);
        }
      }
      if (item.screenshots.length) {
        lines.push("", "#### Retained Failure Screenshots", "");
        for (const shot of item.screenshots) {
          lines.push(`- [${shot}](${shot})`);
        }
      }
    }
  }

  const passingScreenshots = report.items.filter(
    (item) => item.status === "passed" && item.screenshots.length > 0,
  );
  if (passingScreenshots.length > 0) {
    lines.push("", "## Passing Screenshots", "");
    for (const item of passingScreenshots) {
      lines.push(`- ${item.id} [screenshots](screenshots/${item.id}/)`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

export async function writeReplayReport(
  outDir: string,
  report: ReplayReport,
  keepScreenshots: boolean,
): Promise<{ jsonPath: string; mdPath: string }> {
  await mkdir(outDir, { recursive: true, mode: 0o700 });
  const jsonPath = join(outDir, "report.json");
  const mdPath = join(outDir, "report.md");
  await Promise.all([
    writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 }),
    writeFile(mdPath, formatMarkdown(report, keepScreenshots), { mode: 0o600 }),
  ]);
  return { jsonPath, mdPath };
}
