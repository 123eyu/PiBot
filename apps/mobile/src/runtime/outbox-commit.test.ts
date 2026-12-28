import { expect, it, onTestFinished, vi } from "vitest";
import { createDevLink } from "../dev/fixture-link.ts";
import { memoryBlobFiles } from "../storage/file-cache.ts";
import { openLocalData } from "../storage/native.ts";
import { MobileStorage } from "../storage/state.ts";
import { MobileRuntime } from "./runtime.ts";

const runAsync = vi.hoisted(() => vi.fn(async (_sql: string, ..._params: unknown[]) => {}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => ({
    execAsync: async () => {},
    runAsync,
    closeAsync: async () => {},
  }),
}));

it("does not run fallible cache eviction after committing an outbox write", async () => {
  const store = await openLocalData();
  onTestFinished(async () => {
    runAsync.mockReset();
    await store.close();
  });
  runAsync.mockImplementation(async (sql) => {
    if (sql.startsWith("DELETE")) throw new Error("database busy");
  });
  await expect(store.put("outbox:device", [{ clientId: "original" }])).resolves.toBeUndefined();
  expect(runAsync).toHaveBeenCalledTimes(1);
  expect(runAsync.mock.calls[0]?.[0]).toMatch(/^INSERT OR REPLACE/);
  // Cache maintenance still runs on actual cache writes.
  await expect(store.put("cache:device:topic", [])).rejects.toThrow("database busy");
});

it("keeps a committed addition under its original ID if refreshing the phone outbox fails", async () => {
  const fixture = createDevLink();
  const id = fixture.computer.id;
  const values = new Map<string, unknown>([["registry", [fixture.computer]]]);
  let failRefresh = false;
  let failWrite = false;
  const storage = new MobileStorage(
    {
      async get(key) {
        if (key === `outbox:${id}` && failRefresh) {
          failRefresh = false;
          throw new Error("read unavailable");
        }
        return structuredClone(values.get(key));
      },
      async put(key, value) {
        if (key === `outbox:${id}`) {
          if (failWrite) throw new Error("write unavailable");
          failRefresh = true;
        }
        values.set(key, structuredClone(value));
      },
      removePrefix: async () => {},
      close: async () => {},
    },
    { get: async () => null, set: async () => {}, remove: async () => {} },
    memoryBlobFiles(),
  );
  const runtime = new MobileRuntime(storage, fixture.link, 0);
  onTestFinished(() => runtime.dispose());
  await runtime.setForeground(false);
  await runtime.initialize();
  const target = { botId: fixture.botId, topicId: fixture.topicId };
  const addition = { runId: crypto.randomUUID(), mode: "steer" as const };
  const clientId = crypto.randomUUID();
  const send = (id: string) =>
    runtime.send(target, "Keep it short", undefined, undefined, id, addition);
  await expect(send(clientId)).resolves.toBeUndefined();
  expect(failRefresh).toBe(false);
  expect(runtime.getSnapshot().pending).toBe(1);
  expect(runtime.getSnapshot().outbox).toMatchObject([{ clientId, addition }]);
  expect(await storage.outbox(id)).toEqual(runtime.getSnapshot().outbox);
  // An actual pre-commit refusal still leaves the draft with the composer.
  failWrite = true;
  await expect(send(crypto.randomUUID())).rejects.toThrow("write unavailable");
  expect(runtime.getSnapshot().outbox).toMatchObject([{ clientId, addition }]);
  expect(await storage.outbox(id)).toEqual(runtime.getSnapshot().outbox);
});
