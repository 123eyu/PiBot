import { RpcError, RpcErrorCodes } from "@pibot/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { createDevLink } from "../dev/fixture-link.ts";
import { memoryShare, memoryStorage } from "../dev/phone-data-scenario.ts";
import type { MobileLink } from "../transport/link-port.ts";
import { MobileRuntime } from "./runtime.ts";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

async function offline() {
  const fixture = createDevLink();
  const { computer, botId, topicId } = fixture;
  const share = memoryShare();
  const storage = memoryStorage(share);
  await storage.savePair(
    await fixture.link.pair("test", computer.name, new AbortController().signal),
  );
  const start = async (link: MobileLink = fixture.link) => {
    const runtime = new MobileRuntime(storage, link, 0);
    onTestFinished(() => runtime.dispose());
    await runtime.setForeground(false);
    await runtime.initialize();
    return runtime;
  };
  const runtime = await start();
  return { fixture, storage, runtime, share, start, id: computer.id, target: { botId, topicId } };
}

it("cancels a saved offline send and its attachment across restarts without draining it", async () => {
  const { runtime, storage, fixture, start, share, id, target } = await offline();
  const blob = share.add(new Uint8Array([1]));
  await runtime.send(target, "", undefined, [
    { kind: "file", name: "file.txt", mimeType: "text/plain", blob, bytes: 1 },
  ]);
  await runtime.send(target, "keep");
  await runtime.dispose();
  const restored = await start();
  const [first, second] = restored.getSnapshot().outbox;
  if (!first || !second) throw new Error("missing queued sends");
  expect(first.delivery).toBe("queued");
  const cancel = () => restored.discard(first.clientId, id, "cancel");
  await expect(restored.discard(first.clientId, crypto.randomUUID(), "cancel")).rejects.toThrow(
    "busy",
  );
  await expect(restored.discard(first.clientId)).rejects.toThrow("busy");
  const put = vi.spyOn(storage.data, "put").mockRejectedValueOnce(new Error("disk full"));
  await expect(cancel()).rejects.toThrow("disk full");
  put.mockRestore();
  expect(share.blobs.has(blob)).toBe(true);
  expect(restored.getSnapshot().pending).toBe(2);
  await cancel();
  await expect(cancel()).rejects.toThrow("busy");
  expect(share.blobs.has(blob)).toBe(false);
  expect(restored.getSnapshot()).toMatchObject({ pending: 1, outbox: [second] });
  await restored.dispose();
  const reopened = await start();
  expect(reopened.getSnapshot().outbox).toEqual([second]);
  await reopened.setForeground(true);
  await vi.waitFor(() => expect(reopened.getSnapshot().pending).toBe(0));
  expect(fixture.history.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["keep"]);
  await expect(reopened.discard(second.clientId, id, "cancel")).rejects.toThrow("busy");
});

it("uses a fresh ID for the same text deliberately sent again after cancellation", async () => {
  const { runtime, fixture, storage, id, target } = await offline();
  await runtime.send(target, "same text");
  const [original] = await storage.outbox(id);
  if (!original) throw new Error("missing original");
  await runtime.discard(original.clientId, id, "cancel");
  await runtime.send(target, "same text");
  const [replacement] = await storage.outbox(id);
  if (!replacement) throw new Error("missing replacement");
  expect(replacement.clientId).not.toBe(original.clientId);
  await runtime.setForeground(true);
  await vi.waitFor(() => expect(runtime.getSnapshot().pending).toBe(0));
  expect(fixture.history.filter((m) => m.role === "user").map((m) => m.content)).toEqual([
    "same text",
  ]);
});

it("rechecks a stale drain snapshot, skipping a cancelled follower while the first send is in flight", async () => {
  const { runtime, fixture, start, storage, id, target } = await offline();
  await runtime.send(target, "first");
  await runtime.send(target, "second");
  await runtime.send(target, "third");
  await runtime.dispose();
  const [first, second] = await storage.outbox(id);
  if (!first || !second) throw new Error("missing queued sends");
  const wait = latch();
  const sending = latch();
  const restored = await start({
    ...fixture.link,
    async connect(...args) {
      const connection = await fixture.link.connect(...args);
      return {
        ...connection,
        async send(...params) {
          sending.resolve();
          await wait.promise;
          return connection.send(...params);
        },
      };
    },
  });
  await restored.setForeground(true);
  try {
    await sending.promise;
    expect((await storage.outbox(id))[0]?.delivery).toBe("attempted");
    await expect(restored.discard(first.clientId, id, "cancel")).rejects.toThrow("busy");
    await restored.discard(second.clientId, id, "cancel");
  } finally {
    wait.resolve();
  }
  await vi.waitFor(() => expect(restored.getSnapshot().pending).toBe(0));
  expect(fixture.history.filter((m) => m.role === "user").map((m) => m.content)).toEqual([
    "first",
    "third",
  ]);
});

