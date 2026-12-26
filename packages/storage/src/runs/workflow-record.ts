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

const CONCLUSION_SCAN_LIMIT = 5_000;

const replacementCards = `FROM conversations c JOIN messages m ON m.conversation_id = c.id
    JOIN group_workflow_runs p ON p.id = json_extract(m.usage, '$.groupPlan.replacesWorkflowRunId')
      AND p.group_id = c.group_id AND json_extract(p.workflow_json, '$.source.kind') = 'dynamic'
    JOIN group_workflow_runs n ON n.id = json_extract(m.usage, '$.groupPlan.id')
      AND n.group_id = c.group_id AND json_extract(n.workflow_json, '$.source.kind') = 'dynamic'
      AND n.id <> p.id
    WHERE c.group_id = ? AND c.kind = 'group'
      AND json_extract(m.usage, '$.groupPlan.cycleId') IS NOT NULL`;

// A resumed replacement can change cycles while its card retains the origin run's cycle.
const cardOfCycle = `json_extract(m.usage, '$.groupPlan.cycleId') IN (
        n.cycle_id, (SELECT cycle_id FROM runs
          WHERE id = json_extract(n.workflow_json, '$.source.originRunId') AND group_id = n.group_id)
      )`;

// Old runs are cleaned up; then the origin run's id on the card decides.
const cardOfRemovedOrigin = `NOT EXISTS (SELECT 1 FROM runs
        WHERE id = json_extract(n.workflow_json, '$.source.originRunId'))
      AND json_extract(m.usage, '$.groupPlan.originRunId')
        = json_extract(n.workflow_json, '$.source.originRunId')`;

// Two searches instead of one OR, so that the cycle keeps narrowing the first by its index.
const replacementLink = (found: "p" | "n", known: "p" | "n", name: string) =>
  `SELECT ${found}.id AS ${name}, m.rowid AS card ${replacementCards}
      AND ${cardOfCycle} AND ${known}.id = ?
    UNION ALL
    SELECT ${found}.id AS ${name}, m.rowid AS card ${replacementCards}
      AND ${cardOfRemovedOrigin} AND ${known}.id = ?
    ORDER BY card DESC LIMIT 1`;

// Walk each topic's time index before sorting hits. Count all candidates, even on a miss.
const conclusionQuery = (after: boolean) => `WITH candidates AS MATERIALIZED (
      SELECT CASE WHEN m.status = 'done' AND m.bot_id = ?
        AND json_extract(m.usage, '$.groupPlanConclusion.workflowRunId') = ?
        THEN m.rowid END AS hit
      FROM conversations c JOIN messages m ON m.conversation_id = c.id
      WHERE c.group_id = ? AND c.kind = 'group' AND m.created_at ${after ? ">=" : "<"} ?
      ORDER BY c.created_at ${after ? "" : "DESC"}, c.rowid ${after ? "" : "DESC"}, m.created_at ${after ? "" : "DESC"}, m.rowid ${after ? "" : "DESC"} LIMIT ${CONCLUSION_SCAN_LIMIT}
    )
    SELECT m.id, m.created_at AS createdAt, scanned,
      json_extract(m.usage, '$.groupPlanConclusion') AS fact
    FROM (SELECT count(*) AS scanned FROM candidates)
    LEFT JOIN candidates ON hit IS NOT NULL
    LEFT JOIN messages m ON m.rowid = hit
    ORDER BY m.created_at, m.rowid LIMIT 1`;

