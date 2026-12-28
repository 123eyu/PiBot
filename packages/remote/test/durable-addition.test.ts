import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createPeer,
  Events,
  type MethodParams,
  Methods,
  PhoneSendParamsSchema,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import { expect, it } from "vitest";
import { memoryPorts } from "../dev/transport/memory.ts";
import { PhoneBrowser } from "../src/brain/browser/phone-browser.ts";
import { PhoneEventBuffer } from "../src/brain/rpc/event-buffer.ts";
import { phoneGateway } from "../src/brain/rpc/gateway.ts";
import type { RemoteKernelPort } from "../src/brain/rpc/port.ts";
import { RemoteReceiptsRepo } from "../src/store/index.ts";

const makeRequest = () => ({
  botId: randomUUID(),
  topicId: randomUUID(),
  text: "Keep it short",
  clientMessageId: randomUUID(),
  addition: { runId: randomUUID(), mode: "steer" as const },
});
const appendResult = (input: unknown) => {
  const { runId, requestId, topicId, text, mode } = input as MethodParams["chat.append"];
  const now = new Date().toISOString();
  return {
    id: requestId,
    role: "user",
    conversationId: topicId,
    content: text,
    status: "done",
    runId,
    errorCode: null,
    createdAt: now,
    updatedAt: now,
    usage: { chatAddition: { requestId, mode, state: "queued" } },
  };
};
const newTurn = (topicId: string) => ({
  conversationId: topicId,
  userMessageId: randomUUID(),
  assistantMessageId: randomUUID(),
  runId: randomUUID(),
});

function open(path: string, deviceId: string, dispatch: RemoteKernelPort["dispatch"]) {
  const db = new DatabaseSync(path);
  db.exec(
    readFileSync(
      new URL("../../storage/migrations/0070_remote_devices.sql", import.meta.url),
      "utf8",
    ),
  );
  const { a, b } = memoryPorts();
  const buffer = new PhoneEventBuffer();
  const gateway = phoneGateway({
    deviceId,
    port: a,
    kernel: { dispatch, subscribe: () => () => {} },
    buffer,
    receipts: new RemoteReceiptsRepo(db),
    signal: new AbortController().signal,
    active: () => {},
    audit: () => {},
    update: async () => ({ ok: true }),
    self: () => ({ desktopId: deviceId, desktopName: "Host", deviceId, deviceName: "Phone" }),
    browser: new PhoneBrowser({
      deviceId,
      ports: { get: () => undefined },
      audit: () => {},
      warn: () => {},
    }),
  });
  const client = createPeer(b, {
    methods: {
      "devices.self": Methods["devices.self"],
      "chat.append": Methods["chat.append"],
      "chat.send": { ...Methods["chat.send"], params: PhoneSendParamsSchema },
    },
    events: Events,
    timeoutMs: 1500,
  });
  return {
    client,
    buffer,
    async close() {
      client.dispose();
      await gateway.close();
      db.close();
    },
  };
}

it("reopens the ledger after losing an append result and verifies the original without a second write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pibot-replay-"));
  const path = join(dir, "host.sqlite");
  const device = randomUUID(),
    request = makeRequest();
  let evidence: ReturnType<typeof appendResult> | undefined;
  const calls: string[] = [];
  const dispatch: RemoteKernelPort["dispatch"] = async (method, params) => {
    calls.push(method);
    if (method === "chat.append") {
      evidence = appendResult(params);
      throw new RpcError(RpcErrorCodes.timeout, "lost_after_commit");
    }
    if (method === "chat.appendStatus") return { state: "accepted", message: evidence };
    throw new Error("unexpected turn");
  };
  let host = open(path, device, dispatch);
  try {
    expect(await host.client.call("devices.self", undefined)).toMatchObject({
      durableAdditions: 1,
    });
    await expect(host.client.call("chat.send", request)).rejects.toThrow(
      "remote_message_uncertain",
    );
    await host.close();
    host = open(path, device, dispatch);
    const receipt = await host.client.call("chat.send", request);
    expect(receipt).toMatchObject({
      userMessageId: request.clientMessageId,
      runId: request.addition.runId,
    });
    await host.close();
    host = open(path, device, dispatch);
    expect(await host.client.call("chat.send", request)).toEqual(receipt);
    expect(calls).toEqual(["chat.append", "chat.appendStatus"]);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps equal submissions distinct and rejects ID reuse across text, target, mode and send paths", async () => {
  const request = makeRequest();
  const calls: string[] = [];
  const host = open(":memory:", randomUUID(), async (method, params) => {
    calls.push(method);
    return method === "chat.append" ? appendResult(params) : newTurn(request.topicId);
  });
  try {
    const send = host.client;
    const first = await send.call("chat.send", request);
    const next = await send.call("chat.send", { ...request, clientMessageId: randomUUID() });
    expect(first.userMessageId).not.toEqual(next.userMessageId);
    expect(await send.call("chat.send", request)).toEqual(first);
    for (const change of [
      { text: "other" },
      { botId: randomUUID() },
      { topicId: randomUUID() },
      { addition: { ...request.addition, mode: "followUp" as const } },
      { addition: { ...request.addition, runId: randomUUID() } },
      { addition: null },
    ])
      await expect(send.call("chat.send", { ...request, ...change })).rejects.toThrow(
        "remote_message_id_conflict",
      );
    host.buffer.additions.push({
      link: {},
      call: "legacy",
      ...request,
      requestId: randomUUID(),
      runId: request.addition.runId,
      lost: true,
      accepted: Promise.resolve(true),
    });
    await send.call("chat.send", { ...request, addition: null, clientMessageId: randomUUID() });
    expect(calls).toEqual(["chat.append", "chat.append", "chat.send"]);
  } finally {
    await host.close();
  }
});

