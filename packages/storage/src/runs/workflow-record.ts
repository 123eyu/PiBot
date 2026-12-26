import type { DatabaseSync } from "node:sqlite";
import {
  GroupPlanConclusionSchema,
  GroupPlanStopReasonSchema,
  GroupWorkflowRunStatusSchema,
  hasAcceptanceRelaxation,
  IdSchema,
  PlanRelaxationHistorySchema,
  RunSchema,
  WORKFLOW_RECORD_LINKED_LIMIT,
  WORKFLOW_RECORD_SCHEMA_VERSION,
  type WorkflowRecord,
  type WorkflowRecordConclusion,
  type WorkflowRecordDefinition,
  type WorkflowRecordRelaxation,
  WorkflowRecordSchema,
  type WorkflowRecordStepCounts,
  type WorkflowRecordSupersession,
} from "@pibot/protocol-base";
import { z } from "zod";
import { RunWorkflowSchema } from "./run-recovery.ts";

const StoredPlanTemplateSchema = z.object({
  skillId: z.string().min(1).max(200),
  version: z.number().int().positive().nullable().optional(),
});

/** Exported so tests can verify `EXPLAIN QUERY PLAN` against the exact production SQL. */
export const WORKFLOW_RECORD_QUERIES = {
  conclusion: `SELECT id, created_at AS createdAt, json_extract(usage, '$.groupPlanConclusion') AS fact
    FROM messages
    WHERE conversation_id IN (SELECT id FROM conversations WHERE group_id = ?)
      AND created_at >= ?
      AND status = 'done'
      AND bot_id = ?
      AND json_extract(usage, '$.groupPlanConclusion.workflowRunId') = ?
    ORDER BY rowid DESC LIMIT 1`,
  stepCounts:
    "SELECT status, COUNT(*) AS count FROM group_workflow_steps WHERE workflow_run_id = ? GROUP BY status",
  linkedWorkflowRuns: `SELECT id, status, created_at AS createdAt
    FROM group_workflow_runs
    WHERE budget_root_run_id = ?
      AND json_extract(workflow_json, '$.source.kind') = 'dynamic'
    ORDER BY created_at, rowid
    LIMIT ?`,
  replaces: `SELECT json_extract(usage, '$.groupPlan.replacesWorkflowRunId') AS replaces
    FROM messages
    WHERE conversation_id IN (SELECT id FROM conversations WHERE group_id = ?)
      AND json_extract(usage, '$.groupPlan.cycleId') IS NOT NULL
      AND json_extract(usage, '$.groupPlan.id') = ?
    ORDER BY rowid DESC LIMIT 1`,
  replacedBy: `SELECT n.id AS replacedBy
    FROM messages m
    JOIN group_workflow_runs n ON n.id = json_extract(m.usage, '$.groupPlan.id')
    WHERE m.conversation_id IN (SELECT id FROM conversations WHERE group_id = ?)
      AND json_extract(m.usage, '$.groupPlan.cycleId') IS NOT NULL
      AND json_extract(m.usage, '$.groupPlan.replacesWorkflowRunId') = ?
    ORDER BY n.rowid DESC LIMIT 1`,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function emptyStepCounts(): WorkflowRecordStepCounts {
  return {
    total: 0,
    waiting: 0,
    ready: 0,
    running: 0,
    passed: 0,
    failed: 0,
    blocked: 0,
    skipped: 0,
  };
}

function relaxationOf(workflow: Record<string, unknown>): WorkflowRecordRelaxation {
  const hasFlag = workflow.acceptanceRelaxed === true;
  if ("relaxationDetails" in workflow && workflow.relaxationDetails !== undefined) {
    const parsed = PlanRelaxationHistorySchema.safeParse(workflow.relaxationDetails);
    if (!parsed.success) {
      return { relaxed: hasFlag, counts: null };
    }
    const counts = { method: 0, check: 0, output: 0 };
    for (const item of parsed.data) {
      if (!hasAcceptanceRelaxation([item])) continue;
      counts[item.kind] += 1;
    }
    const effective = counts.method + counts.check + counts.output;
    if (effective === 0 && hasFlag) {
      // Preserves an inherited legacy acceptanceRelaxed flag when a replan only added renames.
      return { relaxed: true, counts: null };
    }
    return { relaxed: effective > 0, counts };
  }
  if (hasFlag) {
    return { relaxed: true, counts: null };
  }
  return { relaxed: false, counts: { method: 0, check: 0, output: 0 } };
}

function stoppedReasonOf(workflow: Record<string, unknown>) {
  const progress = isRecord(workflow.progress) ? workflow.progress : undefined;
  const parsed = GroupPlanStopReasonSchema.safeParse(progress?.stoppedReason ?? null);
  return parsed.success ? parsed.data : null;
}

function isUserLaunchTrigger(row: Record<string, unknown>): boolean {
  return (
    typeof row.cycleId === "string" &&
    typeof row.userMessageId === "string" &&
    typeof row.botId === "string" &&
    row.triggerKey === `user:${row.cycleId}:${row.userMessageId}:${row.botId}`
  );
}

/**
 * Strictly read-only repository for `runs.workflowRecord`. Every method runs plain synchronous
 * `SELECT` statements with no `transaction()` write lock and no `AuditRepo` cleanup side effects.
 */
export class WorkflowRecordRepo {
  constructor(private readonly db: DatabaseSync) {}

  get(runId: string, observedAt = new Date().toISOString()): WorkflowRecord {
    const workflowRow = this.db
      .prepare(
        `SELECT id, group_id AS groupId, skill_id AS skillId, contract_version AS contractVersion,
          status, coordinator_bot_id AS coordinatorBotId, source_message_id AS sourceMessageId,
          budget_root_run_id AS budgetRootRunId, workflow_json AS workflow,
          created_at AS createdAt, updated_at AS updatedAt, finished_at AS finishedAt
        FROM group_workflow_runs WHERE id = ?`,
      )
      .get(runId) as Record<string, unknown> | undefined;

    if (workflowRow) {
      return this.buildWorkflowRun(workflowRow, runId, observedAt);
    }

    const runRow = this.db
      .prepare(
        `SELECT id, bot_id AS botId, kind, status, group_id AS groupId,
          conversation_id AS conversationId, user_message_id AS userMessageId,
          cycle_id AS cycleId, trigger_key AS triggerKey,
          created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt
        FROM runs WHERE id = ?`,
      )
      .get(runId) as Record<string, unknown> | undefined;

    if (!runRow) {
      return WorkflowRecordSchema.parse({
        schemaVersion: WORKFLOW_RECORD_SCHEMA_VERSION,
        observedAt,
        queriedRunId: runId,
        kind: "not_found",
        reason: "no_record",
      });
    }

    return this.buildLaunchRunOrNotWorkflow(runRow, runId, observedAt);
  }

  private buildWorkflowRun(
    row: Record<string, unknown>,
    queriedRunId: string,
    observedAt: string,
  ): WorkflowRecord {
    const workflowRunId = String(row.id);
    const groupId = String(row.groupId);
    const sourceMessageId = String(row.sourceMessageId);
    const coordinatorBotId = String(row.coordinatorBotId);
    const createdAt = String(row.createdAt);
    const updatedAt = String(row.updatedAt);
    const finishedAt = row.finishedAt === null ? null : String(row.finishedAt);
    const budgetRootRunId = row.budgetRootRunId === null ? null : String(row.budgetRootRunId);
    const parsedWorkflow = parseJson(row.workflow);
    const workflow = isRecord(parsedWorkflow) ? parsedWorkflow : {};
    const source = isRecord(workflow.source) ? workflow.source : undefined;
    const sourceKind =
      source?.kind === "contract" ? "contract" : source?.kind === "dynamic" ? "dynamic" : "unknown";

    const sourceMessage = this.db
      .prepare("SELECT conversation_id AS conversationId FROM messages WHERE id = ?")
      .get(sourceMessageId) as Record<string, unknown> | undefined;
    const conversationId =
      typeof sourceMessage?.conversationId === "string" ? sourceMessage.conversationId : null;

    let launchRunId: string | null;
    let definition: WorkflowRecordDefinition;
    if (sourceKind === "contract") {
      launchRunId = workflowRunId;
      definition = {
        kind: "contract",
        skillId: String(row.skillId),
        version: row.contractVersion === null ? null : Number(row.contractVersion),
      };
    } else if (sourceKind === "dynamic" && budgetRootRunId) {
      const launchRow = this.db
        .prepare("SELECT id, user_message_id AS userMessageId FROM runs WHERE id = ?")
        .get(budgetRootRunId) as Record<string, unknown> | undefined;
      if (launchRow) {
        launchRunId = String(launchRow.id);
        const template =
          typeof launchRow.userMessageId === "string"
            ? this.savedPlanTemplate(launchRow.userMessageId)
            : undefined;
        definition = template
          ? { kind: "saved_plan", skillId: template.skillId, version: template.version }
          : { kind: "dynamic" };
      } else {
        launchRunId = null;
        definition = { kind: "unavailable" };
      }
    } else {
      launchRunId = null;
      definition = { kind: "unavailable" };
    }

    return WorkflowRecordSchema.parse({
      schemaVersion: WORKFLOW_RECORD_SCHEMA_VERSION,
      observedAt,
      queriedRunId,
      kind: "workflow_run",
      workflowRunId,
      groupId,
      conversationId,
      definition,
      start: {
        launchRunId,
        sourceMessageId,
        createdAt,
      },
      status: GroupWorkflowRunStatusSchema.parse(row.status),
      stoppedReason: stoppedReasonOf(workflow),
      finishedAt,
      recordUpdatedAt: updatedAt,
      stepCounts: this.stepCounts(workflowRunId),
      conclusion: this.conclusion(groupId, createdAt, coordinatorBotId, workflowRunId),
      supersession:
        sourceKind === "dynamic"
          ? this.supersession(groupId, workflowRunId)
          : { replacesWorkflowRunId: null, replacedByWorkflowRunId: null },
      acceptanceRelaxation: relaxationOf(workflow),
    });
  }

  private buildLaunchRunOrNotWorkflow(
    row: Record<string, unknown>,
    queriedRunId: string,
    observedAt: string,
  ): WorkflowRecord {
    const runId = String(row.id);
    const userMessageId = row.userMessageId === null ? null : String(row.userMessageId);
    const userLaunch = isUserLaunchTrigger(row);
    const savedTemplate = userMessageId ? this.savedPlanTemplate(userMessageId) : undefined;

    if (savedTemplate) {
      const linkedRows = this.db
        .prepare(WORKFLOW_RECORD_QUERIES.linkedWorkflowRuns)
        .all(runId, WORKFLOW_RECORD_LINKED_LIMIT + 1) as Record<string, unknown>[];
      // Follow-up runs (ask_bot, continuations, wakes, plan-limit choices) inherit user_message_id;
      // only the original launch turn or a run that became a dynamic workflow's budget root qualifies.
      if (userLaunch || linkedRows.length > 0) {
        const linkedTruncated = linkedRows.length > WORKFLOW_RECORD_LINKED_LIMIT;
        const linkedWorkflowRuns = linkedRows
          .slice(0, WORKFLOW_RECORD_LINKED_LIMIT)
          .map((item) => ({
            workflowRunId: String(item.id),
            status: GroupWorkflowRunStatusSchema.parse(item.status),
            createdAt: String(item.createdAt),
          }));
        return WorkflowRecordSchema.parse({
          schemaVersion: WORKFLOW_RECORD_SCHEMA_VERSION,
          observedAt,
          queriedRunId,
          kind: "launch_run",
          launchKind: "saved_plan",
          definition: {
            kind: "saved_plan",
            skillId: savedTemplate.skillId,
            version: savedTemplate.version,
          },
          run: this.launchRunSummary(row),
          linkedWorkflowRuns,
          linkedTruncated,
          conclusion: { state: "not_applicable" },
        });
      }
    }

    const kind = String(row.kind);
    const isStepTrigger =
      typeof row.triggerKey === "string" && row.triggerKey.startsWith("group-workflow:");
    const eligibleSingleRun =
      !isStepTrigger &&
      (row.groupId !== null
        ? kind === "chat" && userLaunch
        : kind === "chat" || kind === "routine");

    if (eligibleSingleRun) {
      const recoveryRow = this.db
        .prepare(
          "SELECT workflow_json AS workflow, resumed_from AS resumedFrom FROM run_recovery WHERE run_id = ?",
        )
        .get(runId) as Record<string, unknown> | undefined;
      const parsedRecovery =
        recoveryRow && recoveryRow.resumedFrom === null
          ? RunWorkflowSchema.safeParse(parseJson(recoveryRow.workflow))
          : undefined;
      if (parsedRecovery?.success) {
        return WorkflowRecordSchema.parse({
          schemaVersion: WORKFLOW_RECORD_SCHEMA_VERSION,
          observedAt,
          queriedRunId,
          kind: "launch_run",
          launchKind: "single_run",
          definition: {
            kind: "contract",
            skillId: parsedRecovery.data.skillId,
            version: parsedRecovery.data.version,
          },
          run: this.launchRunSummary(row),
          linkedWorkflowRuns: [],
          linkedTruncated: false,
          conclusion: { state: "not_applicable" },
        });
      }
    }

    return WorkflowRecordSchema.parse({
      schemaVersion: WORKFLOW_RECORD_SCHEMA_VERSION,
      observedAt,
      queriedRunId,
      kind: "not_found",
      reason: "not_a_workflow",
    });
  }

  private launchRunSummary(row: Record<string, unknown>) {
    return {
      runId: String(row.id),
      status: RunSchema.shape.status.parse(row.status),
      groupId: row.groupId === null ? null : String(row.groupId),
      conversationId: String(row.conversationId),
      createdAt: String(row.createdAt),
      startedAt: row.startedAt === null ? null : String(row.startedAt),
      finishedAt: row.finishedAt === null ? null : String(row.finishedAt),
    };
  }

  private savedPlanTemplate(
    messageId: string,
  ): { skillId: string; version: number | null } | undefined {
    const row = this.db
      .prepare(
        "SELECT json_extract(usage, '$.groupPlanTemplate') AS template FROM messages WHERE id = ?",
      )
      .get(messageId) as Record<string, unknown> | undefined;
    const parsed = StoredPlanTemplateSchema.safeParse(parseJson(row?.template));
    if (!parsed.success) return undefined;
    return { skillId: parsed.data.skillId, version: parsed.data.version ?? null };
  }

  private stepCounts(workflowRunId: string): WorkflowRecordStepCounts {
    const counts = emptyStepCounts();
    const rows = this.db.prepare(WORKFLOW_RECORD_QUERIES.stepCounts).all(workflowRunId) as Record<
      string,
      unknown
    >[];
    for (const item of rows) {
      const n = Number(item.count);
      counts.total += n;
      switch (item.status) {
        case "waiting":
          counts.waiting += n;
          break;
        case "ready":
          counts.ready += n;
          break;
        case "running":
          counts.running += n;
          break;
        case "passed":
          counts.passed += n;
          break;
        case "failed":
          counts.failed += n;
          break;
        case "blocked":
          counts.blocked += n;
          break;
        case "skipped":
          counts.skipped += n;
          break;
      }
    }
    return counts;
  }

  private conclusion(
    groupId: string,
    createdAt: string,
    coordinatorBotId: string,
    workflowRunId: string,
  ): WorkflowRecordConclusion {
    const row = this.db
      .prepare(WORKFLOW_RECORD_QUERIES.conclusion)
      .get(groupId, createdAt, coordinatorBotId, workflowRunId) as
      | Record<string, unknown>
      | undefined;

    if (!row) return { state: "absent" };
    const parsed = GroupPlanConclusionSchema.safeParse(parseJson(row.fact));
    if (!parsed.success || parsed.data.workflowRunId !== workflowRunId) {
      return { state: "invalid" };
    }
    return {
      state: "present",
      outcome: parsed.data.outcome,
      messageId: String(row.id),
      recordedAt: String(row.createdAt),
    };
  }

  private supersession(groupId: string, workflowRunId: string): WorkflowRecordSupersession {
    const replacesRow = this.db
      .prepare(WORKFLOW_RECORD_QUERIES.replaces)
      .get(groupId, workflowRunId) as Record<string, unknown> | undefined;
    const replaces = IdSchema.safeParse(replacesRow?.replaces);

    const replacedByRow = this.db
      .prepare(WORKFLOW_RECORD_QUERIES.replacedBy)
      .get(groupId, workflowRunId) as Record<string, unknown> | undefined;
    const replacedBy = IdSchema.safeParse(replacedByRow?.replacedBy);

    return {
      replacesWorkflowRunId: replaces.success ? replaces.data : null,
      replacedByWorkflowRunId: replacedBy.success ? replacedBy.data : null,
    };
  }
}
