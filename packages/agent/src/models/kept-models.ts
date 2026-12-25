import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { isRetiredModel } from "@pibot/protocol-base";

/**
 * Chat models pi 1.11 dropped from its catalog. Pi Bot 0.3.0 offered them, so Bots, routines and
 * saved custom endpoints still name them. Numbers are pi 1.10's.
 */
type Facts = Pick<
  Model<Api>,
  "id" | "name" | "reasoning" | "input" | "contextWindow" | "maxTokens" | "thinkingLevelMap"
>;
/** Input, output and cached-input price in US dollars per million tokens. */
type Price = readonly [input: number, output: number, cacheRead: number];

const EFFORT_FROM_MINIMAL = {
  off: null,
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: null,
  max: null,
} as const;
const EFFORT_FROM_LOW = { ...EFFORT_FROM_MINIMAL, minimal: null } as const;
const IMAGE = ["text", "image"] as Model<Api>["input"];
const TEXT = ["text"] as Model<Api>["input"];

const gpt5 = (id: string, name: string): Facts => ({
  id,
  name,
  reasoning: true,
  input: IMAGE,
  contextWindow: 400_000,
  maxTokens: 128_000,
  // As pi 1.10 had it for Azure: every level but "off".
  thinkingLevelMap: { off: null },
});
const qwen = (
  id: string,
  name: string,
  maxTokens: number,
  input: Model<Api>["input"] = TEXT,
): Facts => ({
  id: `Qwen/${id}`,
  name,
  reasoning: true,
  input,
  contextWindow: 1_000_000,
  maxTokens,
  thinkingLevelMap: { minimal: null, low: null, medium: null },
});

/**
 * Still served by the provider on 2026-12-23, so they stay offered as before:
 * - Azure retires gpt-5, gpt-5-nano on 2027-02-09, gpt-5-pro on 2027-04-07, gpt-5-mini on
 *   2027-07-13 (Microsoft Foundry's model retirement schedule).
 * - Together removes these Qwen models on 2027-01-04 (its deprecations page); from then on
 *   retired-models.ts takes them off the list.
 */
const KEPT: Readonly<Record<string, readonly (readonly [Facts, Price])[]>> = {
  azure: [
    [gpt5("gpt-5", "GPT-5"), [1.25, 10, 0.125]],
    [gpt5("gpt-5-mini", "GPT-5 Mini"), [0.25, 2, 0.025]],
    [gpt5("gpt-5-nano", "GPT-5 Nano"), [0.05, 0.4, 0.005]],
    [gpt5("gpt-5-pro", "GPT-5 Pro"), [15, 120, 0]],
  ],
  together: [
    [qwen("Qwen3.6-Plus", "Qwen3.6 Plus", 65_536), [0.5, 3, 0]],
    [qwen("Qwen3.7-Max", "Qwen3.7 Max", 131_072), [2.5, 7.5, 0.5]],
    [qwen("Qwen3.7-Plus", "Qwen3.7 Plus", 131_072), [0.32, 1.28, 0]],
    [qwen("Qwen3.8-Flash", "Qwen3.8 Flash", 131_072, IMAGE), [0.15, 0.47, 0]],
    [qwen("Qwen4-Max", "Qwen4 Max", 262_144, IMAGE), [1.5, 4.5, 0.075]],
  ],
};
const API: Readonly<Record<string, Api>> = {
  azure: "azure-openai-responses",
  together: "openai-completions",
};
const COMPAT: Readonly<Record<string, Model<Api>["compat"]>> = {
  azure: { supportsOpenAIGrammarTools: true } as Model<Api>["compat"],
  together: {
    supportsStore: false,
    supportsReasoningEffort: false,
    maxTokensField: "max_tokens",
    thinkingFormat: "together",
    supportsLongCacheRetention: false,
    supportsStrictMode: false,
  } as Model<Api>["compat"],
};
const IMAGE_LIMITS = {
  images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 } },
};

