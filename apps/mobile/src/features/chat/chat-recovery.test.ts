import type { Message, MethodResults } from "@pibot/protocol";
import { expect, it, onTestFinished, vi } from "vitest";
import { createDevLink } from "../../dev/fixture-link.ts";
import { memoryShare, memoryStorage } from "../../dev/phone-data-scenario.ts";
import type { LinkConnection, MobileLink } from "../../transport/link-port.ts";
import { MobileSession } from "../../transport/session.ts";
import { finishedReplyRuns, readHistoryDelta } from "./history-sync.ts";

async function connected() {
  const fixture = createDevLink();
  let pathState: Parameters<NonNullable<LinkConnection["onPathState"]>>[0] | undefined;
  const link: MobileLink = {
    ...fixture.link,
    async connect(...args) {
      const connection = await fixture.link.connect(...args);
      return {
        ...connection,
        onPathState(listener) {
          pathState = listener;
          return () => {
            pathState = undefined;
          };
        },
      };
    },
  };
  const signal = new AbortController().signal;
  const storage = memoryStorage(memoryShare());
  await storage.savePair(await link.pair("", "Phone", signal));
  const session = new MobileSession(link, storage, () => {});
  onTestFinished(() => session.stop());
  await session.start(fixture.computer);
  await vi.waitFor(() => expect(session.state.status).toBe("online"));
  return {
    fixture,
    session,
    signal,
    path: (suspended: boolean) => pathState?.({ path: "relay", suspended }),
  };
}

it("announces a short same-peer outage once, even when the UI never left online", async () => {
  const { session, path } = await connected();
  const before = session.state;
  path(false);
  path(true);
  path(true);
  expect(session.state.status).toBe("online");
  expect(session.state.chatRecovery).toBe(before.chatRecovery);
  path(false);
  path(false);
  expect(session.state.peer).toBe(before.peer);
  expect(session.state.chatRecovery).toBe(1);
  expect(session.state.resync).toBe(0);
});

it("recovers a final reply with no terminal event after a processed addition, without sending", async () => {
  const { fixture, session, signal } = await connected();
  const peer = session.current().peer;
  const target = { botId: fixture.botId, topicId: fixture.topicId };
  const runId = crypto.randomUUID();
  const now = new Date().toISOString();
  const addition: Message = {
    id: crypto.randomUUID(),
    conversationId: fixture.topicId,
    role: "user",
    runId,
    status: "done",
    content: "Also include this",
    usage: null,
    errorCode: null,
    createdAt: now,
    updatedAt: now,
  };
  const reply: Message = {
    ...addition,
    id: crypto.randomUUID(),
    role: "assistant",
    botId: fixture.botId,
    content: "Final answer",
  };
  expect(finishedReplyRuns([addition]).has(runId)).toBe(false);
  expect(finishedReplyRuns([addition, { ...reply, status: "streaming" }]).has(runId)).toBe(false);
  const segment = { ...reply, id: crypto.randomUUID(), usage: { stopReason: "continued" } };
  expect(finishedReplyRuns([segment, addition]).has(runId)).toBe(false);
  // A timed-out stop must stay uncertain until the original run settles.
  const sibling = { ...reply, runId: crypto.randomUUID() };
  expect(finishedReplyRuns([segment, addition, sibling]).has(runId)).toBe(false);
  expect(finishedReplyRuns([segment, addition, { ...reply, status: "aborted" }]).has(runId)).toBe(
    true,
  );
  expect(finishedReplyRuns([segment, addition, reply]).has(runId)).toBe(true);
  fixture.history.push(addition, reply);
  fixture.disconnect();
  await vi.waitFor(() => expect(session.state.chatRecovery).toBe(1));
  expect(session.state.peer).toBe(peer);
  expect(session.state.resync).toBe(0);
  const delta = await readHistoryDelta(
    {
      call: (method, params, signal) =>
        peer.call(method, params, { signal }) as Promise<MethodResults[typeof method]>,
    },
    target,
    [addition],
    signal,
  );
  expect(delta.messages).toEqual([addition, reply]);
  expect(finishedReplyRuns(delta.messages).has(runId)).toBe(true);
  expect(finishedReplyRuns(delta.messages).has(crypto.randomUUID())).toBe(false);
  expect(fixture.counters.sendCount).toBe(0);
  expect(fixture.calls.filter((method) => method === "chat.history")).toHaveLength(1);
});

it("notifies chats after an empty foreground catch-up without forcing a full refresh", async () => {
  const { session } = await connected();
  const peer = session.state.peer;
  await session.catchUp();
  expect(session.state.peer).toBe(peer);
  expect(session.state.chatRecovery).toBe(1);
  expect(session.state.resync).toBe(0);
});
