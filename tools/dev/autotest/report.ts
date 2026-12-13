import { mkdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { forbiddenProductionPaths, pathLib } from "../test-env/paths.ts";
import { currentSupportedPlatform } from "../test-env/platforms.ts";
import { writeJsonAtomic } from "../test-env/state.ts";
import type { SupportedPlatform } from "../test-env/types.ts";
import type { AutotestMode, AutotestReport } from "./types.ts";

export function resolvePlatformPath(platform: SupportedPlatform, raw: string): string {
  const lib = pathLib(platform);
  if (lib.isAbsolute(raw)) return lib.normalize(raw);
  return platform === currentSupportedPlatform() ? resolve(raw) : lib.join(process.cwd(), raw);
}

export function slugifySegment(raw: string, maxLen = 32): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (cleaned || "ref").slice(0, maxLen);
}

function normalizeCompare(platform: SupportedPlatform, value: string): string {
  const normalized = pathLib(platform)
    .normalize(value)
    .replace(/[\\/]+$/, "");
  if (platform === "win32") return normalized.toLowerCase();
  if (
    platform === "darwin" &&
    (normalized === "/private/tmp" || normalized.startsWith("/private/tmp/"))
  ) {
    return normalized.slice("/private".length);
  }
  return normalized;
}

function pathsOverlap(platform: SupportedPlatform, a: string, b: string): boolean {
  const sep = platform === "win32" ? "\\" : "/";
  const left = normalizeCompare(platform, a);
  const right = normalizeCompare(platform, b);
  if (!left || !right) return false;
  return left === right || left.startsWith(`${right}${sep}`) || right.startsWith(`${left}${sep}`);
}

export function assertSafeAutotestPath(
  platform: SupportedPlatform,
  targetPath: string,
  role: string,
): void {
  const lib = pathLib(platform);
  if (!lib.isAbsolute(targetPath)) {
    throw new Error(`${role} must be an absolute path: ${targetPath}`);
  }
  const home = homedir();
  const norm = normalizeCompare(platform, targetPath);
  const homeNorm = normalizeCompare(platform, home);
  if (!norm || norm === "/" || /^[a-z]:$/.test(norm) || norm === homeNorm) {
    throw new Error(`Refusing broad root directory for ${role}: ${targetPath}`);
  }
  if (platform === "win32" && /^[A-Za-z]:[^\\/]/.test(targetPath)) {
    throw new Error(`Refusing drive-relative Windows path for ${role}: ${targetPath}`);
  }
  for (const entry of forbiddenProductionPaths(platform, process.env, home)) {
    if (pathsOverlap(platform, targetPath, entry.path)) {
      throw new Error(
        `Refusing ${role}="${targetPath}": overlaps protected ${entry.label} ("${entry.path}").`,
      );
    }
  }
}

export function defaultReportsBaseDir(platform: SupportedPlatform): string {
  if (platform === "win32") {
    const tempBase =
      process.env.TEMP ||
      process.env.TMP ||
      pathLib("win32").join(homedir(), "AppData", "Local", "Temp");
    return pathLib("win32").join(tempBase, "pibot-autotest", "reports");
  }
  // Keep reports outside tracked repository files so autotest runs never dirty git status.
  return join(tmpdir(), "pibot-autotest", "reports");
}

export function resolveRunReportDir(input: {
  outDir?: string;
  platform: SupportedPlatform;
  mode: AutotestMode;
  branch: string;
  shortSha: string;
}): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const slug = slugifySegment(input.branch, 28);
  const runFolder = `${stamp}-${slug}-${input.shortSha}`;

  if (input.outDir) {
    const resolved = resolvePlatformPath(input.platform, input.outDir);
    const target =
      input.mode === "watch" ? pathLib(input.platform).join(resolved, runFolder) : resolved;
    assertSafeAutotestPath(input.platform, target, "--out");
    return target;
  }

  const base = defaultReportsBaseDir(input.platform);
  const target = pathLib(input.platform).join(base, runFolder);
  assertSafeAutotestPath(input.platform, target, "reportDir");
  return target;
}

function relLink(baseDir: string, filePath: string | undefined): string | undefined {
  if (!filePath) return undefined;
  return relative(baseDir, filePath).replace(/\\/g, "/");
}