it("keeps an unconfirmed receipt through restart and reconciles the original ID exactly once", async () => {
  const { runtime, fixture, start, storage, id, target } = await offline();
  await runtime.send(target, "lost receipt");
  fixture.loseNextReceipt();
  await runtime.setForeground(true);
  await vi.waitFor(() => expect(runtime.getSnapshot().failedReason).toBe("pendingUncertain"));
  const clientId = runtime.getSnapshot().failed;
  if (!clientId) throw new Error("missing failed ID");
  await expect(runtime.discard(clientId, id, "cancel")).rejects.toThrow("busy");
  await expect(runtime.discard(clientId)).rejects.toThrow("busy");
  await runtime.dispose();
  const restored = await start();
  expect(restored.getSnapshot().outbox).toMatchObject([{ clientId, delivery: "attempted" }]);
  await expect(restored.discard(clientId, id, "cancel")).rejects.toThrow("busy");
  await restored.setForeground(true);
  await vi.waitFor(() => expect(restored.getSnapshot().pending).toBe(0));
  expect(await storage.outbox(id)).toEqual([]);
  expect(fixture.counters.sendCount).toBe(1);
});

it("keeps explicit refusal removal separate from cancelling the next queued message", async () => {
  const { runtime, fixture, start, storage, id, target } = await offline();
  await runtime.send(target, "refused");
  await runtime.send(target, "follower");
  await runtime.dispose();
  const restored = await start({
    ...fixture.link,
    async connect(...args) {
      return {
        ...(await fixture.link.connect(...args)),
        async send() {
          throw new RpcError(RpcErrorCodes.invalidParams, "invalid");
        },
      };
    },
  });
  await restored.setForeground(true);
  await vi.waitFor(() => expect(restored.getSnapshot().failedReason).toBe("pendingFailInvalid"));
  const [first, second] = await storage.outbox(id);
  if (!first || !second) throw new Error("missing queued sends");
  await restored.discard(second.clientId, id, "cancel");
  expect(restored.getSnapshot().failed).toBe(first.clientId);
  await expect(restored.discard(first.clientId, id, "cancel")).rejects.toThrow("busy");
  await restored.discard(first.clientId);
  expect(restored.getSnapshot()).toMatchObject({ pending: 0, failed: undefined });
});

it("does not infer cancellability from old or externally owned rows", async () => {
  const { runtime, storage, id, target } = await offline();
  const prior = crypto.randomUUID();
  await storage.enqueue({
    computerId: id,
    clientId: prior,
    createdAt: new Date().toISOString(),
    target,
    text: "legacy",
    addition: null,
  });
  await runtime.send(target, "handover", undefined, undefined, crypto.randomUUID());
  await runtime.send(target, "steer", undefined, undefined, undefined, {
    runId: crypto.randomUUID(),
    mode: "steer",
  });
  for (const row of await storage.outbox(id))
    await expect(runtime.discard(row.clientId, id, "cancel")).rejects.toThrow("busy");
  expect(await storage.outbox(id)).toHaveLength(3);
});

it("releases delivery expiry timers when the phone runtime shuts down", async () => {
  const { runtime, target } = await offline();
  const scheduled = vi.spyOn(globalThis, "setTimeout");
  const cleared = vi.spyOn(globalThis, "clearTimeout");
  try {
    await runtime.send(target, "first");
    await runtime.send(target, "second");
    await runtime.setForeground(true);
    await vi.waitFor(() => expect(runtime.getSnapshot().delivered).toHaveLength(2));
    const timers = scheduled.mock.calls.flatMap(([, ms], i) =>
      ms === 60_000 ? [scheduled.mock.results[i]?.value] : [],
    );
    expect(timers).toHaveLength(2);
    await runtime.dispose();
    for (const timer of timers) expect(cleared).toHaveBeenCalledWith(timer);
  } finally {
    scheduled.mockRestore();
    cleared.mockRestore();
  }
});
