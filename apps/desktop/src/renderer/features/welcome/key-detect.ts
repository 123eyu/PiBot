import type { Provider } from "@pibot/protocol";

export type KeyDetection =
  | { kind: "exact"; providerId: string }
  | { kind: "ambiguous"; providerIds: string[] }
  | { kind: "unknown" };

/** Prefix rules ordered from most specific to least specific so `sk-ant-` matches before `sk-`. */
const EXACT_PREFIXES: readonly { prefix: string; providerId: string; minLength: number }[] = [
  { prefix: "sk-ant-", providerId: "anthropic", minLength: 20 },
  { prefix: "sk-or-v1-", providerId: "openrouter", minLength: 20 },
  { prefix: "sk-or-", providerId: "openrouter", minLength: 20 },
  { prefix: "sk-proj-", providerId: "openai", minLength: 20 },
  { prefix: "sk-svcacct-", providerId: "openai", minLength: 20 },
  { prefix: "AIza", providerId: "google", minLength: 30 },
  { prefix: "xai-", providerId: "xai", minLength: 20 },
  { prefix: "gsk_", providerId: "groq", minLength: 20 },
  { prefix: "hf_", providerId: "huggingface", minLength: 20 },
  { prefix: "csk-", providerId: "cerebras", minLength: 20 },
  { prefix: "fw_", providerId: "fireworks", minLength: 20 },
  { prefix: "nvapi-", providerId: "nvidia", minLength: 20 },
];

const AMBIGUOUS_SK_PROVIDERS = ["openai", "deepseek", "moonshotai", "moonshotai-cn"] as const;

const CONSOLE_URLS: Readonly<Record<string, string>> = {
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  openrouter: "https://openrouter.ai/keys",
  google: "https://aistudio.google.com/apikey",
  deepseek: "https://platform.deepseek.com/api_keys",
  xai: "https://console.x.ai/",
  groq: "https://console.groq.com/keys",
  moonshotai: "https://platform.moonshot.ai/console/api-keys",
  "moonshotai-cn": "https://platform.moonshot.cn/console/api-keys",
  huggingface: "https://huggingface.co/settings/tokens",
};

/** Heuristic for Step 2's global paste handler: only hijack clipboard text that looks like a key. */
export function looksLikeApiKey(raw: string): boolean {
  const value = raw.trim();
  if (value.length < 20 || value.length > 512 || /\s/.test(value)) return false;
  if (
    EXACT_PREFIXES.some((rule) => value.startsWith(rule.prefix) && value.length >= rule.minLength)
  )
    return true;
  return /^sk-[A-Za-z0-9_-]{20,}$/.test(value);
}

/** Identifies the likely provider purely from the key's prefix without persisting or logging it. */
export function detectProviderFromKey(raw: string, catalog: readonly Provider[]): KeyDetection {
  const value = raw.trim();
  if (!value || /\s/.test(value)) return { kind: "unknown" };
  const available = new Set(
    catalog.filter((entry) => entry.auth === "apiKey" && entry.available).map((entry) => entry.id),
  );
  for (const rule of EXACT_PREFIXES) {
    if (
      value.startsWith(rule.prefix) &&
      value.length >= rule.minLength &&
      available.has(rule.providerId)
    )
      return { kind: "exact", providerId: rule.providerId };
  }
  if (/^sk-[A-Za-z0-9_-]{20,}$/.test(value)) {
    const candidates = AMBIGUOUS_SK_PROVIDERS.filter((id) => available.has(id));
    if (candidates.length === 1 && candidates[0])
      return { kind: "exact", providerId: candidates[0] };
    if (candidates.length > 1) return { kind: "ambiguous", providerIds: candidates };
  }
  return { kind: "unknown" };
}

export function providerConsoleUrl(providerId: string): string | undefined {
  return CONSOLE_URLS[providerId];
}
