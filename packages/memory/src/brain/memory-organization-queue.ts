// Coordinates scheduled and owner-initiated organization without concurrent model calls.
import type { DatabaseSync } from "node:sqlite";
import type { MemoryDraftRequest, MemoryDraftResult } from "@pibot/agent";
import type { BrainRedactor } from "@pibot/brain/kit";
import { RpcError, type SkillDocumentInput } from "@pibot/protocol-base";
import { MemoryOrganizationsRepo } from "@pibot/storage";
import { sortUserMemories } from "./memory-scope-sort.ts";
import type { MemoryService } from "./memory-service.ts";

export interface OrganizationDeps {
  db: DatabaseSync;
  redactor: BrainRedactor;
  logger: { warn(message: string): void; info?(message: string): void };
  memory: MemoryService;
  healthChanged?(): void;
  statusChanged?(botId: string): void;
  isIdle(): boolean;
  proposeDreamSkill?(botId: string, messageId: string, input: SkillDocumentInput): boolean;
  draftMemories?: (request: MemoryDraftRequest) => Promise<MemoryDraftResult>;
}

/** Only explicit Sort into place requests use this worker. Dream owns automatic maintenance. */
export class MemoryOrganizationQueue {
  private readonly repo: MemoryOrganizationsRepo;
  private controller: AbortController | undefined;
  private stopped = false;
  private busy = false;

  constructor(private readonly deps: OrganizationDeps) {
    this.repo = new MemoryOrganizationsRepo(deps.db);
  }

  start() {
    this.repo.retireAutomaticQueue();
    this.repo.recover();
    this.stopped = false;
  }

  private ownerTask: Promise<unknown> | undefined;
  private ownerRunId: string | undefined;

  async sortIntoPlace(
    runId: string,
    signal: AbortSignal,
    progress: Parameters<typeof sortUserMemories>[3],
  ) {
    if (this.busy || this.stopped || !this.deps.isIdle())
      throw new RpcError(-32011, "memory_sort_busy");
    this.busy = true;
    this.controller = new AbortController();
    const combined = AbortSignal.any([
      signal,
      this.controller.signal,
      AbortSignal.timeout(300_000),
    ]);
    this.ownerRunId = runId;
    const task = sortUserMemories(this.deps, runId, combined, progress);
    this.ownerTask = task;
    try {
      return await task;
    } finally {
      this.ownerTask = undefined;
      this.ownerRunId = undefined;
      this.controller = undefined;
      this.busy = false;
    }
  }

  async cancelSortIntoPlace(runId: string) {
    if (this.ownerRunId !== runId) return;
    this.controller?.abort();
    await this.ownerTask;
  }

  async stop() {
    this.stopped = true;
    this.controller?.abort();
    await this.ownerTask;
  }

  /** The extraction worker yields to a running organization run, so only one model call is in flight. */
  idle() {
    return !this.busy;
  }

  usage(since: string) {
    return this.repo.usageSince(since);
  }
}
