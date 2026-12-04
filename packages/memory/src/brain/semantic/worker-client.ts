import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { SemanticError } from "./model-file.ts";
import type { Work, WorkResponse } from "./worker-protocol.ts";

interface Pending {
  settle(response: WorkResponse): void;
  fail(error: unknown): void;
}

export class MemoryWorker {
  private serial = 0;
  private worker?: Worker;
  private pending = new Map<number, Pending>();
  private ending = new Set<Promise<number>>();

  work<K extends keyof Work>(
    kind: K,
    input: Work[K]["input"],
    signal: AbortSignal,
  ): Promise<Work[K]["output"]> {
    signal.throwIfAborted();
    if (this.pending.size >= 12) return Promise.reject(new SemanticError("index"));
    const worker = this.worker ?? this.start();
    const serial = ++this.serial;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener("abort", cancel);
        this.pending.delete(serial);
      };
      const cancel = () => {
        cleanup();
        reject(signal.reason);
      };
      this.pending.set(serial, {
        settle: (message) => {
          cleanup();
          if ("error" in message) reject(new SemanticError(message.error));
          else resolve(message.result as Work[K]["output"]);
        },
        fail: (error) => {
          cleanup();
          reject(error);
        },
      });
      signal.addEventListener("abort", cancel, { once: true });
      try {
        worker.postMessage({ serial, kind, input });
      } catch (error) {
        this.pending.get(serial)?.fail(error);
      }
      if (signal.aborted) cancel();
    });
  }

  private start() {
    const bundled = new URL("./memory-semantic-worker.js", import.meta.url);
    const source = new URL("./memory-semantic-worker.ts", import.meta.url);
    const worker = new Worker(existsSync(bundled) ? bundled : source, {
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    });
    worker.stdout?.resume();
    worker.stderr?.resume();
    worker.on("message", (message: WorkResponse) => {
      this.pending.get(message.serial)?.settle(message);
    });
    const died = () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const waiter of this.pending.values()) waiter.fail(new SemanticError("index"));
    };
    worker.once("error", died);
    worker.once("exit", died);
    this.worker = worker;
    return worker;
  }

  async stop() {
    const old = this.worker;
    this.worker = undefined;
    for (const waiter of this.pending.values()) waiter.fail(new SemanticError("index"));
    if (old) {
      const ended = old.terminate().finally(() => this.ending.delete(ended));
      this.ending.add(ended);
    }
    await Promise.all(this.ending);
  }
}
