import { TaskCenterSchema } from "../../features/tasks/pages.ts";
import type { OfflineDeps } from "../engine-types.ts";
import { portableModel } from "../models.ts";
import type { FallbackEnginePort, FallbackToolsInput } from "./engine-port.ts";
import type { FallbackQueue } from "./queue.ts";
import type { FallbackRoutines } from "./routines.ts";
import { type FallbackStore, SEARCH_KEY_SLOT } from "./store.ts";
import type { FallbackApproval, FallbackToolDeps, OfflineTodoPort } from "./tools.ts";
import { fetchPage, keySearch, nativeSearch } from "./web.ts";

interface ToolPort extends Pick<FallbackEnginePort, "getSnapshot"> {
  todos(): OfflineTodoPort | undefined;
  approveFallback(key: string, card: FallbackApproval, signal: AbortSignal): Promise<boolean>;
  addReminder: FallbackRoutines["addReminder"];
  enqueueTask: FallbackQueue["enqueueTask"];
  onQueueAttempt(): void;
}

/** Bind the actual phone capabilities to a turn, shared by chats and group members. */
export class FallbackToolFactory {
  constructor(
    private readonly port: ToolPort,
    private readonly deps: Pick<OfflineDeps, "data" | "vault" | "stream" | "language">,
    private readonly fallbackStore: FallbackStore,
    private readonly uuid: () => string,
    private readonly now: () => Date,
  ) {}

  create(input: FallbackToolsInput): FallbackToolDeps {
    const { computerId, botId, key, mode, model, credential, records } = input;
    const source = input.groupId ? "group" : mode.kind === "routine" ? "routine" : "chat";
    const data = this.port.getSnapshot().fallback;
    const todos = this.port.todos();
    return {
      botId,
      mode,
      ...(data ? { data } : {}),
      ...(todos ? { todos } : {}),
      routineResults: () => this.routineResults(computerId),
      search: {
        native: async (query, signal) => {
          const entry = {
            clientId: this.uuid(),
            at: this.now().toISOString(),
            providerId: model.providerId,
            modelId: model.modelId,
            messageCount: 1,
          };
          // The query goes to the Bot's own vendor like the chat does: the same privacy ledger.
          if (records.egress.length < 200) records.egress.push(entry);
          return nativeSearch(
            {
              model: portableModel(model),
              apiKey: credential.key,
              ...(credential.headers ? { headers: credential.headers } : {}),
              stream: this.deps.stream,
              language: this.deps.language?.() ?? "en",
            },
            query,
            signal,
          );
        },
        key: async () => {
          const index = await this.fallbackStore.searchIndex(computerId);
          if (!index || !this.port.getSnapshot().fallback?.search.shared) return undefined;
          const value = await this.deps.vault.get(computerId, SEARCH_KEY_SLOT);
          return value ? { provider: index.provider, key: value } : undefined;
        },
        run: keySearch,
      },
      fetchPage,
      approve: (card, signal) => {
        if (card.kind === "queue") this.port.onQueueAttempt();
        return this.port.approveFallback(key, card, signal);
      },
      reminder: (value) => this.port.addReminder(computerId, botId, value),
      draft: async (value) => {
        await this.fallbackStore.updateDrafts(computerId, (rows) => [
          ...rows,
          {
            clientId: this.uuid(),
            botId,
            title: value.title,
            text: value.text,
            createdAt: this.now().toISOString(),
          },
        ]);
      },
      queue: (value) => {
        this.port.onQueueAttempt();
        return this.port.enqueueTask(computerId, {
          ...value,
          ...(input.groupId ? { groupId: input.groupId } : { botId }),
          source,
        });
      },
      audit: (entry) => {
        if (records.audit.length < 200)
          records.audit.push({ ...entry, clientId: this.uuid(), at: this.now().toISOString() });
      },
    };
  }
  /** The Tasks tab's last online copy: routine results and when they were read. */
  private async routineResults(computerId: string) {
    const cached = TaskCenterSchema.safeParse(
      await this.deps.data.get(`cache:${computerId}:tasks`).catch(() => undefined),
    );
    if (!cached.success) return { rows: [] };
    return {
      ...(cached.data.syncedAt ? { at: cached.data.syncedAt } : {}),
      rows: cached.data.routines.map((run) => ({
        name: run.taskName ?? "",
        status: run.status,
        at: run.finishedAt ?? run.startedAt,
        summary: run.summary,
      })),
    };
  }
}
