import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { z } from "zod";
import { inferCustomModelLimits } from "./custom-models.ts";

const price = z.string().max(64).optional();
const tokens = z.number().int().positive().max(100_000_000);
const entry = z.object({
  id: z.string().min(1).max(300),
  name: z.string().min(1).max(500),
  context_length: tokens,
  architecture: z.object({
    input_modalities: z.array(z.string()),
    output_modalities: z.array(z.string()),
  }),
  top_provider: z.object({ max_completion_tokens: tokens.nullable().optional() }).optional(),
  supported_parameters: z.array(z.string()).optional(),
  pricing: z
    .object({
      prompt: price,
      completion: price,
      image_output: price,
      input_cache_read: price,
      input_cache_write: price,
    })
    .optional(),
});
const cost = z.union([z.literal(-1), z.number().finite().nonnegative()]);
export const CatalogModelSchema = z.strictObject({
  id: z.string().min(1).max(300),
  name: z.string().min(1).max(500),
  contextWindow: tokens,
  maxTokens: tokens,
  reasoning: z.boolean(),
  input: z
    .array(z.enum(["text", "image"]))
    .min(1)
    .max(2),
  cost: z.strictObject({ input: cost, output: cost, cacheRead: cost, cacheWrite: cost }),
  /**
   * Whether OpenRouter lists tool calling for the model. Absent in caches written before it was
   * recorded, so callers treat a missing value as unknown rather than as support.
   */
  tools: z.boolean().optional(),
});
const CatalogImageSchema = CatalogModelSchema.extend({
  chatImage: z.literal(true).optional(),
  textOutput: z.literal(true).optional(),
  perImage: z.number().finite().positive().optional(),
});
export const CatalogSnapshotSchema = z
  .strictObject({
    version: z.literal(1),
    updatedAt: z.iso.datetime(),
    models: z.array(CatalogModelSchema).min(1).max(10000),
    imageModels: z.array(CatalogImageSchema).max(10000).default([]),
  })
  .refine(
    (snapshot) =>
      new Set(snapshot.models.map((model) => model.id)).size === snapshot.models.length &&
      snapshot.models.every(
        (model) => model.maxTokens <= model.contextWindow && model.input.includes("text"),
      ),
  );
export type CatalogSnapshot = z.infer<typeof CatalogSnapshotSchema>;

function rate(value?: string) {
  if (value === undefined || value.trim() === "") return -1;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number * 1_000_000 : -1;
}

export async function fetchOpenRouterCatalog(signal: AbortSignal): Promise<CatalogSnapshot> {
  // This is public metadata. Never attach a user's API key or accept a server-supplied endpoint.
  const response = await fetch("https://openrouter.ai/api/v1/models", {
    signal,
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Model catalog unavailable");
  }
  const body = z
    .object({ data: z.array(z.unknown()).min(1).max(10000) })
    .parse(await readCatalogJson(response, signal));
  const models: CatalogSnapshot["models"] = [];
  const ids = new Set<string>();
  const outputImages = new Map<string, z.infer<typeof CatalogImageSchema>>();
  for (const raw of body.data) {
    const { architecture } = entry.pick({ architecture: true }).parse(raw);
    if (!architecture.input_modalities.includes("text")) continue;
    if (architecture.output_modalities.includes("image")) {
      const parsed = entry.safeParse(raw);
      if (parsed.success) {
        const { id, name, context_length, pricing } = parsed.data;
        outputImages.set(id, {
          id,
          name,
          contextWindow: context_length,
          maxTokens: context_length,
          reasoning: false,
          input: architecture.input_modalities.includes("image") ? ["text", "image"] : ["text"],
          cost: {
            input: rate(pricing?.prompt),
            output: rate(pricing?.image_output),
            cacheRead: -1,
            cacheWrite: -1,
          },
          chatImage: true,
          ...(architecture.output_modalities.includes("text") ? { textOutput: true as const } : {}),
        });
      }
      continue;
    }
    if (!architecture.output_modalities.includes("text")) continue;
    const model = entry.parse(raw);
    if (ids.has(model.id)) throw new Error("Duplicate catalog model");
    ids.add(model.id);
    const inferred = inferCustomModelLimits(model.id);
    models.push({
      id: model.id,
      name: model.name,
      contextWindow: model.context_length,
      maxTokens: Math.min(
        model.context_length,
        model.top_provider?.max_completion_tokens ?? inferred.maxTokens,
      ),
      input: model.architecture.input_modalities.includes("image") ? ["text", "image"] : ["text"],
      reasoning: model.supported_parameters?.includes("reasoning") ?? false,
      tools: model.supported_parameters?.includes("tools") ?? false,
      cost: {
        input: rate(model.pricing?.prompt),
        output: rate(model.pricing?.completion),
        cacheRead: rate(model.pricing?.input_cache_read),
        cacheWrite: rate(model.pricing?.input_cache_write),
      },
    });
  }
  signal.throwIfAborted();
  // Image generation has a separate public catalog. Keep it independent from the chat list:
  // OpenRouter adds/removes image providers more often and the chat endpoint intentionally
  // excludes image-only entries. A stale or temporarily unavailable image endpoint must not
  // discard an otherwise valid chat catalog.
  const direct = await fetchOpenRouterImageCatalog(signal);
  for (const model of direct) {
    const shared = outputImages.get(model.id);
    outputImages.set(model.id, { ...model, cost: shared?.cost ?? model.cost });
  }
  signal.throwIfAborted();
  const imageModels = [...outputImages.values()];
  return CatalogSnapshotSchema.parse({
    version: 1,
    updatedAt: new Date().toISOString(),
    models,
    imageModels,
  });
}

async function readCatalogJson(
  response: Response,
  signal: AbortSignal,
  maxBytes = 8 * 1024 * 1024,
): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Model catalog missing");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("Model catalog too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const EndpointPricesSchema = z.object({
  endpoints: z
    .array(
      z.object({
        pricing: z
          .array(
            z.object({
              billable: z.string(),
              unit: z.string(),
              cost_usd: z.number().finite().nonnegative(),
            }),
          )
          .optional(),
      }),
    )
    .max(100),
});

async function imagePrices(models: CatalogSnapshot["imageModels"], parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(6000)]);
  const eligible = models
    .filter(({ id }) => /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(id))
    .sort(
      (a, b) =>
        Number(b.id.startsWith("bytedance-seed/")) - Number(a.id.startsWith("bytedance-seed/")),
    );
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, eligible.length) }, async () => {
      while (!signal.aborted && index < Math.min(eligible.length, 100)) {
        const model = eligible[index++];
        if (!model) break;
        try {
          const response = await fetch(
            `https://openrouter.ai/api/v1/images/models/${model.id}/endpoints`,
            {
              signal,
              redirect: "error",
            },
          );
          if (!response.ok) {
            await response.body?.cancel();
            continue;
          }
          const parsed = EndpointPricesSchema.parse(
            await readCatalogJson(response, signal, 512 * 1024),
          );
          const costs = parsed.endpoints.flatMap((endpoint) =>
            (endpoint.pricing ?? [])
              .filter((row) => row.billable === "output_image" && row.unit === "image")
              .map((row) => row.cost_usd),
          );
          const price = Math.min(...costs);
          if (price > 0 && Number.isFinite(price)) model.perImage = price;
        } catch {
          // A missing endpoint price leaves the model usable with no per-image quote.
        }
      }
    }),
  );
}

