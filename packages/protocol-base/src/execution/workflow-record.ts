import { z } from "zod";
import { IdSchema } from "../core/ids.ts";
import { GroupPlanStopReasonSchema } from "../groups/dynamic-plan.ts";
import { GroupWorkflowRunStatusSchema } from "../groups/workflow.ts";
import { RunSchema } from "./runs.ts";

export const WORKFLOW_RECORD_SCHEMA_VERSION = 1 as const;
export const WORKFLOW_RECORD_LINKED_LIMIT = 20;

const count = z.number().int().nonnegative().safe();
const skillIdSchema = z.string().min(1).max(200);

export const WorkflowRecordDefinitionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("contract"),
    skillId: skillIdSchema,
    version: z.number().int().positive().nullable(),
  }),
  z.strictObject({
    kind: z.literal("saved_plan"),
    skillId: skillIdSchema,
    version: z.number().int().positive().nullable(),
  }),
  z.strictObject({ kind: z.literal("dynamic") }),
  z.strictObject({ kind: z.literal("unavailable") }),
]);
export type WorkflowRecordDefinition = z.infer<typeof WorkflowRecordDefinitionSchema>;

export const WorkflowRecordStepCountsSchema = z.strictObject({
  total: count,
  waiting: count,
  ready: count,
  running: count,
  passed: count,
  failed: count,
  blocked: count,
  skipped: count,
});
export type WorkflowRecordStepCounts = z.infer<typeof WorkflowRecordStepCountsSchema>;

export const WorkflowRecordConclusionSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("present"),
    outcome: z.enum(["completed", "incomplete"]),
    messageId: IdSchema,
    recordedAt: z.iso.datetime(),
  }),
  z.strictObject({ state: z.literal("absent") }),
  z.strictObject({ state: z.literal("invalid") }),
]);
export type WorkflowRecordConclusion = z.infer<typeof WorkflowRecordConclusionSchema>;

export const WorkflowRecordRelaxationCountsSchema = z.strictObject({
  method: count,
  check: count,
  output: count,
});
export type WorkflowRecordRelaxationCounts = z.infer<typeof WorkflowRecordRelaxationCountsSchema>;

export const WorkflowRecordRelaxationSchema = z.strictObject({
  relaxed: z.boolean(),
  counts: WorkflowRecordRelaxationCountsSchema.nullable(),
});
export type WorkflowRecordRelaxation = z.infer<typeof WorkflowRecordRelaxationSchema>;

export const WorkflowRecordSupersessionSchema = z.strictObject({
  replacesWorkflowRunId: IdSchema.nullable(),
  replacedByWorkflowRunId: IdSchema.nullable(),
});
export type WorkflowRecordSupersession = z.infer<typeof WorkflowRecordSupersessionSchema>;

const baseFields = {
  schemaVersion: z.literal(WORKFLOW_RECORD_SCHEMA_VERSION),
  observedAt: z.iso.datetime(),
  queriedRunId: IdSchema,
};

export const WorkflowRunRecordSchema = z.strictObject({
  ...baseFields,
  kind: z.literal("workflow_run"),
  workflowRunId: IdSchema,
  groupId: IdSchema,
  conversationId: IdSchema.nullable(),
  definition: WorkflowRecordDefinitionSchema,
  start: z.strictObject({
    launchRunId: IdSchema.nullable(),
    sourceMessageId: IdSchema,
    createdAt: z.iso.datetime(),
  }),
  status: GroupWorkflowRunStatusSchema,
  stoppedReason: GroupPlanStopReasonSchema,
  finishedAt: z.iso.datetime().nullable(),
  recordUpdatedAt: z.iso.datetime(),
  stepCounts: WorkflowRecordStepCountsSchema,
  conclusion: WorkflowRecordConclusionSchema,
  supersession: WorkflowRecordSupersessionSchema,
  acceptanceRelaxation: WorkflowRecordRelaxationSchema,
});
export type WorkflowRunRecord = z.infer<typeof WorkflowRunRecordSchema>;

export const LaunchRunLinkedWorkflowSchema = z.strictObject({
  workflowRunId: IdSchema,
  status: GroupWorkflowRunStatusSchema,
  createdAt: z.iso.datetime(),
});
export type LaunchRunLinkedWorkflow = z.infer<typeof LaunchRunLinkedWorkflowSchema>;

export const LaunchRunRecordSchema = z.strictObject({
  ...baseFields,
  kind: z.literal("launch_run"),
  launchKind: z.enum(["saved_plan", "single_run"]),
  definition: WorkflowRecordDefinitionSchema,
  run: z.strictObject({
    runId: IdSchema,
    status: RunSchema.shape.status,
    groupId: IdSchema.nullable(),
    conversationId: IdSchema,
    createdAt: z.iso.datetime(),
    startedAt: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
  }),
  linkedWorkflowRuns: z.array(LaunchRunLinkedWorkflowSchema).max(WORKFLOW_RECORD_LINKED_LIMIT),
  linkedTruncated: z.boolean(),
  conclusion: z.strictObject({ state: z.literal("not_applicable") }),
});
export type LaunchRunRecord = z.infer<typeof LaunchRunRecordSchema>;

export const NotFoundWorkflowRecordSchema = z.strictObject({
  ...baseFields,
  kind: z.literal("not_found"),
  reason: z.enum(["no_record", "not_a_workflow"]),
});
export type NotFoundWorkflowRecord = z.infer<typeof NotFoundWorkflowRecordSchema>;

/**
 * Versioned read-only record for one fixed workflow run or workflow launch run.
 * Contains only IDs, enums, timestamps, and scalar counts — never chat text, file contents,
 * prompts, or per-step details — and never falls back to a different run.
 */
export const WorkflowRecordSchema = z.discriminatedUnion("kind", [
  WorkflowRunRecordSchema,
  LaunchRunRecordSchema,
  NotFoundWorkflowRecordSchema,
]);
export type WorkflowRecord = z.infer<typeof WorkflowRecordSchema>;

export const WorkflowRecordMethods = {
  /**
   * Read-only lookup for a single existing workflow run (or workflow launch run) by ID.
   * Never starts, resumes, retries, or modifies workflow, approval, or execution state, and
   * never follows a replacement to return a different run.
   */
  "runs.workflowRecord": {
    params: z.strictObject({ runId: IdSchema }),
    result: WorkflowRecordSchema,
  },
} as const;