function formatMarkdown(report: AutotestReport): string {
  const status = report.status === "passed" ? "PASSED" : "FAILED";
  const lines: string[] = [
    `# Autotest Report (${status})`,
    "",
    `- Run ID: \`${report.runId}\``,
    `- Mode: \`${report.mode}\``,
    `- Platform: \`${report.platform}\``,
    `- Branch: \`${report.branch}\``,
    `- Commit: \`${report.commitSha}\` (${report.shortSha})${report.commitSubject ? ` — ${report.commitSubject}` : ""}`,
    `- Started: \`${report.startedAt}\``,
    `- Duration: \`${(report.durationMs / 1000).toFixed(1)}s\``,
    `- Report Dir: \`${report.reportDir}\``,
  ];
  if (report.failedStage) {
    lines.push(`- Failed Stage: \`${report.failedStage}\``);
  }
  if (report.failureReason) {
    lines.push(`- Failure Reason: \`${report.failureReason.replace(/`/g, "'")}\``);
  }
  lines.push(
    `- Notification: \`${report.notification.sent ? `sent (${report.notification.channel})` : `not sent (${report.notification.reason ?? report.notification.channel})`}\``,
    "",
    "## Pipeline Stages",
    "",
    "| Stage | Status | Duration | Notes |",
    "| --- | --- | ---: | --- |",
    `| Build | ${report.build.status.toUpperCase()} | ${(report.build.durationMs / 1000).toFixed(1)}s | ${report.build.skipped ? `skipped (using \`${report.build.source}\`)` : `worktree=${report.build.worktreeUsed ? "yes" : "no"}, cleaned=${report.build.worktreeCleaned ? "yes" : "no"}`} |`,
    `| Test-Env Preflight | ${report.testEnvPreflight.status.toUpperCase()} | ${(report.testEnvPreflight.durationMs / 1000).toFixed(1)}s | ${report.testEnvPreflight.reason ? report.testEnvPreflight.reason.replace(/\|/g, "\\|").slice(0, 140) : "isolated copy verified"} |`,
    `| Replay Acceptance | ${report.replay.status.toUpperCase()} | ${(report.replay.durationMs / 1000).toFixed(1)}s | ${report.replay.summary ? `${report.replay.summary.passed}/${report.replay.summary.total} passed, ${report.replay.summary.failed} failed, ${report.replay.summary.skipped} skipped` : (report.replay.reason ?? "n/a").replace(/\|/g, "\\|").slice(0, 140)} |`,
  );

  lines.push("", "## Logs & Artifacts", "");
  const logEntries: Array<[string, string | undefined]> = [
    ["Install log", relLink(report.reportDir, report.build.installLog)],
    ["Build log", relLink(report.reportDir, report.build.buildLog)],
    ["Test-env preflight log", relLink(report.reportDir, report.testEnvPreflight.logFile)],
    ["Replay log", relLink(report.reportDir, report.replay.logFile)],
    ["Replay JSON report", relLink(report.reportDir, report.replay.reportJsonPath)],
    ["Replay Markdown report", relLink(report.reportDir, report.replay.reportMdPath)],
  ];
  for (const [label, link] of logEntries) {
    if (link) lines.push(`- ${label}: [${link}](${link})`);
  }

  if (report.replay.failedItems.length) {
    lines.push("", "## Replay Failures", "");
    for (const item of report.replay.failedItems) {
      lines.push(`### \`${item.id}\` — ${item.title}`, "");
      if (item.reason) lines.push(`- Reason: \`${item.reason.replace(/`/g, "'")}\``);
      if (item.screenshots.length) {
        lines.push("- Screenshots:");
        for (const shot of item.screenshots) {
          lines.push(`  - [${shot}](${shot})`);
        }
      }
      lines.push("");
    }
  }

  lines.push("");
  return lines.join("\n");
}

export async function writeAutotestReport(
  report: AutotestReport,
): Promise<{ jsonPath: string; mdPath: string }> {
  await mkdir(report.reportDir, { recursive: true, mode: 0o700 });
  const jsonPath = join(report.reportDir, "report.json");
  const mdPath = join(report.reportDir, "report.md");
  await Promise.all([
    writeJsonAtomic(jsonPath, report),
    writeFile(mdPath, formatMarkdown(report), { mode: 0o600 }),
  ]);
  return { jsonPath, mdPath };
}
