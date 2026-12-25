/**
 * Models a provider has shut down that pi's pinned catalog still lists. Picking one fails every
 * request with 404, and the welcome key test used to pick the cheapest of them. Source: Google's
 * Gemini API deprecations page, shutdown dates up to 2026-11-20.
 */
const RETIRED: Readonly<Record<string, ReadonlySet<string>>> = {
  google: new Set([
    "gemini-3-pro-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-2.5-computer-use-preview-10-2025",
    "gemini-2.5-pro-preview-03-25",
    "gemini-2.5-pro-preview-05-06",
    "gemini-2.5-pro-preview-06-05",
    "gemini-2.5-flash-lite-preview-09-2025",
    "gemini-2.5-flash-preview-05-20",
    "gemini-2.5-flash-preview-09-2025",
    "gemini-2.0-flash",
    "gemini-2.0-flash-001",
    "gemini-2.0-flash-lite",
    "gemini-2.0-flash-lite-001",
    "gemini-2.0-flash-lite-preview",
    "gemini-2.0-flash-lite-preview-02-05",
    "gemini-live-2.5-flash-preview",
    "gemini-2.0-flash-live-001",
    "gemini-3.1-flash-image-preview",
    "gemini-3-pro-image-preview",
    "gemini-2.5-flash-image-preview",
    "gemini-2.0-flash-preview-image-generation",
    "imagen-4.0-generate-001",
    "imagen-4.0-ultra-generate-001",
    "imagen-4.0-fast-generate-001",
    "imagen-4.0-generate-preview-06-06",
    "imagen-4.0-ultra-generate-preview-06-06",
    "imagen-3.0-generate-002",
  ]),
};

/** What the provider itself names instead, and the day the model goes when that is still ahead. */
interface Retirement {
  replacement?: string;
  from?: string;
}

/**
 * Models Pi Bot 0.3.0 offered that their provider has shut down since, with the replacement the
 * provider's own page names. Checked 2026-12-23: OpenAI's deprecations page (shut down 2026-12-11
 * and 2026-10-23), Microsoft Foundry's retirement schedule (2026-11-19), Anthropic's model
 * deprecations (2026-11-30), Z.ai's Coding Plan FAQ (only GLM-5.4, GLM-5.3 and GLM-5.3-Flash can
 * be called) and Together's deprecations. Gateways pass OpenAI's and Anthropic's models on.
 */
const RETIREMENTS: Readonly<Record<string, Readonly<Record<string, Retirement>>>> = {
  openai: {
    "gpt-5": { replacement: "gpt-6.2-sol" },
    "gpt-5-mini": { replacement: "gpt-6.1-terra" },
    "gpt-5-nano": { replacement: "gpt-6-luna" },
    "gpt-5-pro": { replacement: "gpt-6.2-sol" },
    o3: { replacement: "gpt-6.2-sol" },
    "o3-pro": { replacement: "gpt-6.2-sol" },
  },
  azure: {
    o3: { replacement: "gpt-5.6-sol" },
    "o3-pro": { replacement: "gpt-5.6-sol" },
  },
  "cloudflare-ai-gateway": {
    "gpt-5": { replacement: "gpt-6.2-sol" },
    "gpt-5-mini": { replacement: "gpt-6.1-terra" },
    "gpt-5-nano": { replacement: "gpt-6-luna" },
    "gpt-4.1-nano": { replacement: "gpt-5.6-luna" },
    o3: { replacement: "gpt-6.2-sol" },
    "o3-mini": { replacement: "gpt-5.6-sol" },
    "o4-mini": { replacement: "gpt-5.6-terra" },
    // Anthropic names claude-sonnet-5-6, which this gateway does not list yet.
    "claude-sonnet-4-5": {},
  },
  "vercel-ai-gateway": {
    "openai/o1": { replacement: "openai/gpt-5.6-sol" },
    "openai/o4-mini": { replacement: "openai/gpt-5.6-terra" },
  },
  zai: {
    "glm-4.7": {},
    "glm-5-turbo": {},
    "glm-5.2": {},
    "glm-5.2-highspeed": {},
    "glm-5.3-highspeed": {},
  },
  together: {
    "Qwen/Qwen3.6-Plus": { from: "2027-01-04" },
    "Qwen/Qwen3.7-Max": { from: "2027-01-04" },
    "Qwen/Qwen3.7-Plus": { from: "2027-01-04" },
    "Qwen/Qwen3.8-Flash": { from: "2027-01-04" },
    "Qwen/Qwen4-Max": { from: "2027-01-04" },
  },
};

function retirement(provider: string, id: string): Retirement | undefined {
  const models = Object.hasOwn(RETIREMENTS, provider) ? RETIREMENTS[provider] : undefined;
  return models && Object.hasOwn(models, id) ? models[id] : undefined;
}

export function isRetiredModel(provider: string, id: string): boolean {
  if (RETIRED[provider]?.has(id)) return true;
  const known = retirement(provider, id);
  return !!known && (!known.from || Date.parse(known.from) <= Date.now());
}

/** The provider's own suggestion for a model it shut down. Only ever shown, never switched to. */
export function retiredModelReplacement(provider: string, id: string): string | undefined {
  return retirement(provider, id)?.replacement;
}
