import type { ModelInfo } from "./providers.ts";

export const thinkingLevelOrder = ["off", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof thinkingLevelOrder)[number];

export function thinkingLevelsForModel(
  model?: Pick<ModelInfo, "reasoning" | "thinkingLevels">,
): ThinkingLevel[] {
  if (!model?.reasoning) return ["off"];
  // Catalogs predating per-model levels only advertised the original four choices.
  return model.thinkingLevels ?? ["off", "low", "medium", "high"];
}

/** Keep the requested preference separate: an incapable model must not erase it. */
export function resolveThinkingLevel(
  model: Pick<ModelInfo, "reasoning" | "thinkingLevels"> | undefined,
  requested: ThinkingLevel | null | undefined = "medium",
): ThinkingLevel {
  const target = thinkingLevelOrder.indexOf(requested ?? "medium");
  const levels = thinkingLevelsForModel(model);
  let nearest: ThinkingLevel | undefined;
  let distance = Infinity;
  for (const [index, level] of thinkingLevelOrder.entries()) {
    if (!levels.includes(level)) continue;
    const difference = Math.abs(index - target);
    if (difference < distance) {
      nearest = level;
      distance = difference;
    }
  }
  return nearest ?? "off";
}
