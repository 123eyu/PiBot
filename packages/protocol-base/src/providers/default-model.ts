import type { z } from "zod";
import type { ModelInfoSchema } from "./providers.ts";

type ModelInfo = z.infer<typeof ModelInfoSchema>;

const RESTRICTED_MODEL_ID = /(?:^|[-/_])contributor(?:$|[-/_])/i;

function isRestrictedModel(model: ModelInfo): boolean {
  return RESTRICTED_MODEL_ID.test(model.id);
}

function pickPriced(models: readonly ModelInfo[]): ModelInfo | undefined {
  let cheapest: ModelInfo | undefined;
  let firstNonFree: ModelInfo | undefined;
  for (const model of models) {
    // Free endpoints can have stricter limits, so prefer a priced alternative when available.
    if (model.cost.input === 0 && model.cost.output === 0) continue;
    firstNonFree ??= model;
    if (model.cost.input === null) continue;
    if (
      !cheapest ||
      cheapest.cost.input === null ||
      model.cost.input < cheapest.cost.input ||
      (model.cost.input === cheapest.cost.input &&
        (model.cost.output ?? Infinity) < (cheapest.cost.output ?? Infinity))
    )
      cheapest = model;
  }
  return cheapest ?? firstNonFree;
}

export function defaultModelFor(models: readonly ModelInfo[]): ModelInfo | undefined {
  // Restricted contributor-tier models (e.g. `*-contributor`) require special account access, so
  // prefer a standard model when available and fall back to them only if nothing else remains.
  const general = models.filter((model) => !isRestrictedModel(model));
  return pickPriced(general) ?? pickPriced(models) ?? general[0] ?? models[0];
}
