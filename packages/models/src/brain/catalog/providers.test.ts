import type { ModelInfo } from "@pibot/models-contract/full";
import { createRedactor, type SecretCipher } from "@pibot/secrets";
import { openDatabase, runMigrations, SecretStore } from "@pibot/storage";
import { expect, it, vi } from "vitest";
import { dispatchModels } from "./dispatch-models.ts";
import { ProviderStore } from "./providers.ts";

function providerStore(db: ReturnType<typeof openDatabase>, fetchCatalog?: typeof fetch) {
  const redactor = createRedactor();
  const cipher: SecretCipher = {
    isAvailable: async () => true,
    encrypt: async (value) => Buffer.from(value),
    decrypt: async (value) => Buffer.from(value).toString(),
  };
  return new ProviderStore(
    db,
    cipher,
    redactor,
    new SecretStore(db, cipher, redactor),
    {},
    fetchCatalog,
  );
}

it("advertises extended dispatch effort only for catalog models that support it", async () => {
  using db = openDatabase(":memory:");
  runMigrations(db);
  const legacy: ModelInfo = {
    provider: "fixture",
    id: "legacy",
    name: "Legacy",
    contextWindow: 8192,
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const models: ModelInfo[] = [
    legacy,
    { ...legacy, id: "limited", thinkingLevels: ["medium", "high", "xhigh"] },
    { ...legacy, id: "full", thinkingLevels: ["low", "medium", "high", "xhigh", "max"] },
    { ...legacy, id: "plain", reasoning: false },
  ];
  const rows = await dispatchModels(
    { db, agent: { listModels: async () => models } },
    providerStore(db),
    { chatgpt: vi.fn(), getState: vi.fn() },
    AbortSignal.timeout(5000),
  );
  expect(Object.fromEntries(rows.map((row) => [row.id, row.abilities.reasoning]))).toEqual({
    legacy: ["off", "low", "medium", "high"],
    limited: ["medium", "high", "xhigh"],
    full: ["low", "medium", "high", "xhigh", "max"],
    plain: [],
  });
});

it("keeps verified models, rates and disable choices across an empty startup catalog", async () => {
  using db = openDatabase(":memory:");
  runMigrations(db);
  const mini = { id: "bytedance/seedance-2.0-mini", priceUsdPerSecond: 0.03 };
  const flash = { id: "bytedance/seedance-2.5-flash", priceUsdPerSecond: 0.05 };
  const fetchCatalog = vi.fn<typeof fetch>();
  const others = Array.from({ length: 200 }, (_, i) => ({ id: `fixtures/video-${i}` }));
  fetchCatalog.mockResolvedValueOnce(Response.json({ data: [] }));
  const signal = new AbortController().signal;
  const store = providerStore(db, fetchCatalog);

  await store.setKey("openrouter", "test-openrouter-credential", signal);
  await store.refreshVideoCatalogForKey("openrouter", signal);
  expect(await store.listVideoModels("openrouter", false, signal)).toMatchObject({
    fallback: true,
  });
  fetchCatalog.mockResolvedValueOnce(Response.json({ data: [...others, mini, flash] }));
  const recovered = await store.listVideoModels("openrouter", true, signal);
  expect(recovered.models.slice(0, 2)).toEqual([
    { ...mini, enabled: true },
    { ...flash, enabled: true },
  ]);
  expect(recovered.models).toHaveLength(200);
  fetchCatalog.mockResolvedValueOnce(Response.json({ data: [mini, flash] }));
  await store.listVideoModels("openrouter", true, signal);
  await expect(
    store.setVideoModel("openrouter", mini.id, false, signal, () => {
      throw new Error("fixture audit failure");
    }),
  ).rejects.toThrow("fixture audit failure");
  expect(store.videoOptions("openrouter").find(({ id }) => id === mini.id)?.enabled).toBe(true);
  await store.setVideoModel("openrouter", mini.id, false, signal);

  const restarted = providerStore(db, fetchCatalog);
  fetchCatalog.mockResolvedValueOnce(Response.json({ data: [] }));
  await restarted.refreshVideoCatalogs(signal);
  expect(await restarted.listVideoModels("openrouter", false, signal)).toEqual({
    models: [
      { ...mini, enabled: false, cachedPricing: true },
      { ...flash, enabled: true, cachedPricing: true },
    ],
    fallback: false,
    unavailable: true,
  });
  expect(restarted.videoProviders()[0]?.videoModels).toEqual([{ ...flash, cachedPricing: true }]);

  const updatedFlash = { ...flash, priceUsdPerSecond: 0.06 };
  fetchCatalog.mockResolvedValueOnce(Response.json({ data: [mini, updatedFlash] }));
  expect(await restarted.listVideoModels("openrouter", true, signal)).toEqual({
    models: [
      { ...mini, enabled: false },
      { ...updatedFlash, enabled: true },
    ],
    fallback: false,
    unavailable: false,
  });
});
