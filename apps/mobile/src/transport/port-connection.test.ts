import { MessageChannel, type MessagePort } from "node:worker_threads";
import { createPeer, Methods, type Port } from "@pibot/protocol";
import { expect, it } from "vitest";
import { z } from "zod";
import { memoryBlobFiles } from "../storage/file-cache.ts";
import { MobileStorage } from "../storage/state.ts";
import { portConnection } from "./port-connection.ts";
import { MobileRemoteMethods } from "./remote-peer.ts";

function rpcPort(channel: MessagePort): Port {
  return {
    post: (message) => channel.postMessage(message),
    onMessage(listener) {
      channel.on("message", listener);
      return () => channel.off("message", listener);
    },
  };
}

it("connects a new phone to a desktop that only accepts the 0.1.2 identity request", async () => {
  const { port1, port2 } = new MessageChannel();
  const id = crypto.randomUUID();
  const requests: unknown[] = [];
  port1.on("message", (message) => requests.push(message.params));
  const desktop = createPeer(rpcPort(port1), {
    methods: {
      "devices.self": {
        params: z.strictObject({}).optional(),
        result: Methods["devices.self"].result,
      },
    },
    events: {},
  });
  desktop.handle("devices.self", async () => ({
    desktopId: id,
    desktopName: "Desktop",
    deviceId: id,
    deviceName: "Phone",
    lanAddresses: [],
    direct: Methods["devices.self"].result.shape.direct.parse(undefined),
  }));
  const closed = new AbortController();
  const phone = portConnection({
    port: rpcPort(port2),
    closed: closed.signal,
    close: async () => closed.abort(),
  });
  try {
    await expect(phone.self(closed.signal)).resolves.toMatchObject({ id, name: "Desktop" });
    expect(requests).toEqual([
      {
        extendedThinking: 1,
        residentHost: 1,
        residentBrowser: 1,
        runOrigin: 2,
        groupEvidence: 1,
        memoryLayers: 1,
        compactionParts: 1,
        inheritedModels: 1,
        phoneFallback: 2,
        slowActivity: 1,
      },
      {
        extendedThinking: 1,
        residentHost: 1,
        residentBrowser: 1,
        runOrigin: 2,
        groupEvidence: 1,
        memoryLayers: 1,
        compactionParts: 1,
        inheritedModels: 1,
        phoneFallback: 2,
      },
      {
        extendedThinking: 1,
        residentHost: 1,
        residentBrowser: 1,
        runOrigin: 2,
        groupEvidence: 1,
        memoryLayers: 1,
        compactionParts: 1,
        inheritedModels: 1,
        phoneFallback: 1,
      },
      {
        extendedThinking: 1,
        residentHost: 1,
        runOrigin: 2,
        groupEvidence: 1,
        memoryLayers: 1,
        compactionParts: 1,
        inheritedModels: 1,
        phoneFallback: 1,
      },
      {
        extendedThinking: 1,
        residentHost: 1,
        runOrigin: 2,
        groupEvidence: 1,
        memoryLayers: 1,
        compactionParts: 1,
        inheritedModels: 1,
      },
      {
        extendedThinking: 1,
        runOrigin: 2,
        groupEvidence: 1,
        memoryLayers: 1,
        compactionParts: 1,
        inheritedModels: 1,
      },
      {
        extendedThinking: 1,
        runOrigin: 2,
        groupEvidence: 1,
        memoryLayers: 1,
        compactionParts: 1,
      },
      { extendedThinking: 1, runOrigin: 2, groupEvidence: 1, memoryLayers: 1 },
      { extendedThinking: 1, runOrigin: 2, groupEvidence: 1 },
      { extendedThinking: 1, runOrigin: 1, groupEvidence: 1 },
      { extendedThinking: 1, runOrigin: 1 },
      { extendedThinking: 1 },
      undefined,
    ]);
  } finally {
    await phone.close();
    desktop.dispose();
    port1.close();
    port2.close();
  }
});

it("keeps a saved addition tied to its run after a restart and refuses to downgrade it", async () => {
  const { port1, port2 } = new MessageChannel();
  const id = crypto.randomUUID();
  const saves = new Map<string, unknown>();
  const storage = () =>
    new MobileStorage(
      {
        get: async (key) => structuredClone(saves.get(key)),
        put: async (key, value) => void saves.set(key, structuredClone(value)),
        removePrefix: async () => {},
        close: async () => {},
      },
      { get: async () => null, set: async () => {}, remove: async () => {} },
      memoryBlobFiles(),
    );
  const pending = {
    computerId: id,
    clientId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    target: { botId: crypto.randomUUID(), topicId: crypto.randomUUID() },
    text: "Add this",
    addition: { mode: "followUp" as const, runId: crypto.randomUUID() },
  };
  await storage().enqueue(pending);
  const [saved] = await storage().outbox(id);
  expect(saved).toEqual(pending);
  if (!saved) throw new Error("missing addition");
  let enabled = false;
  const sends: unknown[] = [];
  const desktop = createPeer(rpcPort(port1), { methods: MobileRemoteMethods, events: {} });
  desktop.handle("devices.self", async () => ({
    desktopId: id,
    desktopName: "Computer",
    deviceId: id,
    deviceName: "Phone",
    lanAddresses: [],
    direct: Methods["devices.self"].result.shape.direct.parse(undefined),
    ...(enabled ? { durableAdditions: 1 as const } : {}),
  }));
  desktop.handle("chat.send", async (params) => {
    sends.push(params);
    return {
      userMessageId: params.clientMessageId,
      assistantMessageId: id,
      runId: id,
      conversationId: params.topicId,
    };
  });
  const closed = new AbortController();
  const phone = portConnection({
    port: rpcPort(port2),
    closed: closed.signal,
    close: async () => closed.abort(),
  });
  try {
    await phone.self(closed.signal);
    await expect(phone.send(saved, closed.signal)).rejects.toThrow("remote_addition_unsupported");
    expect(sends).toEqual([]);
    // Even without support old hosts still receive ordinary sends and their attachments.
    const { addition: _target, ...legacy } = saved;
    const ordinary = { ...legacy, clientId: crypto.randomUUID(), addition: null };
    const fileId = crypto.randomUUID();
    await phone.send(ordinary, closed.signal, [fileId]);
    expect(sends.shift()).toEqual({
      ...saved.target,
      text: saved.text,
      clientMessageId: ordinary.clientId,
      attachmentIds: [fileId],
    });
    enabled = true;
    await phone.self(closed.signal);
    // Missing metadata on pre-upgrade rows must not opt them out of the compatibility path.
    await phone.send(legacy, closed.signal);
    expect(sends.shift()).not.toHaveProperty("addition");
    await phone.send(ordinary, closed.signal);
    expect(sends.shift()).toHaveProperty("addition", null);
    await phone.send(saved, closed.signal);
    await phone.send(saved, closed.signal);
    expect(sends).toEqual(
      Array(2).fill({
        ...saved.target,
        clientMessageId: saved.clientId,
        text: saved.text,
        addition: saved.addition,
      }),
    );
    await storage().acknowledge(id, saved.clientId);
    expect(await storage().outbox(id)).toEqual([]);
  } finally {
    await phone.close();
    desktop.dispose();
    port1.close();
    port2.close();
  }
});