/** The provider's catalog plus the models it still serves that pi no longer lists. */
export function withKeptModels(provider: Provider): Provider {
  const kept = KEPT[provider.id];
  const api = API[provider.id];
  if (!kept || !api) return provider;
  const extra = (listed: readonly { id: string }[]) => {
    const ids = new Set(listed.map((model) => model.id));
    // Azure's address comes from the person's settings and is empty here, as in pi's own entries.
    const baseUrl = provider.getModels().find((model) => model.api === api)?.baseUrl ?? "";
    return kept.flatMap(([facts, [input, output, cacheRead]]) =>
      ids.has(facts.id) || isRetiredModel(provider.id, facts.id)
        ? []
        : [
            {
              ...facts,
              type: "chat",
              api,
              provider: provider.id,
              baseUrl,
              cost: { input, output, cacheRead, cacheWrite: 0 },
              compat: COMPAT[provider.id],
              ...(facts.input.includes("image") ? { inputLimits: IMAGE_LIMITS } : {}),
            } as Model<Api>,
          ],
    );
  };
  return {
    ...provider,
    getModels: () => {
      const models = provider.getModels();
      return [...models, ...extra(models)];
    },
    ...(provider.getAllModels
      ? {
          getAllModels: () => {
            const models = provider.getAllModels?.() ?? [];
            return [...models, ...extra(models)];
          },
        }
      : {}),
  } as Provider;
}

const known = (
  provider: string,
  api: Api,
  id: string,
  facts: Omit<Facts, "id" | "name">,
): Model<Api> => ({
  id,
  name: id,
  api,
  provider,
  baseUrl: "",
  cost: { input: -1, output: -1, cacheRead: -1, cacheWrite: -1 },
  ...facts,
});
const O_SERIES = {
  reasoning: true,
  contextWindow: 200_000,
  maxTokens: 100_000,
  thinkingLevelMap: EFFORT_FROM_LOW,
};

/**
 * What these models can do, for the person's own endpoints only: a relay or gateway can serve one
 * after its maker stopped. Without this, gpt-5-mini on a relay fell from 400k to 131k tokens of
 * context and lost its thinking levels with the update. Never offered in a list.
 */
export const DROPPED_MODEL_FACTS: readonly Model<Api>[] = [
  known("openai", "openai-responses", "gpt-5-mini", {
    reasoning: true,
    input: IMAGE,
    contextWindow: 400_000,
    maxTokens: 128_000,
    thinkingLevelMap: EFFORT_FROM_MINIMAL,
  }),
  known("openai", "openai-responses", "gpt-5-pro", {
    reasoning: true,
    input: IMAGE,
    contextWindow: 400_000,
    maxTokens: 128_000,
    thinkingLevelMap: { ...EFFORT_FROM_LOW, low: null, medium: null },
  }),
  known("openai", "openai-responses", "o3", { ...O_SERIES, input: IMAGE }),
  known("openai", "openai-responses", "o3-pro", { ...O_SERIES, input: IMAGE }),
  known("openai", "openai-responses", "o3-mini", { ...O_SERIES, input: TEXT }),
  known("openai", "openai-responses", "o4-mini", { ...O_SERIES, input: IMAGE }),
  known("openai", "openai-responses", "gpt-4.1-nano", {
    reasoning: false,
    input: IMAGE,
    contextWindow: 1_000_000,
    maxTokens: 32_768,
  }),
  known("anthropic", "anthropic-messages", "claude-sonnet-4-5", {
    reasoning: true,
    input: IMAGE,
    contextWindow: 200_000,
    maxTokens: 64_000,
  }),
  known("zai", "openai-completions", "glm-4.7", {
    reasoning: true,
    input: TEXT,
    contextWindow: 202_752,
    maxTokens: 131_072,
  }),
  known("zai", "openai-completions", "glm-5-turbo", {
    reasoning: true,
    input: TEXT,
    contextWindow: 202_752,
    maxTokens: 131_072,
  }),
];
