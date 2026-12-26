import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BotsRepo,
  ConversationsRepo,
  GroupsRepo,
  GroupTasksRepo,
  GroupWorkflowsRepo,
  MessagesRepo,
  openDatabase,
  RunRecoveryRepo,
  RunsRepo,
  resolveDataDir,
  runMigrations,
  WORKFLOW_RECORD_QUERIES,
  WorkflowRecordRepo,
} from "../src/index.ts";

let dir: string;
let db: DatabaseSync;
let bots: BotsRepo;
let conversations: ConversationsRepo;
let groups: GroupsRepo;
let tasks: GroupTasksRepo;
let messages: MessagesRepo;
let runs: RunsRepo;
let recovery: RunRecoveryRepo;
let workflows: GroupWorkflowsRepo;
let records: WorkflowRecordRepo;

function totalChanges(database: DatabaseSync): number {
  const row = database.prepare("SELECT total_changes() AS n").get() as { n: number };
  return Number(row.n);
}

function createBot(name: string) {
  return bots.create({
    name,
    isMain: false,
    avatarShape: "blob",
    avatarColor: "orange",
    avatarEyes: "marks",
    modelProvider: null,
    modelId: null,
    thinkingLevel: "off",
    systemPrompt: "",
  });
}

function createGroupFixture() {
  const coordinator = createBot("Coordinator");
  const worker = createBot("Worker");
  const group = groups.create({
    name: "Ops",
    coordinatorBotId: coordinator.id,
    botIds: [coordinator.id, worker.id],
  });
  return { coordinator, worker, group };
}

