import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type KernelMethodParams,
  type KernelMethodResults,
  KernelMethods,
} from "@pibot/protocol-base";
import {
  BotsRepo,
  GroupsRepo,
  GroupWorkflowsRepo,
  MessagesRepo,
  openDatabase,
  resolveDataDir,
  runMigrations,
} from "@pibot/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KernelRegisterRpc, RpcRequestContext } from "../../core/business-rpc.ts";
import { KERNEL_BACKGROUND_PREFIXES, KERNEL_OFFLINE_ALLOWED } from "../../index.ts";
import { registerBusinessRpc } from "../startup/business-rpc.ts";
import { registerWorkflowRecordRpc } from "./workflow-record.ts";

type BusinessRpcContext = Parameters<typeof registerBusinessRpc>[0];

let dir: string;
let db: DatabaseSync;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pibot-brain-wf-record-"));
  const dataDir = resolveDataDir({
    platform: process.platform,
    env: { PIBOT_DATA_DIR: dir },
    homedir: dir,
    dev: true,
  });
  db = openDatabase(join(dataDir, "pibot.db"));
  runMigrations(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("registerWorkflowRecordRpc", () => {
  it("uses kernel offline/background registration without recording user activity, interactive requests, or DB writes", async () => {
    const bots = new BotsRepo(db);
    const groups = new GroupsRepo(db);
    const messages = new MessagesRepo(db);
    const workflows = new GroupWorkflowsRepo(db);

    const coordinator = bots.create({
      name: "Coordinator",
      isMain: false,
      avatarShape: "blob",
      avatarColor: "orange",
      avatarEyes: "marks",
      modelProvider: null,
      modelId: null,
      thinkingLevel: "off",
      systemPrompt: "",
    });
    const worker = bots.create({
      name: "Worker",
      isMain: false,
      avatarShape: "blob",
      avatarColor: "orange",
      avatarEyes: "marks",
      modelProvider: null,
      modelId: null,
      thinkingLevel: "off",
      systemPrompt: "",
    });
    const group = groups.create({
      name: "Verify",
      coordinatorBotId: coordinator.id,
      botIds: [coordinator.id, worker.id],
    });
    const sourceMsg = messages.create({
      conversationId: group.conversationId,
      role: "user",
      content: "run",
      status: "done",
    });
    const skillId = randomUUID();
    const wfId = randomUUID();
    workflows.create({
      id: wfId,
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
        // Simulates a workflow stopped when the last attached client disconnected and drained.
        progress: { stoppedReason: "detached", steps: {} },
      },
    });
    workflows.updateRun(wfId, "failed");

    const noteUserActivity = vi.fn();
    const requests = new Set<Promise<unknown>>();
    const interactiveRequests = new Set<Promise<unknown>>();
    const interactiveAddSpy = vi.spyOn(interactiveRequests, "add");
    let registered:
      | ((
          params: KernelMethodParams["runs.workflowRecord"],
          context: RpcRequestContext,
        ) => Promise<KernelMethodResults["runs.workflowRecord"]>)
      | undefined;
    const ctx: BusinessRpcContext = {
      stopping: false,
      waitForContent: async () => {},
      noteUserActivity,
      sleep: undefined,
      interactiveAttached: false,
      offlineAllowed: new Set(KERNEL_OFFLINE_ALLOWED),
      db,
      requests,
      backgroundPrefixes: [...KERNEL_BACKGROUND_PREFIXES],
      interactiveRequests,
      logger: {
        info() {},
        warn() {},
        error() {},
      } as unknown as BusinessRpcContext["logger"],
      peer: {
        handle(method: string, fn: unknown) {
          if (method === "runs.workflowRecord") {
            registered = fn as typeof registered;
          }
        },
      } as unknown as BusinessRpcContext["peer"],
    };

    const handle: KernelRegisterRpc = (method, action) => {
      registerBusinessRpc(ctx, method, action);
    };
    registerWorkflowRecordRpc(handle, db);
    expect(registered).toBeDefined();
    expect(KernelMethods["runs.workflowRecord"]).toBeDefined();

    const beforeRow = db.prepare("SELECT total_changes() AS n").get() as { n: number };
    const result = await registered?.({ runId: wfId }, { signal: AbortSignal.timeout(5_000) });
    const afterRow = db.prepare("SELECT total_changes() AS n").get() as { n: number };

    expect(afterRow.n).toBe(beforeRow.n);
    expect(noteUserActivity).not.toHaveBeenCalled();
    expect(interactiveAddSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      schemaVersion: 1,
      kind: "workflow_run",
      workflowRunId: wfId,
      status: "failed",
      stoppedReason: "detached",
      conclusion: { state: "absent" },
    });
  });
});
