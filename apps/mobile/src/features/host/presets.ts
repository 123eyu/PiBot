import {
  ARK_AGENT_PLAN_AUTO_MODEL,
  ARK_AGENT_PLAN_ID,
  ARK_AGENT_PLAN_NAME,
  ARK_AGENT_PLAN_URL,
  type CustomProvider,
  type ModelInfo,
  type Provider,
  providerFamily,
} from "@pibot/protocol";

export const OPENROUTER_ID = "openrouter";
// Same as the desktop welcome: the alias for DeepSeek's newest Flash model, which takes images.
export const OPENROUTER_START_MODEL = "~deepseek/deepseek-flash-latest";
export const OPENROUTER_KEY_URL = "https://openrouter.ai/keys";

export const RESIDENT_PROVIDER_GROUPS = [
  "common",
  "gateway",
  "cloud",
  "fast",
  "local",
  "other",
  "subscription",
] as const;

export interface ResidentCustomPreset {
  id: string;
  name: string;
  group: Provider["group"];
  urls: Record<string, string>;
  api: CustomProvider["api"];
  requiresKey: boolean;
  defaultModels?: readonly string[];
  compat?: { supportsDeveloperRole?: boolean };
  useArkLabel?: boolean;
}

/** Text-capable custom & regional presets aligned with desktop's Models catalog. */
export const RESIDENT_CUSTOM_PRESETS: Record<string, ResidentCustomPreset> = {
  [ARK_AGENT_PLAN_ID]: {
    id: ARK_AGENT_PLAN_ID,
    name: ARK_AGENT_PLAN_NAME,
    group: "subscription",
    urls: { china: ARK_AGENT_PLAN_URL },
    api: "openai-completions",
    requiresKey: true,
    defaultModels: [ARK_AGENT_PLAN_AUTO_MODEL],
    useArkLabel: true,
  },
  "zai-api": {
    id: "zai-api",
    name: "Z.ai API",
    group: "local",
    urls: {
      global: "https://api.z.ai/api/paas/v4",
      china: "https://open.bigmodel.cn/api/paas/v4",
    },
    api: "openai-completions",
    requiresKey: true,
  },
  "qwen-api": {
    id: "qwen-api",
    name: "Qwen API",
    group: "local",
    urls: {
      global: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
      china: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    },
    api: "openai-completions",
    requiresKey: true,
  },
  ollama: {
    id: "ollama",
    name: "Ollama",
    group: "local",
    urls: { local: "http://127.0.0.1:11434/v1" },
    api: "openai-completions",
    requiresKey: false,
    compat: { supportsDeveloperRole: false },
  },
  lmstudio: {
    id: "lmstudio",
    name: "LM Studio",
    group: "local",
    urls: { local: "http://127.0.0.1:1234/v1" },
    api: "openai-completions",
    requiresKey: false,
  },
  omlx: {
    id: "omlx",
    name: "oMLX",
    group: "local",
    urls: { local: "http://127.0.0.1:8000/v1" },
    api: "openai-completions",
    requiresKey: false,
  },
  vllm: {
    id: "vllm",
    name: "vLLM",
    group: "local",
    urls: { local: "http://127.0.0.1:8000/v1" },
    api: "openai-completions",
    requiresKey: false,
  },
};

export const NEW_CUSTOM_ID = "new-custom";

export function residentProviderCatalog(
  providers: readonly Provider[],
  customLabel: string,
  arkLabel: string,
): Provider[] {
  // Resident phone setup uses API-key and custom providers (no desktop OAuth or cloud IAM).
  const supported = providers
    .filter(
      (provider) =>
        provider.available &&
        (provider.auth === "apiKey" || provider.auth === "custom") &&
        (provider.id !== "custom" || provider.configured),
    )
    .map((provider) =>
      provider.id === ARK_AGENT_PLAN_ID && provider.name === ARK_AGENT_PLAN_NAME
        ? { ...provider, name: arkLabel }
        : provider,
    );
  const existing = new Set(supported.map((provider) => `${provider.id}\0${provider.auth}`));
  const extras: Provider[] = [
    ...Object.values(RESIDENT_CUSTOM_PRESETS).map((preset) => ({
      id: preset.id,
      name: preset.useArkLabel ? arkLabel : preset.name,
      group: preset.group,
      auth: "custom" as const,
      baseUrl: Object.values(preset.urls)[0],
      modelCount: 0,
      configured: false,
      envDetected: false,
      available: true,
    })),
    {
      id: NEW_CUSTOM_ID,
      name: customLabel,
      group: "local" as const,
      auth: "custom" as const,
      modelCount: 0,
      configured: false,
      envDetected: false,
      available: true,
    },
  ];
  return [...supported, ...extras.filter((entry) => !existing.has(`${entry.id}\0${entry.auth}`))];
}

/** Collapse regional variants of built-in API-key providers into one picker entry. */
export function groupedResidentProviders(catalog: readonly Provider[]): Provider[] {
  const families = new Map<string, Provider>();
  const entries: Provider[] = [];
  for (const provider of catalog) {
    const family = provider.auth !== "custom" && providerFamily(provider.id);
    if (!family) {
      entries.push(provider);
      continue;
    }
    const previous = families.get(family.name);
    if (!previous || (!previous.configured && provider.configured))
      families.set(family.name, provider);
  }
  return [...entries, ...families.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/** Text models belonging to configured, available API-key or custom providers on this host. */
export function configuredTextModels(
  providers: readonly Provider[],
  models: readonly ModelInfo[],
): ModelInfo[] {
  const active = new Set(
    providers
      .filter(
        (provider) =>
          provider.available &&
          provider.configured &&
          (provider.selectedAuth === undefined || provider.selectedAuth === provider.auth),
      )
      .map((provider) => provider.id),
  );
  return models.filter((model) => active.has(model.provider) && model.input.includes("text"));
}

/** Picks a sensible starting model for a newly configured provider (OpenRouter, Ark, or first). */
export function preferredModelForProvider(
  provider: Provider | undefined,
  models: readonly ModelInfo[],
  freeModelId?: string,
): ModelInfo | undefined {
  if (!models.length) return undefined;
  const scoped = provider ? models.filter((m) => m.provider === provider.id) : models;
  const list = scoped.length ? scoped : models;
  const preferredId =
    freeModelId ??
    provider?.freeModel?.id ??
    (provider?.id === ARK_AGENT_PLAN_ID
      ? ARK_AGENT_PLAN_AUTO_MODEL
      : provider?.id === OPENROUTER_ID
        ? OPENROUTER_START_MODEL
        : undefined);
  if (preferredId) {
    const match = list.find((m) => m.id === preferredId);
    if (match) return match;
  }
  return list[0];
}

/** Parses newline- or comma-separated model IDs, trimming whitespace and deduplicating. */
export function parseCustomModelIds(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\r\n,]+/)) {
    const id = part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
