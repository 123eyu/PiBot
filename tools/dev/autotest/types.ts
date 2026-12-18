import type { ReplayDryRunPlan, ReplayReport } from "../replay-acceptance/types.ts";
import type { SupportedPlatform } from "../test-env/types.ts";

export type WorktreeMode = "auto" | "always" | "never";

export type AutotestMode = "single" | "watch";

export type NotifyChannel = "osascript" | "powershell" | "notify-send" | "none";

export interface ParsedAutotestOptions {
  base?: string;
  watch: boolean;
  intervalSec: number;
  runInitial: boolean;
  stateFile?: string;
  outDir?: string;
  buildPath?: string;
  skipBuild: boolean;
  worktreeMode: WorktreeMode;
  only: string[];
  keepScreenshots: boolean;
  timeoutMs: number;
  buildTimeoutMs: number;
  notify: boolean;
  dryRun: boolean;
  json: boolean;
  verbose: boolean;
  platformOverride?: SupportedPlatform;
  help: boolean;
}

export interface TargetRefInfo {
  branch: string;
  commitSha: string;
  shortSha: string;
  commitSubject: string;
  currentHeadSha: string;
  currentBranch?: string;
  workingTreeDirty: boolean;
  repoRoot: string;
  commonRepoRoot: string;
}

export interface NotificationPayload {
  title: string;
  body: string;
}

export interface NotificationResult {
  attempted: boolean;
  sent: boolean;
  platform: SupportedPlatform;
  channel: NotifyChannel;
  reason?: string;
}

export interface PlatformNotifier {
  readonly platform: SupportedPlatform;
  readonly channel: Exclude<NotifyChannel, "none">;
  send(payload: NotificationPayload, signal?: AbortSignal): Promise<NotificationResult>;
}

export interface AutotestPlan {
  dryRun: true;
  mode: AutotestMode;
  platform: SupportedPlatform;
  target: {
    branch: string;
    commitSha: string;
    shortSha: string;
    commitSubject: string;
    workingTreeDirty: boolean;
    matchesCurrentHead: boolean;
  };
  build: {
    skipBuild: boolean;
    useWorktree: boolean;
    worktreeReason: string;
    buildSource: string;
    packageCommand: string[];
    buildTimeoutMs: number;
  };
  testEnvIsolation: {
    preflightCommand: string[];
    guarantees: string[];
  };
  replay: {
    only: string[];
    timeoutMs: number;
    catalogValid: boolean;
    selectedCount: number;
    totalCatalogCount: number;
    issues: ReplayDryRunPlan["issues"];
    warnings: string[];
  };
  reportDir: string;
  notify: {
    enabled: boolean;
    onlyOnFailure: true;
    channel: NotifyChannel;
  };
  watch?: {
    intervalSec: number;
    runInitial: boolean;
    stateFile: string;
    localOnly: true;
  };
  valid: boolean;
  warnings: string[];
}

export interface AutotestFailedItemSummary {
  id: string;
  title: string;
  reason?: string;
  screenshots: string[];
}

export interface AutotestReport {
  version: 1;
  runId: string;
  mode: AutotestMode;
  platform: SupportedPlatform;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: "passed" | "failed";
  failedStage?: "worktree" | "install" | "build" | "test-env-preflight" | "replay";
  failureReason?: string;
  branch: string;
  commitSha: string;
  shortSha: string;
  commitSubject: string;
  reportDir: string;
  logsDir: string;
  build: {
    status: "passed" | "failed" | "skipped";
    skipped: boolean;
    source: string;
    worktreeUsed: boolean;
    worktreeCleaned: boolean;
    durationMs: number;
    installLog?: string;
    buildLog?: string;
    reason?: string;
  };
  testEnvPreflight: {
    status: "passed" | "failed" | "skipped";
    durationMs: number;
    logFile?: string;
    warnings: string[];
    reason?: string;
  };
  replay: {
    status: "passed" | "failed" | "skipped";
    durationMs: number;
    only: string[];
    reportDir: string;
    reportJsonPath?: string;
    reportMdPath?: string;
    logFile?: string;
    summary?: ReplayReport["summary"];
    failedItems: AutotestFailedItemSummary[];
    screenshots: string[];
    reason?: string;
  };
  notification: NotificationResult;
}

export interface WatchState {
  version: 1;
  branch: string;
  lastTestedSha: string;
  lastStatus: "baseline" | "passed" | "failed";
  lastRunId?: string;
  lastReportDir?: string;
  updatedAt: string;
}