it("never turns an absent or preparing result into a retry while the first call owns admission", async () => {
  const request = makeRequest();
  const entered = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  const calls: string[] = [];
  const host = open(":memory:", randomUUID(), async (method, params) => {
    calls.push(method);
    if (method === "chat.appendStatus")
      return { state: calls.length === 2 ? "preparing" : "absent", message: null };
    entered.resolve();
    await finish.promise;
    return appendResult(params);
  });
  try {
    const first = host.client.call("chat.send", request);
    await entered.promise;
    for (let i = 0; i < 2; i++)
      await expect(host.client.call("chat.send", request)).rejects.toThrow(
        "remote_message_uncertain",
      );
    finish.resolve();
    expect(await first).toEqual(await host.client.call("chat.send", request));
    expect(calls).toEqual(["chat.append", "chat.appendStatus", "chat.appendStatus"]);
  } finally {
    finish.resolve();
    await host.close();
  }
});

it("falls back exactly once for a live connection turn and rejects non-DM or file additions", async () => {
  const request = makeRequest(),
    calls: string[] = [];
  const host = open(":memory:", randomUUID(), async (method, input) => {
    calls.push(method);
    if (method === "chat.append") throw new RpcError(RpcErrorCodes.busy, "append_connection_turn");
    expect(input).toEqual({
      botId: request.botId,
      topicId: request.topicId,
      text: request.text,
      phoneAdditionRunId: request.addition.runId,
    });
    return newTurn(request.topicId);
  });
  try {
    const receipt = await host.client.call("chat.send", request);
    expect(receipt.runId).not.toEqual(request.addition.runId);
    expect(await host.client.call("chat.send", request)).toEqual(receipt);
    expect(calls).toEqual(["chat.append", "chat.send"]);
    for (const change of [
      { attachmentIds: [randomUUID()] },
      { botId: undefined, groupId: randomUUID() },
      { spoken: "words" },
      { afterStop: randomUUID() },
      { phoneAdditionRunId: randomUUID() },
    ])
      expect(PhoneSendParamsSchema.safeParse({ ...request, ...change }).success).toBe(false);
  } finally {
    await host.close();
  }
});

it("keeps ambiguous busy failures claimed, including after a fallback may have started", async () => {
  const request = makeRequest(),
    calls: string[] = [];
  const host = open(":memory:", randomUUID(), async (method) => {
    calls.push(method);
    if (method === "chat.append") throw new RpcError(RpcErrorCodes.busy, "append_connection_turn");
    if (method === "chat.appendStatus") return { state: "absent", message: null };
    throw new RpcError(RpcErrorCodes.busy, "failed_after_admission");
  });
  try {
    for (let i = 0; i < 2; i++)
      await expect(host.client.call("chat.send", request)).rejects.toThrow(
        "remote_message_uncertain",
      );
    expect(calls).toEqual(["chat.append", "chat.send", "chat.appendStatus"]);
  } finally {
    await host.close();
  }
});

it("does not revive a stopped, replaced or approval-blocked run, even on legacy phones", async () => {
  const request = makeRequest();
  const calls: string[] = [];
  const host = open(":memory:", randomUUID(), async (method) => {
    calls.push(method);
    if (method === "chat.appendStatus") return { state: "absent", message: null };
    throw new RpcError(RpcErrorCodes.busy, "append_unavailable");
  });
  try {
    for (let i = 0; i < 2; i++)
      await expect(host.client.call("chat.send", request)).rejects.toThrow(
        "remote_message_uncertain",
      );
    await expect(
      host.client.call("chat.append", {
        ...request.addition,
        botId: request.botId,
        topicId: request.topicId,
        requestId: randomUUID(),
        text: request.text,
      }),
    ).rejects.toThrow("remote_addition_unavailable");
    expect(calls).toEqual(["chat.append", "chat.appendStatus", "chat.append"]);
  } finally {
    await host.close();
  }
});

it("keeps a separate submission retryable until the SDK takes the previous equal text", async () => {
  const request = makeRequest(),
    next = { ...request, clientMessageId: randomUUID() };
  const ids: string[] = [];
  const host = open(":memory:", randomUUID(), async (method, params) => {
    if (method !== "chat.append") throw new Error("unexpected new turn");
    const addition = Methods["chat.append"].params.parse(params);
    ids.push(addition.requestId);
    if (ids.length === 2) throw new RpcError(RpcErrorCodes.busy, "append_duplicate");
    return appendResult(params);
  });
  try {
    await host.client.call("chat.send", request);
    await expect(host.client.call("chat.send", next)).rejects.toThrow("append_duplicate");
    expect((await host.client.call("chat.send", next)).userMessageId).toBe(next.clientMessageId);
    expect(ids).toEqual([request.clientMessageId, next.clientMessageId, next.clientMessageId]);
  } finally {
    await host.close();
  }
});

it("does not leave an unsupported image steer permanently uncertain", async () => {
  const host = open(":memory:", randomUUID(), async (method) => {
    if (method !== "chat.append") throw new Error("unexpected new turn");
    throw new RpcError(RpcErrorCodes.invalidParams, "image_steer_unsupported");
  });
  const request = makeRequest();
  try {
    for (let i = 0; i < 2; i++)
      await expect(host.client.call("chat.send", request)).rejects.toThrow(
        "image_steer_unsupported",
      );
  } finally {
    await host.close();
  }
});
