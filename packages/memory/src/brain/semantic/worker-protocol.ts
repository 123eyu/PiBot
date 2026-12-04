import type { ComputedGraph, GraphFact } from "./graph-compute.ts";
import type { SemanticFailure } from "./model-file.ts";

export interface Work {
  load: { input: { archive: string }; output: true };
  embed: { input: { texts: string[] }; output: Float32Array[] };
  graph: {
    input: { facts: GraphFact[]; together: Array<[string, string, number]> };
    output: ComputedGraph;
  };
}

export type WorkRequest = {
  [Kind in keyof Work]: { kind: Kind; serial: number; input: Work[Kind]["input"] };
}[keyof Work];
export type WorkResponse =
  | { serial: number; result: Work[keyof Work]["output"] }
  | { serial: number; error: SemanticFailure };
