import type { Model, PortableApi } from "@pibot/agent/portable";
import type { OfflineManifest, OfflineModel } from "@pibot/protocol";
import { LOCAL_TEXT_MAX } from "./store.ts";

export const truncate = (text: string) => Array.from(text).slice(0, LOCAL_TEXT_MAX).join("");
export function portableModel(model: OfflineModel): Model<PortableApi> {
  return {
    id: model.modelId,
    name: model.modelName,
    api: model.api,
    provider: model.providerId,
    baseUrl: model.baseUrl,
    reasoning: model.reasoning,
    input: [...model.input],
    cost: model.cost,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  };
}

/**
 * One provider grant covers many models, so the Bot's own model is chosen by id; a Bot
 * without one (older snapshot) falls back to the first delivered model of its provider.
 */
export function offlineModelFor(
  manifest: { models: readonly OfflineModel[] } | undefined,
  bot: { grantId: string | null; modelId?: string | null },
) {
  const delivered = manifest?.models.filter((m) => m.grantId === bot.grantId && m.delivered) ?? [];
  return bot.modelId ? delivered.find((m) => m.modelId === bot.modelId) : delivered[0];
}

/**
 * The delivered models the Bots use. An older computer sends a router provider's whole
 * catalog marked delivered (hundreds of rows); a Bot can only answer with its own model offline.
 */
export function usedOfflineModels(manifest: Pick<OfflineManifest, "models" | "bots"> | undefined) {
  const used = new Set(
    (manifest?.bots ?? []).map((bot) => JSON.stringify([bot.grantId, bot.modelId ?? null])),
  );
  return (manifest?.models ?? []).filter(
    (model) => model.delivered && used.has(JSON.stringify([model.grantId, model.modelId])),
  );
}
