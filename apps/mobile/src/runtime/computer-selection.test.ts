import { expect, it, onTestFinished } from "vitest";
import { createDevLink } from "../dev/fixture-link.ts";
import { memoryShare, memoryStorage } from "../dev/phone-data-scenario.ts";
import type { MobileStorage } from "../storage/state.ts";
import { MobileRuntime } from "./runtime.ts";

async function coldStart(storage: MobileStorage) {
  const runtime = new MobileRuntime(storage, createDevLink().link, 0);
  onTestFinished(() => runtime.dispose());
  // Offline starts must show the right chat cache before there is a live connection.
  await runtime.setForeground(false);
  await runtime.initialize();
  return runtime;
}

it("restores the last selected computer and its own pending messages after a cold start", async () => {
  const storage = memoryStorage(memoryShare());
  const a = createDevLink(),
    b = createDevLink();
  await storage.data.put("registry", [a.computer, b.computer]);
  const runtime = await coldStart(storage);
  expect(runtime.getSnapshot().selectedId).toBe(a.computer.id);
  await runtime.select(b.computer.id);
  await runtime.send({ botId: b.botId, topicId: b.topicId }, "keep this here");
  await runtime.dispose();
  const restored = await coldStart(storage);
  expect(restored.getSnapshot()).toMatchObject({
    selectedId: b.computer.id,
    pending: 1,
    outbox: [{ computerId: b.computer.id, text: "keep this here" }],
  });
  await restored.select(a.computer.id);
  expect(restored.getSnapshot().pending).toBe(0);
  await restored.dispose();
  expect((await coldStart(storage)).getSnapshot().selectedId).toBe(a.computer.id);
  expect(await storage.outbox(b.computer.id)).toHaveLength(1);
});

it("remembers a new pairing, serializes selections and drops a forgotten choice", async () => {
  const storage = memoryStorage(memoryShare());
  const [a, b, c] = [createDevLink().computer, createDevLink().computer, createDevLink().computer];
  for (const computer of [a, b, c]) await storage.savePair({ computer, credential: "fixture" });
  const runtime = await coldStart(storage);
  expect(runtime.getSnapshot().selectedId).toBe(c.id);
  await Promise.all([runtime.select(a.id), runtime.select(b.id)]);
  await runtime.select(crypto.randomUUID());
  expect((await storage.computers()).map((d) => d.id)).toEqual([b.id, a.id, c.id]);
  await runtime.forget(b.id);
  expect(runtime.getSnapshot().selectedId).toBe(a.id);
  await runtime.dispose();
  const restored = await coldStart(storage);
  expect(restored.getSnapshot().selectedId).toBe(a.id);
  expect(restored.getSnapshot().devices.map((d) => d.id)).toEqual([a.id, c.id]);
});

it("does not replace the user's choice during an automatic wake", async () => {
  const storage = memoryStorage(memoryShare());
  const a = createDevLink(),
    b = createDevLink();
  await storage.data.put("registry", [a.computer, b.computer]);
  const runtime = await coldStart(storage);
  const controller = new AbortController();
  controller.abort();
  await runtime.wake(b.computer.id, controller.signal);
  expect(runtime.getSnapshot().selectedId).toBe(b.computer.id);
  await runtime.dispose();
  expect((await coldStart(storage)).getSnapshot().selectedId).toBe(a.computer.id);
});
