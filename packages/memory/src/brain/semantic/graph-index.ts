import type { CapabilityContext } from "@pibot/brain/kit";
import { registerMemoryGraph } from "./graph-rpc.ts";
import { GraphStore } from "./graph-store.ts";
import type { SemanticMemory } from "./semantic-service.ts";

export class MemoryGraphIndex {
  private readonly store: GraphStore;
  private readonly lifetime = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private current?: Promise<void>;
  private warned = false;

  constructor(
    private readonly ctx: CapabilityContext,
    private readonly semantic: SemanticMemory,
  ) {
    this.store = new GraphStore(ctx.db, (text) => ctx.redactor.redact(text));
  }

  start() {
    registerMemoryGraph(this.ctx.rpc.handle, this.ctx.db, this.ctx.redactor, () => {
      const setting = this.semantic.vectors.read();
      return setting.enabled && this.semantic.vectors.counts().indexed > 0;
    });
    this.schedule(50);
  }

  private schedule(delay: number) {
    if (this.lifetime.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.current = this.refresh();
    }, delay);
    this.timer.unref();
  }

  private async refresh() {
    let more = false;
    try {
      const dirty = this.store.next(this.semantic.canIndex());
      if (!dirty) return;
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(10_000)]);
      const semantic = this.semantic.vectors.read();
      const facts = this.store.facts(dirty, semantic.enabled ? semantic.key : undefined);
      const together = this.store.together(dirty);
      const outcome = await this.semantic.worker.work("graph", { facts, together }, signal);
      this.store.replace(dirty, outcome);
      more = true;
      this.warned = false;
    } catch {
      if (!this.warned && !this.lifetime.signal.aborted) {
        this.warned = true;
        this.ctx.logger.warn(
          JSON.stringify({ module: "memory", reasonCode: "memory_graph_index" }),
        );
      }
    } finally {
      this.current = undefined;
      this.schedule(more ? 10 : 1_000);
    }
  }

  async stop() {
    this.lifetime.abort();
    clearTimeout(this.timer);
    await this.current;
  }
}
