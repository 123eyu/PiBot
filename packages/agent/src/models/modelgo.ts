// Curated ModelGo logical chat models exposed through its OpenAI-compatible endpoint.
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

interface ModelGoSpec {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly reasoning: boolean;
  readonly input: readonly ("text" | "image")[];
}

// Negative cost sentinels tell runtime-shared.ts to report unknown pricing instead of misstating
// gateway rates; keeping a fast, broadly available model first gives defaultModelFor a reliable test target.
const UNKNOWN_COST = { input: -1, output: -1, cacheRead: -1, cacheWrite: -1 } as const;

export const MODELGO_MODELS: readonly ModelGoSpec[] = [
  {
    id: "gpt-5.4-mini",
    name: "GPT-5.4 mini",
    contextWindow: 400_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "gpt-5.4",
    name: "GPT-5.4",
    contextWindow: 1_050_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    contextWindow: 1_050_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "gpt-5.3-codex",
    name: "GPT-5.3 Codex",
    contextWindow: 400_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "claude-sonnet-4.6",
    name: "Claude Sonnet 4.6",
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "claude-opus-4.6",
    name: "Claude Opus 4.6",
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "claude-sonnet-5.5",
    name: "Claude Sonnet 5.5",
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "claude-opus-5.5",
    name: "Claude Opus 5.5",
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "gemini-3.5-flash",
    name: "Gemini 3.5 Flash",
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "gemini-3.7-flash",
    name: "Gemini 3.7 Flash",
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "gemini-4-argon",
    name: "Gemini 4 Argon",
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "glm-5.3",
    name: "GLM-5.3",
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text"],
  },
  {
    id: "glm-5.3-flash",
    name: "GLM-5.3 Flash",
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text"],
  },
  {
    id: "kimi-k3.1-pro",
    name: "Kimi K3.1 Pro",
    contextWindow: 1_048_576,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "minimax-m3",
    name: "MiniMax-M3",
    contextWindow: 512_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text"],
  },
  {
    id: "qwen3.8-flash",
    name: "Qwen3.8 Flash",
    contextWindow: 262_144,
    maxTokens: 65_536,
    reasoning: true,
    input: ["text", "image"],
  },
  {
    id: "deepseek-flash",
    name: "DeepSeek Flash",
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    reasoning: true,
    input: ["text", "image"],
  },
];

export function modelgoModels(): ProviderModelConfig[] {
  return MODELGO_MODELS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    contextWindow: spec.contextWindow,
    maxTokens: spec.maxTokens,
    reasoning: spec.reasoning,
    input: [...spec.input],
    cost: { ...UNKNOWN_COST },
    // OpenAI-compatible gateways accept "system" everywhere, whereas "developer" can be rejected.
    compat: { supportsDeveloperRole: false },
  }));
}
