import {
  type AgentAccountStatus,
  type AgentBotSummary,
  type AgentDetection,
  type Bot,
  type CustomProvider,
  CustomProviderSchema,
  type ExternalAgentId,
  type ModelInfo,
  type Provider,
  providerPlan,
  RpcError,
  RpcErrorCodes,
  SafeSecretSchema,
} from "@pibot/protocol";
import { resolveThinkingLevel } from "@pibot/protocol-base/thinking";
import type { MobileRuntime } from "../../runtime/runtime.ts";

const TEST_TIMEOUT_MS = 80_000;
const ADAPTER_TIMEOUT_MS = 600_000;
const DETECT_TIMEOUT_MS = 90_000;

export interface HostModelsData {
  providers: Provider[];
  models: ModelInfo[];
  mainBot?: Bot;
}

export async function loadHostModels(
  runtime: MobileRuntime,
  signal?: AbortSignal,
): Promise<HostModelsData> {
  const [providers, models, bots] = await Promise.all([
    runtime.call("providers.list", undefined, signal),
    runtime.call("models.list", { availableOnly: true }, signal),
    runtime.call("bots.list", undefined, signal),
  ]);
  return {
    providers,
    models,
    mainBot: bots.find((bot) => bot.isMain),
  };
}

/** Sends the key over the encrypted session to the host; never persisted on the phone. */
export async function saveHostApiKey(
  runtime: MobileRuntime,
  providerId: string,
  apiKey: string,
  signal?: AbortSignal,
) {
  if (!SafeSecretSchema.safeParse(apiKey).success) throw new Error("hostKeyInvalid");
  return runtime.call("providers.setApiKey", { providerId, apiKey }, signal);
}

/** Creates or updates a custom/preset provider on the host; secrets stay on the host only. */
/** Only URLs the save path would accept: no credentials in the address itself. */
function plainEndpoint(baseUrl: string) {
  const url = new URL(baseUrl);
  return !(
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some((name) => /key|token|secret|password|auth/i.test(name))
  );
}

/**
 * The model ids an endpoint offers. A saved provider with no new key is asked through its saved
 * credentials (the phone never sees them); otherwise the typed URL, format and key are used once.
 */
export async function fetchHostModelIds(
  runtime: MobileRuntime,
  input: { savedProviderId?: string; baseUrl: string; api: CustomProvider["api"]; apiKey?: string },
  signal?: AbortSignal,
) {
  const found = input.savedProviderId
    ? await runtime.call(
        "customProviders.fetchSavedModels",
        { providerId: input.savedProviderId },
        signal,
      )
    : await (() => {
        const parsed = CustomProviderSchema.safeParse({
          id: "discovery",
          name: "discovery",
          baseUrl: input.baseUrl,
          api: input.api,
          ...(input.apiKey ? { apiKey: input.apiKey } : {}),
          models: [{ id: "discovery" }],
        });
        if (!parsed.success || !plainEndpoint(parsed.data.baseUrl))
          throw new Error("hostCustomInvalid");
        return runtime.call(
          "customProviders.fetchModels",
          {
            baseUrl: parsed.data.baseUrl,
            api: parsed.data.api,
            ...(parsed.data.apiKey ? { apiKey: parsed.data.apiKey } : {}),
          },
          signal,
        );
      })();
  return [...new Set(found.models.map((model) => model.id))];
}

export async function saveHostCustomProvider(
  runtime: MobileRuntime,
  input: CustomProvider,
  signal?: AbortSignal,
) {
  const parsed = CustomProviderSchema.safeParse(input);
  if (!parsed.success || !parsed.data.models.length) throw new Error("hostCustomInvalid");
  if (!plainEndpoint(parsed.data.baseUrl)) throw new Error("hostCustomInvalid");
  return runtime.call("customProviders.upsert", parsed.data, signal);
}

export interface HostTestOutcome {
  ok: boolean;
  verification?: "credentials" | "generation";
  modelCount?: number;
  sharedErrorKey?: string;
  /** The brain's error code, so a caller can tell a wrong key from a wrong API format. */
  error?: string;
}

export async function testHostProvider(
  runtime: MobileRuntime,
  providerId: string,
  modelId: string | undefined,
  signal?: AbortSignal,
): Promise<HostTestOutcome> {
  const result = await runtime.call(
    "providers.test",
    { providerId, ...(modelId ? { modelId } : {}) },
    signal,
    TEST_TIMEOUT_MS,
  );
  if (result.ok) {
    return {
      ok: true,
      verification: result.verification,
      modelCount: result.modelCount,
    };
  }
  if (result.arkPlanFailure) {
    return {
      ok: false,
      sharedErrorKey: `models.arkPlan.error.${result.arkPlanFailure}`,
    };
  }
  if (result.keyPlanMismatch && providerPlan(providerId)) {
    return {
      ok: false,
      sharedErrorKey: providerId.startsWith("qwen-")
        ? "models.planMismatch.qwen"
        : providerId.startsWith("xiaomi-")
          ? "models.planMismatch.xiaomi"
          : providerId === "kimi-coding"
            ? "models.planMismatch.kimi"
            : "models.planMismatch.zai",
    };
  }
  return {
    ok: false,
    sharedErrorKey: result.error ? `errors.${result.error}` : undefined,
    ...(result.error ? { error: result.error } : {}),
  };
}