/** Exported so tests can verify `EXPLAIN QUERY PLAN` against the exact production SQL. */
export const WORKFLOW_RECORD_QUERIES = {
  conclusion: conclusionQuery(true),
  // The clock may have been set back while the workflow ran.
  conclusionBefore: conclusionQuery(false),
  stepCounts:
    "SELECT status, COUNT(*) AS count FROM group_workflow_steps WHERE workflow_run_id = ? GROUP BY status",
  linkedWorkflowRuns: `SELECT id, status, created_at AS createdAt
    FROM group_workflow_runs
    WHERE budget_root_run_id = ? AND group_id = ?
      AND json_extract(workflow_json, '$.source.kind') = 'dynamic'
    ORDER BY created_at, rowid
    LIMIT ?`,
  replaces: replacementLink("p", "n", "replaces"),
  replacedBy: replacementLink("n", "p", "replacedBy"),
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
          status, cycle_id AS cycleId, coordinator_bot_id AS coordinatorBotId,
          source_message_id AS sourceMessageId, budget_root_run_id AS budgetRootRunId,
          workflow_json AS workflow,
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
    const cycleId = String(row.cycleId);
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
      .prepare(
        `SELECT m.conversation_id AS conversationId FROM messages m
          JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ? AND c.group_id = ?`,
      )
      .get(sourceMessageId, groupId) as Record<string, unknown> | undefined;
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
        .prepare(
          "SELECT id, user_message_id AS userMessageId FROM runs WHERE id = ? AND group_id = ?",
        )
        .get(budgetRootRunId, groupId) as Record<string, unknown> | undefined;
      if (launchRow) {
        launchRunId = String(launchRow.id);
        // A verification that started by itself shares the budget, but it isn't the saved plan.
        const automatic =
          isRecord(workflow.progress) && workflow.progress.implementation !== undefined;
        const template =
          !automatic && typeof launchRow.userMessageId === "string"
            ? this.savedPlanTemplate(launchRow.userMessageId, groupId)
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
      conclusion: this.conclusion(
        groupId,
        createdAt,
        finishedAt,
        coordinatorBotId,
        workflowRunId,
        cycleId,
      ),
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
    const groupId = row.groupId === null ? null : String(row.groupId);
    const userLaunch = isUserLaunchTrigger(row);
    const savedTemplate =
      userMessageId && groupId ? this.savedPlanTemplate(userMessageId, groupId) : undefined;

    if (savedTemplate) {
      const linkedRows = this.db
        .prepare(WORKFLOW_RECORD_QUERIES.linkedWorkflowRuns)
        .all(runId, groupId, WORKFLOW_RECORD_LINKED_LIMIT + 1) as Record<string, unknown>[];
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
    groupId: string,
  ): { skillId: string; version: number | null } | undefined {
    const row = this.db
      .prepare(
        `SELECT json_extract(m.usage, '$.groupPlanTemplate') AS template FROM messages m
          JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ? AND c.group_id = ?`,
      )
      .get(messageId, groupId) as Record<string, unknown> | undefined;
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
    finishedAt: string | null,
    coordinatorBotId: string,
    workflowRunId: string,
    cycleId: string,
  ): WorkflowRecordConclusion {
    const search = (query: string) =>
      this.db.prepare(query).get(coordinatorBotId, workflowRunId, groupId, createdAt) as Record<
        string,
        unknown
      >;
    let row = search(WORKFLOW_RECORD_QUERIES.conclusion);
    if (row.fact === null) {
      if (row.scanned === CONCLUSION_SCAN_LIMIT) return { state: "invalid" };
      row = search(WORKFLOW_RECORD_QUERIES.conclusionBefore);
      if (row.fact === null) {
        // Too many older messages to look at all of them: a finished one may still have its conclusion.
        return finishedAt !== null && row.scanned === CONCLUSION_SCAN_LIMIT
          ? { state: "invalid" }
          : { state: "absent" };
      }
    }
    const parsed = GroupPlanConclusionSchema.safeParse(parseJson(row.fact));
    if (
      !parsed.success ||
      parsed.data.workflowRunId !== workflowRunId ||
      parsed.data.cycleId !== cycleId
    ) {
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
    const search = (query: string) => {
      const statement = this.db.prepare(query);
      // Both halves of the query take the group and the workflow.
      return (id: string) => statement.get(groupId, id, groupId, id);
    };
    const previous = search(WORKFLOW_RECORD_QUERIES.replaces);
    const next = search(WORKFLOW_RECORD_QUERIES.replacedBy);
    const replaces = IdSchema.safeParse(previous(workflowRunId)?.replaces);
    const replacedBy = IdSchema.safeParse(next(workflowRunId)?.replacedBy);

    // Conflicting cards can name multiple neighbors, but the record has one slot per direction.
    return {
      replacesWorkflowRunId:
        replaces.success && next(replaces.data)?.replacedBy === workflowRunId
          ? replaces.data
          : null,
      replacedByWorkflowRunId:
        replacedBy.success && previous(replacedBy.data)?.replaces === workflowRunId
          ? replacedBy.data
          : null,
    };
  }
}