async function fetchOpenRouterImageCatalog(
  signal: AbortSignal,
): Promise<CatalogSnapshot["imageModels"]> {
  try {
    const response = await fetch("https://openrouter.ai/api/v1/images/models", {
      signal,
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      return [];
    }
    const body = z
      .object({ data: z.array(z.unknown()).max(10000) })
      .parse(await readCatalogJson(response, signal));
    const result: CatalogSnapshot["imageModels"] = [];
    const ids = new Set<string>();
    for (const raw of body.data) {
      const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const id = typeof value.id === "string" ? value.id : "";
      const name = typeof value.name === "string" ? value.name : id;
      const architecture =
        value.architecture && typeof value.architecture === "object"
          ? (value.architecture as Record<string, unknown>)
          : {};
      const inputModalities = Array.isArray(architecture.input_modalities)
        ? architecture.input_modalities.filter((item): item is string => typeof item === "string")
        : ["text"];
      const output = architecture.output_modalities;
      if (
        !id ||
        id.length > 300 ||
        !name ||
        name.length > 500 ||
        ids.has(id) ||
        !inputModalities.includes("text") ||
        !Array.isArray(output) ||
        !output.includes("image")
      )
        continue;
      const contextLength = Number(value.context_length ?? 128_000);
      if (!tokens.safeParse(contextLength).success) continue;
      ids.add(id);
      result.push({
        id,
        name,
        contextWindow: contextLength,
        maxTokens: contextLength,
        reasoning: false,
        ...(output.includes("text") ? { textOutput: true as const } : {}),
        input: inputModalities.includes("image") ? ["text", "image"] : ["text"],
        cost: { input: -1, output: -1, cacheRead: -1, cacheWrite: -1 },
      });
    }
    await imagePrices(result, signal);
    return result;
  } catch {
    return [];
  }
}

export function withOpenRouterCatalog(provider: Provider, snapshot?: CatalogSnapshot): Provider {
  if (provider.id !== "openrouter" || !snapshot) return provider;
  const known = new Map(provider.getModels().map((model) => [model.id, model]));
  // The tool flag is Pi Bot's own catalog metadata, not a pi model field.
  const models: Model<Api>[] = snapshot.models.map(({ tools: _tools, ...model }) => ({
    // Keep SDK-specific compatibility and thinking mappings for already known model IDs.
    ...known.get(model.id),
    ...model,
    provider: "openrouter",
    api: known.get(model.id)?.api ?? "openai-completions",
    baseUrl: known.get(model.id)?.baseUrl ?? "https://openrouter.ai/api/v1",
  }));
  const imageModels = new Map(
    (provider.getAllModels?.() ?? []).flatMap((model) =>
      model.type === "image" ? [[model.id, model] as const] : [],
    ),
  );
  for (const { chatImage, textOutput, perImage, ...metadata } of snapshot.imageModels) {
    const model = {
      ...metadata,
      type: "image" as const,
      provider: "openrouter",
      api: chatImage ? "openrouter-chat-images" : "openrouter-images",
      baseUrl: "https://openrouter.ai/api/v1",
      output: textOutput ? (["image", "text"] as const) : (["image"] as const),
      ...(perImage ? { openRouterPrice: perImage } : {}),
    };
    imageModels.set(model.id, { ...model, output: [...model.output] });
  }
  const other =
    provider
      .getAllModels?.()
      .filter((model) => model.type && model.type !== "chat" && model.type !== "image") ?? [];
  return {
    ...provider,
    getModels: () => models,
    getAllModels: () => [...models, ...imageModels.values(), ...other],
  };
}
