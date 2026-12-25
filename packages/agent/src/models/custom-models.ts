import type { Api, Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import {
  type CustomModel,
  type CustomModelCapabilities,
  CustomModelSchema,
  type ResolvedCustomModel,
  ThinkingLevelSchema,
} from "@pibot/protocol-base";
import { DROPPED_MODEL_FACTS } from "./kept-models.ts";

// Duplicate IDs in aggregators must not win over the originating provider by catalog order.
const origins = ["openai", "anthropic", "deepseek", "google", "mistral", "xai"];

/** `inferredFrom.provider` of a limit estimated from the model family, not read from a catalog. */
export const FAMILY_ESTIMATE = "family";

/** Conservative limits for endpoint names absent from pi's provider catalog. */
export function inferCustomModelLimits(id: string) {
  const name = id.toLowerCase().split("/").pop() ?? id.toLowerCase();
  // `family` is the matched prefix (gpt-6, claude, deepseek...), shown as the estimate's source.
  const large = name.match(/^(gpt-[56]|o[134]|claude|gemini)/);
  if (large?.[1]) return { contextWindow: 131_072, maxTokens: 16_384, family: large[1] };
  const mid = name.match(/^(deepseek|qwen|kimi|moonshot|glm)/);
  if (mid?.[1]) return { contextWindow: 65_536, maxTokens: 8_192, family: mid[1] };
  return { contextWindow: 131_072, maxTokens: 16_384, family: "unknown" };
}

/**
 * How a local server's thinking switch is set, by the preset the provider was made from (its id).
 * A custom model names no catalog entry, so pi's default (OpenAI's `reasoning_effort`, nothing for
 * off) applied: Qwen on oMLX then thought at full length at every level, "off" included
 * (300-2000 reasoning tokens a computer step, 12-63 s a turn), and "low" still reasoned.
 * - oMLX applies `chat_template_kwargs` and a per-request `thinking_budget` (tokens); its source
 *   reads both. Off sends enable_thinking false; low/medium/high cap thinking at pi's budgets.
 * - vLLM passes `chat_template_kwargs` to the template: Qwen3/GLM read enable_thinking,
 *   DeepSeek V3.1 reads thinking; a template ignores variables it does not use. gpt-oss reads its
 *   level from `reasoning_effort`, which local-thinking.ts sends beside them.
 * - Ollama's OpenAI endpoint takes `reasoning_effort`, "none" for off.
 * LM Studio is left as before: its handling of these fields was not verified.
 */
const LOCAL_THINKING: Record<
  string,
  { compat: Record<string, unknown>; thinkingLevelMap?: Model<Api>["thinkingLevelMap"] }
> = {
  omlx: {
    compat: {
      thinkingFormat: "chat-template",
      chatTemplateKwargs: { enable_thinking: { $var: "thinking.enabled" } },
      thinkingTokenBudgetField: "thinking_budget",
    },
  },
  vllm: {
    compat: {
      thinkingFormat: "chat-template",
      chatTemplateKwargs: {
        enable_thinking: { $var: "thinking.enabled" },
        thinking: { $var: "thinking.enabled" },
      },
    },
  },
  ollama: { compat: { supportsReasoningEffort: true }, thinkingLevelMap: { off: "none" } },
};

/**
 * Open-weight families that think by default (hybrid Qwen3+, QwQ, DeepSeek R1/V3.1+, gpt-oss,
 * GLM 4.5+, "thinking" builds; DeepSeek V4 is hybrid like V3.1). Instruct-only and coder builds (Qwen3 Instruct-2507, Qwen3
 * Coder) do not think.
 * Only used for local presets, whose thinking switch is known; a remote gateway keeps the
 * person's own checkbox, since an unexpected reasoning field could be refused there.
 */
function thinksByDefault(id: string) {
  const name = id.toLowerCase().split("/").pop() ?? id.toLowerCase();
  if (/instruct|coder/.test(name)) return false;
  return /^(qwen[3-9]|qwq|deepseek-r1|deepseek-v(?:3\.[1-9]|[4-9])|gpt-oss|glm-4\.[5-9]|glm-[5-9])|thinking/.test(
    name,
  );
}

export function modelThinkingLevels(model: Model<Api>): CustomModelCapabilities["thinkingLevels"] {
  const supported = new Set(getSupportedThinkingLevels(model));
  const levels = ThinkingLevelSchema.options.filter((level) => supported.has(level));
  return levels.length ? levels : ["off"];
}

export function createCustomModelResolver() {
  const models = builtinProviders().flatMap((provider) => [...provider.getModels()]);
  const rank = (provider: string) => {
    const index = origins.indexOf(provider);
    return index < 0 ? origins.length : index;
  };
  models.sort(
    (a, b) => rank(a.provider) - rank(b.provider) || a.provider.localeCompare(b.provider),
  );
  // Last: a model pi still lists anywhere is described by pi.
  models.push(...DROPPED_MODEL_FACTS);
  const byId = new Map<string, Model<Api>[]>();
  for (const model of models) {
    const matches = byId.get(model.id);
    if (matches) matches.push(model);
    else byId.set(model.id, [model]);
  }
  function match(id: string): Model<Api> | undefined {
    const exact = byId.get(id)?.[0];
    if (exact) return exact;
    const separator = id.indexOf("/");
    const prefix = id.slice(0, separator);
    if (separator < 1 || !origins.includes(prefix)) return undefined;
    const matches = byId.get(id.slice(separator + 1));
    return matches?.find((model) => model.provider === prefix) ?? matches?.[0];
  }
  /** `providerId`: the custom provider's id, which is its preset's for local servers. */
  function resolve(input: CustomModel, options: { providerId?: string } = {}) {
    const model = CustomModelSchema.parse(input);
    const inferred = match(model.id);
    const local = options.providerId ? LOCAL_THINKING[options.providerId] : undefined;
    const reasoning =
      model.reasoning ?? inferred?.reasoning ?? (local ? thinksByDefault(model.id) : false);
    const thinkingLevelMap = !reasoning
      ? undefined
      : inferred?.reasoning
        ? inferred.thinkingLevelMap
        : local?.thinkingLevelMap;
    const guessed = inferCustomModelLimits(model.id);
    const effective = {
      id: model.id,
      name: model.name ?? model.id,
      reasoning,
      input: model.input ?? inferred?.input ?? ["text"],
      contextWindow: model.contextWindow ?? inferred?.contextWindow ?? guessed.contextWindow,
      maxTokens: model.maxTokens ?? inferred?.maxTokens ?? guessed.maxTokens,
      thinkingLevelMap,
      // Negative SDK rates are its unknown-price sentinel; gateway billing is independent.
      cost: { input: -1, output: -1, cacheRead: -1, cacheWrite: -1 },
    };
    const capabilities: CustomModelCapabilities = {
      reasoning: effective.reasoning,
      input: [...effective.input],
      contextWindow: effective.contextWindow,
      maxTokens: effective.maxTokens,
      thinkingLevels: modelThinkingLevels({
        ...effective,
        api: "openai-completions",
        provider: "pibot-custom",
        baseUrl: "http://127.0.0.1",
      }),
      // A catalog match names its source; a family estimate says so (推断 / inferred);
      // anything else keeps the "unrecognized, using defaults" note.
      ...(inferred
        ? { inferredFrom: { provider: inferred.provider, id: inferred.id } }
        : guessed.family !== "unknown"
          ? { inferredFrom: { provider: FAMILY_ESTIMATE, id: guessed.family } }
          : {}),
    };
    // A relay serving a catalogued Claude model must send the same thinking shape as Anthropic's
    // own API: newer Claude models reject budget thinking and sampling parameters with a 400
    // (GitHub #42). Only these request-shape flags are taken; beta features stay off for relays.
    const known = inferred?.api === "anthropic-messages" ? inferred.compat : undefined;
    const anthropicCompat =
      known && typeof known === "object"
        ? Object.fromEntries(
            Object.entries(known).filter(
              ([key]) => key === "forceAdaptiveThinking" || key === "supportsTemperature",
            ),
          )
        : undefined;
    return {
      effective,
      anthropicCompat,
      // Only a reasoning model gets the thinking switch; others keep the request unchanged.
      localCompat: reasoning ? local?.compat : undefined,
      // What the request falls back to when the server refuses those fields.
      localThinking:
        reasoning && local
          ? {
              guessed: model.reasoning === undefined && inferred?.reasoning === undefined,
              thinkingLevelMap: inferred?.reasoning ? inferred.thinkingLevelMap : undefined,
            }
          : undefined,
      resolved: { ...model, capabilities } satisfies ResolvedCustomModel,
    };
  }
  return { resolve };
}
