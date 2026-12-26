import type { DatabaseSync } from "node:sqlite";
import { WorkflowRecordRepo } from "@pibot/storage";
import type { KernelRegisterRpc } from "../../core/business-rpc.ts";

/**
 * Registers the strictly read-only `runs.workflowRecord` kernel RPC.
 * Every lookup executes plain synchronous SQLite `SELECT` statements with no writes, no
 * transaction write lock, no audit pruning, and no workflow/approval state changes.
 */
export function registerWorkflowRecordRpc(handle: KernelRegisterRpc, db: DatabaseSync) {
  const repo = new WorkflowRecordRepo(db);
  handle("runs.workflowRecord", async ({ runId }) => repo.get(runId));
}