function createRunRow(input: {
  botId: string;
  conversationId: string;
  groupId: string | null;
  userMessageId: string | null;
  cycleId?: string | null;
  status?: "queued" | "running" | "waiting" | "done" | "error" | "aborted";
  kind?: "chat" | "group_task" | "wake" | "routine";
  taskId?: string | null;
  triggerKey?: string | null;
}) {
  const assistant = messages.create({
    conversationId: input.conversationId,
    botId: input.botId,
    role: "assistant",
    content: "",
    status: "done",
  });
  const created = runs.create({
    id: randomUUID(),
    botId: input.botId,
    conversationId: input.conversationId,
    groupId: input.groupId,
    kind: input.kind ?? "chat",
    messageId: assistant.id,
    userMessageId: input.userMessageId,
    taskId: input.taskId ?? null,
    cycleId: input.cycleId ?? null,
    parentRunId: null,
    afterRunId: null,
    triggerKey: input.triggerKey ?? null,
    automatic: false,
    ancestry: [],
  });
  if (input.status && input.status !== "queued") {
    const now = new Date().toISOString();
    db.prepare(
      "UPDATE runs SET status=?, started_at=COALESCE(started_at,?), finished_at=CASE WHEN ? IN ('done','error','aborted') THEN ? ELSE NULL END WHERE id=?",
    ).run(input.status, now, input.status, now, created.id);
  }
  return created;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pibot-workflow-record-"));
  const dataDir = resolveDataDir({
    platform: process.platform,
    env: { PIBOT_DATA_DIR: dir },
    homedir: dir,
    dev: true,
  });
  db = openDatabase(join(dataDir, "pibot.db"));
  runMigrations(db);
  bots = new BotsRepo(db);
  conversations = new ConversationsRepo(db);
  groups = new GroupsRepo(db);
  tasks = new GroupTasksRepo(db, (value) => value);
  messages = new MessagesRepo(db);
  runs = new RunsRepo(db);
  recovery = new RunRecoveryRepo(db);
  workflows = new GroupWorkflowsRepo(db);
  records = new WorkflowRecordRepo(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("WorkflowRecordRepo", () => {
  it("finds a delayed contract conclusion past unrelated messages without DB mutations", () => {
    const { coordinator, worker, group } = createGroupFixture();
    const skillId = randomUUID();
    const cycleId = randomUUID();
    const sourceMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "run contract",
      status: "done",
    });
    const workflowId = randomUUID();
    const stepRun = createRunRow({
      botId: worker.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: sourceMsg.id,
      status: "done",
      kind: "group_task",
      triggerKey: `group-workflow:${workflowId}:s1:1`,
    });
    workflows.create({
      id: workflowId,
      groupId: group.id,
      skillId,
      contractVersion: 3,
      status: "passed",
      initiatorBotId: coordinator.id,
      coordinatorBotId: coordinator.id,
      cycleId,
      sourceMessageId: sourceMsg.id,
      budgetRootRunId: stepRun.id,
      workflow: {
        source: { kind: "contract", skillId, version: 3 },
        name: "Daily check",
        contract: { steps: [{ id: "s1" }, { id: "s2" }] },
        inputs: [],
      },
    });
    workflows.createStep({
      workflowRunId: workflowId,
      stepId: "s1",
      status: "passed",
      attempt: 1,
      taskId: null,
      executionRunId: stepRun.id,
      deliverables: [],
      ownerBotId: worker.id,
      decisionMessageId: null,
    });
    workflows.createStep({
      workflowRunId: workflowId,
      stepId: "s2",
      status: "skipped",
      attempt: 0,
      taskId: null,
      executionRunId: null,
      deliverables: [],
      ownerBotId: worker.id,
      decisionMessageId: null,
    });
    workflows.updateRun(workflowId, "passed");

    const now = Date.now();
    messages.create({
      conversationId: group.conversationId,
      botId: coordinator.id,
      role: "assistant",
      content: "finished",
      status: "done",
      createdAt: new Date(now + 1).toISOString(),
      usage: { groupWorkflowStatus: { workflowRunId: workflowId } },
    });
    for (const [botId, status, id] of [
      [worker.id, "done", workflowId],
      [coordinator.id, "error", workflowId],
      [coordinator.id, "done", randomUUID()],
    ] as const) {
      messages.create({
        conversationId: group.conversationId,
        botId,
        role: "assistant",
        content: "unrelated",
        status,
        createdAt: new Date(now + 2).toISOString(),
        usage: { groupPlanConclusion: { workflowRunId: id, cycleId, outcome: "incomplete" } },
      });
    }
    const conclusionMsg = messages.create({
      conversationId: group.conversationId,
      botId: coordinator.id,
      role: "assistant",
      content: "done",
      status: "done",
      createdAt: new Date(now + 3).toISOString(),
      usage: {
        groupPlanConclusion: {
          workflowRunId: workflowId,
          cycleId,
          outcome: "completed",
        },
      },
    });

    const before = totalChanges(db);
    const result = records.get(workflowId);
    expect(totalChanges(db)).toBe(before);

    expect(result).toMatchObject({
      schemaVersion: 1,
      queriedRunId: workflowId,
      kind: "workflow_run",
      workflowRunId: workflowId,
      groupId: group.id,
      conversationId: group.conversationId,
      definition: { kind: "contract", skillId, version: 3 },
      start: { launchRunId: workflowId, sourceMessageId: sourceMsg.id },
      status: "passed",
      stoppedReason: null,
      stepCounts: {
        total: 2,
        waiting: 0,
        ready: 0,
        running: 0,
        passed: 1,
        failed: 0,
        blocked: 0,
        skipped: 1,
      },
      conclusion: {
        state: "present",
        outcome: "completed",
        messageId: conclusionMsg.id,
      },
      supersession: { replacesWorkflowRunId: null, replacedByWorkflowRunId: null },
      acceptanceRelaxation: { relaxed: false, counts: { method: 0, check: 0, output: 0 } },
    });

    // Querying the contract step's execution run ID must NOT masquerade as a launch_run.
    expect(records.get(stepRun.id)).toMatchObject({
      kind: "not_found",
      reason: "not_a_workflow",
      queriedRunId: stepRun.id,
    });
  });

  it("reports failed (user_stopped / detached), waiting, and unreadable provenance runs accurately", () => {
    const { coordinator, group } = createGroupFixture();
    const skillId = randomUUID();
    const sourceMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "run",
      status: "done",
    });

    const stoppedId = randomUUID();
    workflows.create({
      id: stoppedId,
      groupId: group.id,
      skillId,
      contractVersion: 1,
      status: "failed",
      initiatorBotId: coordinator.id,
      coordinatorBotId: coordinator.id,
      cycleId: randomUUID(),
      sourceMessageId: sourceMsg.id,
      budgetRootRunId: null,
      workflow: {
        source: { kind: "contract", skillId, version: 1 },
        progress: { stoppedReason: "user_stopped", steps: {} },
      },
    });
    workflows.updateRun(stoppedId, "failed");

    expect(records.get(stoppedId)).toMatchObject({
      kind: "workflow_run",
      status: "failed",
      stoppedReason: "user_stopped",
      conclusion: { state: "absent" },
    });

    const waitingId = randomUUID();
    workflows.create({
      id: waitingId,
      groupId: group.id,
      skillId,
      contractVersion: null,
      status: "waiting",
      initiatorBotId: coordinator.id,
      coordinatorBotId: coordinator.id,
      cycleId: randomUUID(),
      sourceMessageId: sourceMsg.id,
      budgetRootRunId: null,
      workflow: {
        source: { kind: "contract", skillId, version: null },
        progress: { steps: {} },
      },
    });

    expect(records.get(waitingId)).toMatchObject({
      kind: "workflow_run",
      status: "waiting",
      stoppedReason: null,
      finishedAt: null,
      conclusion: { state: "absent" },
    });

    // Unreadable / unknown source.kind must report unavailable rather than contract.
    const unknownSourceId = randomUUID();
    workflows.create({
      id: unknownSourceId,
      groupId: group.id,
      skillId,
      contractVersion: 1,
      status: "passed",
      initiatorBotId: coordinator.id,
      coordinatorBotId: coordinator.id,
      cycleId: randomUUID(),
      sourceMessageId: sourceMsg.id,
      budgetRootRunId: null,
      workflow: { source: { kind: "legacy_unknown" } },
    });
    expect(records.get(unknownSourceId)).toMatchObject({
      kind: "workflow_run",
      start: { launchRunId: null, sourceMessageId: sourceMsg.id },
      definition: { kind: "unavailable" },
    });
  });

  it("uses the first matching conclusion after a topic switch and clock rollback", () => {
    const { coordinator, group } = createGroupFixture();
    const skillId = randomUUID();
    const cycleId = randomUUID();
    const sourceMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "start",
      status: "done",
    });
    const wfId = randomUUID();
    workflows.create({
      id: wfId,
      groupId: group.id,
      skillId,
      contractVersion: 2,
      status: "passed",
      initiatorBotId: coordinator.id,
      coordinatorBotId: coordinator.id,
      cycleId,
      sourceMessageId: sourceMsg.id,
      budgetRootRunId: null,
      workflow: { source: { kind: "contract", skillId, version: 2 } },
    });
    workflows.updateRun(wfId, "passed");

    db.prepare("UPDATE group_workflow_runs SET finished_at = ? WHERE id = ?").run(
      "2000-01-01T00:00:00.000Z",
      wfId,
    );
    const secondTopic = conversations.createGroup(group.id);
    const now = Date.now();
    for (const offset of [1, 2]) {
      messages.create({
        conversationId: secondTopic.id,
        role: "user",
        content: "follow-up",
        status: "done",
        createdAt: new Date(now + offset).toISOString(),
      });
    }
    const movedConclusion = messages.create({
      conversationId: secondTopic.id,
      botId: coordinator.id,
      role: "assistant",
      content: "summary",
      status: "done",
      createdAt: new Date(now + 3).toISOString(),
      usage: {
        groupPlanConclusion: {
          workflowRunId: wfId,
          cycleId,
          outcome: "incomplete",
        },
      },
    });

    expect(records.get(wfId)).toMatchObject({
      kind: "workflow_run",
      conversationId: group.conversationId,
      conclusion: {
        state: "present",
        outcome: "incomplete",
        messageId: movedConclusion.id,
      },
    });

    const newer = messages.create({
      conversationId: secondTopic.id,
      botId: coordinator.id,
      role: "assistant",
      content: "corrupt",
      status: "done",
      createdAt: new Date(now + 4).toISOString(),
      usage: {
        groupPlanConclusion: {
          workflowRunId: wfId,
          outcome: "unexpected_value",
        },
      },
    });

    expect(records.get(wfId)).toMatchObject({
      conclusion: { state: "present", messageId: movedConclusion.id },
    });
    messages.update(movedConclusion.id, { usage: null });
    expect(records.get(wfId)).toMatchObject({
      kind: "workflow_run",
      status: "passed",
      conclusion: { state: "invalid" },
    });

    messages.update(newer.id, {
      usage: {
        groupPlanConclusion: { workflowRunId: wfId, cycleId: randomUUID(), outcome: "completed" },
      },
    });
    expect(records.get(wfId)).toMatchObject({ conclusion: { state: "invalid" } });

    messages.update(newer.id, { usage: null });
    expect(records.get(wfId)).toMatchObject({ conclusion: { state: "absent" } });
    const beforeStart = messages.create({
      conversationId: group.conversationId,
      botId: coordinator.id,
      role: "assistant",
      content: "summary",
      status: "done",
      createdAt: new Date(now - 300_000).toISOString(),
      usage: { groupPlanConclusion: { workflowRunId: wfId, cycleId, outcome: "incomplete" } },
    });
    expect(records.get(wfId)).toMatchObject({
      conclusion: { state: "present", messageId: beforeStart.id },
    });
  });

  it("distinguishes an exhausted conclusion scan from absence and accepts a last-row hit", () => {
    const { coordinator, group } = createGroupFixture();
    const source = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "start",
      status: "done",
      createdAt: "2000-01-01T00:00:00.000Z",
    });
    const id = randomUUID();
    const cycleId = randomUUID();
    const workflow = workflows.create({
      id,
      groupId: group.id,
      skillId: id,
      contractVersion: 1,
      status: "passed",
      initiatorBotId: coordinator.id,
      coordinatorBotId: coordinator.id,
      cycleId,
      sourceMessageId: source.id,
      budgetRootRunId: null,
      workflow: { source: { kind: "contract", skillId: id, version: 1 } },
    });
    db.prepare(
      `WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<4999)
       INSERT INTO messages(id,conversation_id,role,content,status,created_at,updated_at)
       SELECT printf('00000000-0000-4000-8000-%012d', i), ?, 'user', 'noise', 'done', ?, ? FROM seq`,
    ).run(group.conversationId, workflow.createdAt, workflow.createdAt);
    expect(records.get(id)).toMatchObject({ conclusion: { state: "absent" } });

    const conclusion = {
      conversationId: group.conversationId,
      botId: coordinator.id,
      role: "assistant",
      content: "summary",
      createdAt: workflow.createdAt,
      usage: { groupPlanConclusion: { workflowRunId: id, cycleId, outcome: "completed" } },
    } as const;
    const last = messages.create({ ...conclusion, status: "error" });
    expect(records.get(id)).toMatchObject({ conclusion: { state: "invalid" } });
    messages.create({ ...conclusion, status: "done" });
    expect(records.get(id)).toMatchObject({ conclusion: { state: "invalid" } });
    messages.update(last.id, { status: "done" });
    expect(records.get(id)).toMatchObject({ conclusion: { state: "present", messageId: last.id } });
  });

  it("ignores both directions of cross-group replacement links on local cards", () => {
    const local = createGroupFixture();
    const other = createGroupFixture();
    const cycleId = randomUUID();
    const localId = randomUUID();
    const otherId = randomUUID();
    for (const [id, { group, coordinator }] of [
      [localId, local],
      [otherId, other],
    ] as const) {
      const source = messages.create({
        conversationId: group.conversationId,
        role: "user",
        content: "start",
        status: "done",
      });
      workflows.create({
        id,
        groupId: group.id,
        skillId: id,
        contractVersion: null,
        status: "cancelled",
        initiatorBotId: coordinator.id,
        coordinatorBotId: coordinator.id,
        cycleId,
        sourceMessageId: source.id,
        budgetRootRunId: null,
        workflow: { source: { kind: "dynamic", planId: id, originRunId: randomUUID() } },
      });
    }
    for (const [id, replacesWorkflowRunId] of [
      [localId, otherId],
      [otherId, localId],
    ] as const) {
      messages.create({
        conversationId: local.group.conversationId,
        botId: local.coordinator.id,
        role: "assistant",
        content: "replacement",
        status: "done",
        usage: { groupPlan: { id, cycleId, replacesWorkflowRunId } },
      });
    }
    expect(records.get(localId)).toMatchObject({
      supersession: { replacesWorkflowRunId: null, replacedByWorkflowRunId: null },
    });
  });

  it("handles saved_plan launches, A->B->C replans, unstarted replacement cards, follow-up runs, and deleted launch runs", () => {
    const { coordinator, worker, group } = createGroupFixture();
    const skillId = randomUUID();
    const cycleId = randomUUID();
    const templateMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "run saved plan",
      status: "done",
      usage: {
        groupPlanTemplate: {
          skillId,
          version: 4,
          name: "Saved release plan",
        },
      },
    });
    const launchRun = createRunRow({
      botId: coordinator.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: templateMsg.id,
      cycleId,
      triggerKey: `user:${cycleId}:${templateMsg.id}:${coordinator.id}`,
      status: "done",
    });

    // 0 linked workflow runs yet.
    expect(records.get(launchRun.id)).toMatchObject({
      kind: "launch_run",
      launchKind: "saved_plan",
      definition: { kind: "saved_plan", skillId, version: 4 },
      linkedWorkflowRuns: [],
      linkedTruncated: false,
      conclusion: { state: "not_applicable" },
    });

    // Follow-up runs that inherit templateMsg.id MUST NOT masquerade as saved_plan launches.
    const askBotWake = createRunRow({
      botId: worker.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: templateMsg.id,
      cycleId,
      kind: "wake",
      triggerKey: `wake:${cycleId}:ask_bot`,
      status: "done",
    });
    const continuationRun = createRunRow({
      botId: coordinator.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: templateMsg.id,
      cycleId,
      kind: "wake",
      triggerKey: `continuation:${cycleId}`,
      status: "done",
    });
    const planLimitChoice = createRunRow({
      botId: coordinator.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: templateMsg.id,
      cycleId,
      kind: "chat",
      triggerKey: `group-plan-choice:${randomUUID()}`,
      status: "done",
    });
    for (const nonLaunch of [askBotWake, continuationRun, planLimitChoice]) {
      expect(records.get(nonLaunch.id)).toMatchObject({
        kind: "not_found",
        reason: "not_a_workflow",
        queriedRunId: nonLaunch.id,
      });
    }

    // Production creates a separate plain user message as each workflow's sourceMessageId.
    const planSourceMsg = () =>
      messages.create({
        conversationId: group.conversationId,
        role: "user",
        content: "运行群工作流：Saved release plan",
        status: "done",
      });

    // A -> B -> C replan chain plus an unstarted replacement card D (not in group_workflow_runs).
    const planA = randomUUID();
    const planB = randomUUID();
    const planC = randomUUID();
    const unstartedD = randomUUID();
    const sourceA = planSourceMsg();
    const sourceB = planSourceMsg();
    const sourceC = planSourceMsg();

    for (const [id, status, sourceMsg] of [
      [planA, "cancelled", sourceA],
      [planB, "cancelled", sourceB],
      [planC, "passed", sourceC],
    ] as const) {
      workflows.create({
        id,
        groupId: group.id,
        skillId: id,
        contractVersion: null,
        status,
        initiatorBotId: coordinator.id,
        coordinatorBotId: coordinator.id,
        cycleId,
        sourceMessageId: sourceMsg.id,
        budgetRootRunId: launchRun.id,
        workflow: { source: { kind: "dynamic", planId: id, originRunId: launchRun.id } },
      });
      workflows.updateRun(id, status);
    }
    messages.create({
      conversationId: group.conversationId,
      botId: coordinator.id,
      role: "assistant",
      content: "plan A",
      status: "done",
      usage: { groupPlan: { id: planA, cycleId } },
    });
    messages.create({
      conversationId: group.conversationId,
      botId: coordinator.id,
      role: "assistant",
      content: "plan B",
      status: "done",
      usage: { groupPlan: { id: planB, cycleId, replacesWorkflowRunId: planA } },
    });
    const cardC = messages.create({
      conversationId: group.conversationId,
      botId: coordinator.id,
      role: "assistant",
      content: "plan C",
      status: "done",
      usage: { groupPlan: { id: planC, cycleId, replacesWorkflowRunId: planB } },
    });
    messages.create({
      conversationId: group.conversationId,
      botId: coordinator.id,
      role: "assistant",
      content: "unstarted card D",
      status: "done",
      usage: { groupPlan: { id: unstartedD, cycleId, replacesWorkflowRunId: planC } },
    });

    // Launch run lists all 3 linked runs without picking one.
    const launchAfter = records.get(launchRun.id);
    expect(launchAfter).toMatchObject({
      kind: "launch_run",
      launchKind: "saved_plan",
      linkedTruncated: false,
      conclusion: { state: "not_applicable" },
    });
    if (launchAfter.kind === "launch_run") {
      expect(launchAfter.linkedWorkflowRuns.map((item) => item.workflowRunId)).toEqual([
        planA,
        planB,
        planC,
      ]);
    }

    // A -> B -> C direct neighbors only; unstarted card D is ignored; A returns itself.
    expect(records.get(planA)).toMatchObject({
      kind: "workflow_run",
      workflowRunId: planA,
      definition: { kind: "saved_plan", skillId, version: 4 },
      start: { launchRunId: launchRun.id, sourceMessageId: sourceA.id },
      status: "cancelled",
      conclusion: { state: "absent" },
      supersession: { replacesWorkflowRunId: null, replacedByWorkflowRunId: planB },
    });
    expect(records.get(planB)).toMatchObject({
      kind: "workflow_run",
      workflowRunId: planB,
      supersession: { replacesWorkflowRunId: planA, replacedByWorkflowRunId: planC },
    });
    expect(records.get(planC)).toMatchObject({
      kind: "workflow_run",
      workflowRunId: planC,
      supersession: { replacesWorkflowRunId: planB, replacedByWorkflowRunId: null },
    });
    const expectReplacement = (linked: boolean) => {
      expect(records.get(planB)).toMatchObject({
        supersession: { replacedByWorkflowRunId: linked ? planC : null },
      });
      expect(records.get(planC)).toMatchObject({
        supersession: { replacesWorkflowRunId: linked ? planB : null },
      });
    };
    const resumedB = randomUUID();
    workflows.rebindCycle(planB, resumedB);
    expectReplacement(true);
    const resumedC = randomUUID();
    workflows.rebindCycle(planC, resumedC);
    expectReplacement(true);
    messages.update(cardC.id, {
      usage: { groupPlan: { id: planC, cycleId: resumedC, replacesWorkflowRunId: planB } },
    });
    expectReplacement(true);
    // A card matching only the predecessor's cycle is unrelated.
    messages.update(cardC.id, {
      usage: { groupPlan: { id: planC, cycleId: resumedB, replacesWorkflowRunId: planB } },
    });
    expectReplacement(false);
    // The origin run was cleaned up: its id on the card decides.
    const setOrigin = db.prepare(
      "UPDATE group_workflow_runs SET workflow_json = json_set(workflow_json, '$.source.originRunId', ?) WHERE id = ?",
    );
    const origin = (
      db
        .prepare(
          "SELECT json_extract(workflow_json, '$.source.originRunId') AS id FROM group_workflow_runs WHERE id = ?",
        )
        .get(planC) as { id: string }
    ).id;
    const cleanedUp = randomUUID();
    setOrigin.run(cleanedUp, planC);
    expectReplacement(false);
    messages.update(cardC.id, {
      usage: {
        groupPlan: {
          id: planC,
          cycleId: resumedB,
          originRunId: cleanedUp,
          replacesWorkflowRunId: planB,
        },
      },
    });
    expectReplacement(true);
    setOrigin.run(origin, planC);

    // If two cards replace A, only the newest can be its direct neighbor.
    messages.update(cardC.id, {
      usage: { groupPlan: { id: planC, cycleId: resumedC, replacesWorkflowRunId: planA } },
    });
    expect(records.get(planA)).toMatchObject({ supersession: { replacedByWorkflowRunId: planC } });
    expect(records.get(planC)).toMatchObject({ supersession: { replacesWorkflowRunId: planA } });
    expect(records.get(planB)).toMatchObject({ supersession: { replacesWorkflowRunId: null } });

    // A later coordinator run (non-user: trigger) that became a budget root still qualifies as launch_run.
    const laterRoot = createRunRow({
      botId: coordinator.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: templateMsg.id,
      cycleId,
      kind: "chat",
      triggerKey: `group-plan-choice:${randomUUID()}`,
      status: "done",
    });
    const laterPlanId = randomUUID();
    workflows.create({
      id: laterPlanId,
      groupId: group.id,
      skillId: laterPlanId,
      contractVersion: null,
      status: "running",
      initiatorBotId: coordinator.id,
      coordinatorBotId: coordinator.id,
      cycleId,
      sourceMessageId: planSourceMsg().id,
      budgetRootRunId: laterRoot.id,
      workflow: { source: { kind: "dynamic", planId: laterPlanId, originRunId: laterRoot.id } },
    });
    expect(records.get(laterRoot.id)).toMatchObject({
      kind: "launch_run",
      launchKind: "saved_plan",
      linkedWorkflowRuns: [{ workflowRunId: laterPlanId, status: "running" }],
    });

    expect(records.get(laterPlanId)).toMatchObject({ definition: { kind: "saved_plan" } });
    // A verification that started by itself shares the budget root only.
    db.prepare(
      "UPDATE group_workflow_runs SET workflow_json = json_set(workflow_json, '$.progress', json(?)) WHERE id = ?",
    ).run(JSON.stringify({ implementation: {} }), laterPlanId);
    expect(records.get(laterPlanId)).toMatchObject({
      start: { launchRunId: laterRoot.id },
      definition: { kind: "dynamic" },
    });

    // Deleting the saved plan's launch run sets budget_root_run_id=NULL -> launchRunId: null, definition: unavailable.
    db.prepare("DELETE FROM runs WHERE id = ?").run(launchRun.id);
    expect(records.get(planA)).toMatchObject({
      kind: "workflow_run",
      workflowRunId: planA,
      start: { launchRunId: null, sourceMessageId: sourceA.id },
      definition: { kind: "unavailable" },
    });
  });

  it("caps linkedWorkflowRuns at 20 and sets linkedTruncated at 21", () => {
    const { coordinator, group } = createGroupFixture();
    const skillId = randomUUID();
    const cycleId = randomUUID();
    const templateMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "saved",
      status: "done",
      usage: { groupPlanTemplate: { skillId, version: 1 } },
    });
    const launchRun = createRunRow({
      botId: coordinator.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: templateMsg.id,
      cycleId,
      triggerKey: `user:${cycleId}:${templateMsg.id}:${coordinator.id}`,
      status: "done",
    });
    const sourceMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "source",
      status: "done",
    });

    for (let i = 0; i < 20; i++) {
      const id = randomUUID();
      workflows.create({
        id,
        groupId: group.id,
        skillId: id,
        contractVersion: null,
        status: "passed",
        initiatorBotId: coordinator.id,
        coordinatorBotId: coordinator.id,
        cycleId,
        sourceMessageId: sourceMsg.id,
        budgetRootRunId: launchRun.id,
        workflow: { source: { kind: "dynamic", planId: id, originRunId: launchRun.id } },
      });
    }
    const atTwenty = records.get(launchRun.id);
    expect(atTwenty).toMatchObject({ kind: "launch_run", linkedTruncated: false });
    if (atTwenty.kind === "launch_run") expect(atTwenty.linkedWorkflowRuns).toHaveLength(20);

    const twentyFirst = randomUUID();
    workflows.create({
      id: twentyFirst,
      groupId: group.id,
      skillId: twentyFirst,
      contractVersion: null,
      status: "passed",
      initiatorBotId: coordinator.id,
      coordinatorBotId: coordinator.id,
      cycleId,
      sourceMessageId: sourceMsg.id,
      budgetRootRunId: launchRun.id,
      workflow: { source: { kind: "dynamic", planId: twentyFirst, originRunId: launchRun.id } },
    });
    const atTwentyOne = records.get(launchRun.id);
    expect(atTwentyOne).toMatchObject({ kind: "launch_run", linkedTruncated: true });
    if (atTwentyOne.kind === "launch_run") expect(atTwentyOne.linkedWorkflowRuns).toHaveLength(20);
  });

  it("classifies group and DM single-turn workflow launches accurately while rejecting sign-off wakes and plain chat", () => {
    const { coordinator, worker, group } = createGroupFixture();
    const skillId = randomUUID();
    const cycleId = randomUUID();
    const groupUserMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "run no-steps workflow in group",
      status: "done",
    });
    // Real group sends attach a direct taskId and user:<cycle>:<msg>:<bot> triggerKey.
    const directTask = tasks.create({
      groupId: group.id,
      assigneeBotId: worker.id,
      createdByBotId: coordinator.id,
      title: "Direct task",
      instructions: "Run workflow",
      executionMode: "serial",
    });
    const groupSingleRun = createRunRow({
      botId: worker.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: groupUserMsg.id,
      cycleId,
      taskId: directTask.id,
      kind: "chat",
      triggerKey: `user:${cycleId}:${groupUserMsg.id}:${worker.id}`,
      status: "done",
    });
    recovery.record(groupSingleRun.id, {
      workflow: { skillId, version: 2, params: [], inputs: [], budget: null },
    });

    expect(records.get(groupSingleRun.id)).toMatchObject({
      kind: "launch_run",
      launchKind: "single_run",
      definition: { kind: "contract", skillId, version: 2 },
      run: { runId: groupSingleRun.id, groupId: group.id, status: "done" },
      linkedWorkflowRuns: [],
      linkedTruncated: false,
      conclusion: { state: "not_applicable" },
    });

    // A coordinator sign-off wake carrying recovery workflow with taskId=null must be not_a_workflow.
    const signOffWake = createRunRow({
      botId: coordinator.id,
      conversationId: group.conversationId,
      groupId: group.id,
      userMessageId: groupUserMsg.id,
      cycleId,
      taskId: null,
      kind: "wake",
      triggerKey: `wake:${cycleId}:signoff`,
      status: "done",
    });
    recovery.record(signOffWake.id, {
      workflow: { skillId, version: 2, params: [], inputs: [], budget: null },
    });
    expect(records.get(signOffWake.id)).toMatchObject({
      kind: "not_found",
      reason: "not_a_workflow",
      queriedRunId: signOffWake.id,
    });

    // DM single-turn workflow launch.
    const dmConv = conversations.create({ botId: worker.id });
    const dmUserMsg = messages.create({
      conversationId: dmConv.id,
      role: "user",
      content: "run solo workflow",
      status: "done",
    });
    const dmSingleRun = createRunRow({
      botId: worker.id,
      conversationId: dmConv.id,
      groupId: null,
      userMessageId: dmUserMsg.id,
      status: "done",
    });
    recovery.record(dmSingleRun.id, {
      workflow: { skillId, version: 1, params: [], inputs: [], budget: null },
    });
    expect(records.get(dmSingleRun.id)).toMatchObject({
      kind: "launch_run",
      launchKind: "single_run",
      definition: { kind: "contract", skillId, version: 1 },
      run: { runId: dmSingleRun.id, groupId: null, conversationId: dmConv.id },
      conclusion: { state: "not_applicable" },
    });

    // Resumed DM continuation run (resumedFrom != null) is not the original launch.
    const resumedDmRun = createRunRow({
      botId: worker.id,
      conversationId: dmConv.id,
      groupId: null,
      userMessageId: dmUserMsg.id,
      triggerKey: `chat-resume:${dmSingleRun.id}`,
      status: "done",
    });
    recovery.record(resumedDmRun.id, {
      rootRunId: dmSingleRun.id,
      resumedFrom: dmSingleRun.id,
      workflow: { skillId, version: 1, params: [], inputs: [], budget: null },
    });
    expect(records.get(resumedDmRun.id)).toMatchObject({
      kind: "not_found",
      reason: "not_a_workflow",
    });

    // Ordinary DM chat run -> not_a_workflow; missing ID -> no_record.
    const plainChatRun = createRunRow({
      botId: worker.id,
      conversationId: dmConv.id,
      groupId: null,
      userMessageId: dmUserMsg.id,
      status: "done",
    });
    expect(records.get(plainChatRun.id)).toMatchObject({
      kind: "not_found",
      reason: "not_a_workflow",
    });
    const missingId = randomUUID();
    expect(records.get(missingId)).toMatchObject({
      kind: "not_found",
      reason: "no_record",
      queriedRunId: missingId,
    });
  });

  it("handles fresh rename-only, legacy inherited flag, real, flag-only, and malformed acceptance relaxations", () => {
    const { coordinator, group } = createGroupFixture();
    const sourceMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "plan",
      status: "done",
    });
    const createDynamic = (workflowPatch: Record<string, unknown>) => {
      const id = randomUUID();
      workflows.create({
        id,
        groupId: group.id,
        skillId: id,
        contractVersion: null,
        status: "passed",
        initiatorBotId: coordinator.id,
        coordinatorBotId: coordinator.id,
        cycleId: randomUUID(),
        sourceMessageId: sourceMsg.id,
        budgetRootRunId: null,
        workflow: {
          source: { kind: "dynamic", planId: id, originRunId: randomUUID() },
          ...workflowPatch,
        },
      });
      return id;
    };

    const renames = [
      {
        stepId: "s1",
        targetId: "out1",
        kind: "output",
        detail: { change: "output_name", before: "a", after: "b" },
      },
      {
        stepId: "s1",
        targetId: "c1",
        kind: "check",
        detail: { change: "check_id", before: "c1", after: "c2" },
      },
    ];

    // Fresh rename-only (no legacy acceptanceRelaxed flag) -> relaxed: false, zero counts.
    const freshRenameId = createDynamic({ relaxationDetails: renames });
    expect(records.get(freshRenameId)).toMatchObject({
      acceptanceRelaxation: { relaxed: false, counts: { method: 0, check: 0, output: 0 } },
    });

    // Inherited legacy acceptanceRelaxed flag + rename-only details -> relaxed: true, counts: null.
    const inheritedLegacyId = createDynamic({
      acceptanceRelaxed: true,
      relaxationDetails: renames,
    });
    expect(records.get(inheritedLegacyId)).toMatchObject({
      acceptanceRelaxation: { relaxed: true, counts: null },
    });

    // Real relaxation details -> relaxed: true with exact effective counts.
    const realRelaxedId = createDynamic({
      acceptanceRelaxed: true,
      relaxationDetails: [
        ...renames,
        {
          stepId: "s1",
          targetId: "out1",
          kind: "output",
          detail: { change: "output_removed", path: "report.md" },
        },
        {
          stepId: "s2",
          targetId: "m1",
          kind: "method",
          detail: { change: "method_removed", method: "bash" },
        },
      ],
    });
    expect(records.get(realRelaxedId)).toMatchObject({
      acceptanceRelaxation: { relaxed: true, counts: { method: 1, check: 0, output: 1 } },
    });

    // Legacy flag-only record -> relaxed: true, counts: null.
    const legacyFlagOnlyId = createDynamic({ acceptanceRelaxed: true });
    expect(records.get(legacyFlagOnlyId)).toMatchObject({
      acceptanceRelaxation: { relaxed: true, counts: null },
    });

    // Malformed relaxationDetails without flag -> relaxed: false, counts: null.
    const malformedDetailsId = createDynamic({ relaxationDetails: [{ broken: true }] });
    expect(records.get(malformedDetailsId)).toMatchObject({
      acceptanceRelaxation: { relaxed: false, counts: null },
    });
  });

  it("uses existing SQLite indexes for every production workflow-record query", () => {
    const plan = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
        .map((row) => row.detail)
        .join(" | ");

    expect(plan(WORKFLOW_RECORD_QUERIES.conclusion)).toContain(
      "messages_conversation_created (conversation_id=? AND created_at>?)",
    );
    expect(plan(WORKFLOW_RECORD_QUERIES.conclusionBefore)).toContain(
      "messages_conversation_created (conversation_id=? AND created_at<?)",
    );
    expect(plan(WORKFLOW_RECORD_QUERIES.stepCounts)).toContain(
      "USING COVERING INDEX group_workflow_steps_run_status",
    );
    expect(plan(WORKFLOW_RECORD_QUERIES.linkedWorkflowRuns)).toContain(
      "USING INDEX group_workflow_runs_budget_root",
    );
    expect(plan(WORKFLOW_RECORD_QUERIES.replaces)).toContain(
      "messages_group_plan_cycle (conversation_id=? AND <expr>=?)",
    );
    for (const sql of [WORKFLOW_RECORD_QUERIES.replaces, WORKFLOW_RECORD_QUERIES.replacedBy]) {
      const detail = plan(sql);
      expect(detail).not.toContain("SCAN ");
      expect(detail).toContain("messages_group_plan_cycle (conversation_id=?");
      expect(detail).toContain("sqlite_autoindex_group_workflow_runs_1 (id=?)");
      expect(detail).toContain("sqlite_autoindex_runs_1 (id=?)");
    }
  });
});
