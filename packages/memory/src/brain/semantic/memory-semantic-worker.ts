import { parentPort } from "node:worker_threads";
import { loadEmbeddingModel } from "./embedding-model.ts";
import { computeGraph } from "./graph-compute.ts";
import { SemanticError, semanticFailure } from "./model-file.ts";
import type { WorkRequest, WorkResponse } from "./worker-protocol.ts";

const port = parentPort;
if (!port) throw new Error("memory_worker_requires_port");
let embed: ((text: string) => Float32Array) | undefined;

async function work({ serial, kind, input }: WorkRequest): Promise<WorkResponse> {
  try {
    if (kind === "load") {
      embed = await loadEmbeddingModel(input.archive, AbortSignal.timeout(20_000));
      return { serial, result: true };
    }
    if (kind === "graph") return { serial, result: computeGraph(input.facts, input.together) };
    if (!embed) throw new SemanticError("index");
    return { serial, result: input.texts.map(embed) };
  } catch (error) {
    return { serial, error: semanticFailure(error) };
  }
}
port.on("message", (request: WorkRequest) => {
  void work(request).then((response) => port.postMessage(response));
});