export async function refreshOpenRouterCatalog(runtime: MobileRuntime, signal?: AbortSignal) {
  return runtime.call("models.refresh", { providerId: "openrouter" }, signal, 30_000);
}

/**
 * Sets the host's default model (and initializes the main Bot on first setup). If onboarding was
 * already completed on the host, falls back to updating defaultModel without initializeMainBot.
 */
export async function saveHostDefaultModel(
  runtime: MobileRuntime,
  input: { provider: string; modelId: string; firstSetup: boolean },
  signal?: AbortSignal,
) {
  const [bots, models] = await Promise.all([
    runtime.call("bots.list", undefined, signal),
    runtime.call("models.list", { availableOnly: true }, signal),
  ]);
  const pi = bots.find((bot) => bot.isMain);
  const model = models.find(
    (entry) =>
      entry.provider === input.provider &&
      entry.id === input.modelId &&
      entry.input.includes("text"),
  );
  if (!pi || !model) throw new Error("hostNoModelsYet");
  const preference = pi.thinkingPreference === undefined ? pi.thinkingLevel : pi.thinkingPreference;
  const defaultModel = {
    provider: model.provider,
    id: model.id,
    thinkingPreference: preference,
    thinkingLevel: resolveThinkingLevel(model, preference),
  };
  if (input.firstSetup) {
    try {
      await runtime.call("settings.set", { defaultModel, initializeMainBot: true }, signal);
      return;
    } catch (error) {
      if (
        !(error instanceof RpcError) ||
        error.code !== RpcErrorCodes.invalidParams ||
        !/onboarding already completed/i.test(error.message)
      )
        throw error;
    }
  }
  await runtime.call("settings.set", { defaultModel }, signal);
  // If Pi has no model yet (e.g. host had onboardingCompleted from an earlier run), set it too.
  if (!pi.modelProvider || !pi.modelId) {
    await runtime.call(
      "bots.update",
      { botId: pi.id, modelProvider: model.provider, modelId: model.id },
      signal,
    );
  }
}

export type HostAgentsResult =
  | { supported: false }
  | {
      supported: true;
      detection: AgentDetection;
      bots: AgentBotSummary[];
      statuses: Record<string, AgentAccountStatus>;
    };

function isUnsupportedRpc(error: unknown) {
  return (
    error instanceof RpcError &&
    (error.code === RpcErrorCodes.methodNotFound || error.code === RpcErrorCodes.unsupported)
  );
}

/**
 * Reads external agents detected on the resident host. Returns `{ supported: false }` cleanly
 * when connected to a host that does not expose external-agent RPCs to phones yet.
 */
export async function loadHostAgents(
  runtime: MobileRuntime,
  refresh: boolean,
  signal?: AbortSignal,
): Promise<HostAgentsResult> {
  let detection: AgentDetection;
  let list: { bots: AgentBotSummary[] };
  try {
    [detection, list] = await Promise.all([
      runtime.call(
        "externalAgents.detect",
        refresh ? { refresh: true } : {},
        signal,
        DETECT_TIMEOUT_MS,
      ),
      runtime.call("externalAgents.list", {}, signal),
    ]);
  } catch (error) {
    if (isUnsupportedRpc(error)) return { supported: false };
    throw error;
  }
  const statuses: Record<string, AgentAccountStatus> = {};
  await Promise.all(
    list.bots.map(async (bot) => {
      try {
        statuses[bot.botId] = await runtime.call(
          "externalAgents.status",
          { botId: bot.botId },
          signal,
        );
      } catch (error) {
        // Older or partial hosts may not expose status separately; keep unknown.
        if (!isUnsupportedRpc(error)) throw error;
      }
    }),
  );
  return { supported: true, detection, bots: list.bots, statuses };
}

export async function checkHostAgentStatus(
  runtime: MobileRuntime,
  botId: string,
  signal?: AbortSignal,
): Promise<AgentAccountStatus> {
  return runtime.call("externalAgents.checkStatus", { botId, force: true }, signal, 25_000);
}

export async function addHostAgentBot(
  runtime: MobileRuntime,
  input: { agentId: ExternalAgentId; installAdapter?: boolean },
  signal?: AbortSignal,
): Promise<{ botId: string }> {
  if (input.installAdapter) {
    await runtime.call(
      "externalAgents.installAdapter",
      { agentId: input.agentId },
      signal,
      ADAPTER_TIMEOUT_MS,
    );
  }
  return runtime.call("externalAgents.createBot", { agentId: input.agentId }, signal, 30_000);
}

/** Extracts an explicit https:// login link if the agent's status/command supplied one. */
export function extractHttpsLoginUrl(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  const match = text.match(/https:\/\/[^\s"'<>]+/i);
  if (!match) return undefined;
  try {
    const parsed = new URL(match[0]);
    return parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    // Malformed URL fragments are ignored so we never hand invalid strings to Linking.
    return undefined;
  }
}
