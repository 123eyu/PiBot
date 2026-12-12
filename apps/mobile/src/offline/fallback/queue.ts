import type { QueueNeed } from "@pibot/protocol";
import type { OfflineHost } from "../engine-types.ts";
import type { FallbackEnginePort } from "./engine-port.ts";
import type { FallbackStore, QueueItem } from "./store.ts";

/** How long a host that came back waits before taking the queued tasks (the person may cancel). */
export const QUEUE_RELEASE_MS = 15_000;

export class FallbackQueue {
  private releaseTimer?: ReturnType<typeof setTimeout>;
  constructor(
    private readonly port: Pick<FallbackEnginePort, "getSnapshot" | "patch" | "currentTopic">,
    private readonly host: Pick<OfflineHost, "send" | "getSnapshot">,
    private readonly fallbackStore: FallbackStore,
    private readonly uuid: () => string,
    private readonly now: () => Date,
  ) {}

  stop() {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
  }

  async enqueueTask(
    computerId: string,
    input: {
      task: string;
      where?: string;
      needs: QueueNeed[];
      botId?: string;
      groupId?: string;
      source: QueueItem["source"];
    },
  ) {
    const queue = await this.fallbackStore.updateQueue(computerId, (items) => [
      ...items,
      {
        clientId: this.uuid(),
        ...(input.botId ? { botId: input.botId } : {}),
        ...(input.groupId ? { groupId: input.groupId } : {}),
        task: input.task,
        ...(input.where ? { where: input.where } : {}),
        needs: input.needs,
        source: input.source,
        createdAt: this.now().toISOString(),
        state: "waiting",
      },
    ]);
    if (this.port.getSnapshot().computerId === computerId) this.port.patch({ queue });
  }
  /** The person changed their mind about a queued task (before a host took it). */
  async cancelQueued(clientId: string) {
    const computerId = this.port.getSnapshot().computerId;
    if (!computerId) return;
    const queue = await this.fallbackStore.updateQueue(computerId, (items) =>
      items.map((item) =>
        item.clientId === clientId && item.state !== "sent"
          ? { ...item, state: "cancelled" as const }
          : item,
      ),
    );
    this.port.patch({ queue });
  }
  /** Hand them over now instead of after the countdown. */
  releaseNow() {
    clearTimeout(this.releaseTimer);
    void this.handOver();
  }
  /**
   * A host is back: queued tasks start after a short countdown the person can cancel, then go
   * out as ordinary messages, so the host applies its own checks and approvals to each.
   */
  releaseQueue() {
    const computerId = this.port.getSnapshot().computerId;
    if (!computerId || !this.host.send) return;
    const startAt = new Date(this.now().getTime() + QUEUE_RELEASE_MS).toISOString();
    void this.fallbackStore
      .updateQueue(computerId, (items) =>
        items.map((item) =>
          item.state === "waiting" ? { ...item, state: "starting" as const, startAt } : item,
        ),
      )
      .then((queue) => {
        if (this.port.getSnapshot().computerId !== computerId) return;
        this.port.patch({ queue });
        if (!queue.some((item) => item.state === "starting")) return;
        clearTimeout(this.releaseTimer);
        this.releaseTimer = setTimeout(() => void this.handOver(), QUEUE_RELEASE_MS);
      })
      .catch(() => {
        // The queue stays as it was; the next sync tries again.
      });
  }
  private async handOver() {
    const computerId = this.port.getSnapshot().computerId;
    const send = this.host.send;
    if (!computerId || !send || this.host.getSnapshot().status !== "online") return;
    for (const item of await this.fallbackStore.queue(computerId)) {
      if (item.state !== "starting") continue;
      const target = item.groupId
        ? this.port.getSnapshot().fallback?.groups.find((group) => group.id === item.groupId)
            ?.topicId
        : item.botId
          ? await this.port.currentTopic(computerId, item.botId)
          : undefined;
      if (!target) continue;
      const text = queuedMessage(item);
      try {
        await send(
          item.groupId
            ? { groupId: item.groupId, topicId: target }
            : { botId: item.botId, topicId: target },
          text,
          item.clientId,
        );
      } catch {
        // Still "starting": the next time the host is back it is offered again.
        continue;
      }
      const queue = await this.fallbackStore.updateQueue(computerId, (items) =>
        items.map((row) =>
          row.clientId === item.clientId ? { ...row, state: "sent" as const } : row,
        ),
      );
      if (this.port.getSnapshot().computerId === computerId) this.port.patch({ queue });
    }
  }
}
/** What a host receives for a queued task: the task, where and what it needs. */
function queuedMessage(item: QueueItem) {
  return [item.task, item.where ? `(${item.where})` : ""].filter(Boolean).join(" ");
}
