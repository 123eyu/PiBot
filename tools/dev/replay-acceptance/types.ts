import type { SupportedPlatform } from "../test-env/types.ts";
import type { ApprovalMetrics } from "./approval-metrics.ts";

export type ReplayFixtureKind =
  | "none"
  | "seed-default"
  | "seed-present"
  | "seed-questions"
  | "seed-connections";

export type ReplayFlowSpec =
  | {
      kind: "named";
      /** Repo-relative path to the flow module exporting `exportName`. */
      modulePath: string;
      exportName: string;
      args?: readonly string[];
    }
  | {
      kind: "script";
      /** Repo-relative path to an acceptance script exporting default `(page, step, env)`. */
      modulePath: string;
      args?: readonly string[];
    };

export interface ReplayItem {
  id: string;
  title: string;
  description: string;
  tags: readonly string[];
  flow: ReplayFlowSpec;
  /** Name of the JSON scenario under `tools/fake-llm/scenarios/<name>.json`. */
  scenario: string;
  /** Initial temporary DB seed before starting the isolated test copy. */
  fixture: ReplayFixtureKind;
  /** False for fresh-onboarding welcome flows that run before the main workspace mounts. */
  waitForApp?: boolean;
  /** True when the item requires manual native-dialog interaction or external network. */
  interactive?: boolean;
  /** Per-item execution timeout in milliseconds (default 180_000). */
  timeoutMs?: number;
}

export interface ParsedReplayOptions {
  only: string[];
  buildPath?: string;
  list: boolean;
  dryRun: boolean;
  outDir?: string;
  keepScreenshots: boolean;
  approvalMetrics: boolean;
  json: boolean;
  platformOverride?: SupportedPlatform;
  timeoutMs: number;
  help: boolean;
}

export interface ReplayStepResult {
  name: string;
  ok: boolean;
  detail?: string;
  /** Present only for failed items once retained in the report directory. */
  screenshot?: string;
}

export interface ReplayItemResult {
  id: string;
  title: string;
  tags: readonly string[];
  scenario: string;
  flowPath: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  reason?: string;
  approvalMetrics?: ApprovalMetrics;
  approvalMetricsError?: "unavailable";
  consoleErrors: string[];
  steps: ReplayStepResult[];
  /** Relative paths under report output dir; always empty for passing items. */
  screenshots: string[];
}

export interface ReplayReport {
  version: 1;
  runId: string;
  platform: SupportedPlatform;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  buildPath: string;
  only: string[];
  outDir: string;
  summary: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
  };
  items: ReplayItemResult[];
}

export interface CatalogValidationIssue {
  itemId: string;
  kind: "duplicate_id" | "missing_flow" | "invalid_scenario" | "missing_tags";
  message: string;
}

export interface DryRunItemPlan {
  id: string;
  title: string;
  tags: readonly string[];
  flowKind: ReplayFlowSpec["kind"];
  flowPath: string;
  flowExists: boolean;
  scenario: string;
  scenarioValid: boolean;
  fixture: ReplayFixtureKind;
  waitForApp: boolean;
  interactive: boolean;
  timeoutMs: number;
  args: readonly string[];
}

export interface ReplayDryRunPlan {
  dryRun: true;
  platform: SupportedPlatform;
  buildSource: string;
  outDir: string;
  keepScreenshots: boolean;
  approvalMetrics: boolean;
  only: string[];
  selectedCount: number;
  totalCatalogCount: number;
  valid: boolean;
  issues: CatalogValidationIssue[];
  warnings: string[];
  items: DryRunItemPlan[];
}
