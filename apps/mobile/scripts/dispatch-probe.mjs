// Exercise two independent assignments in a temporary brain with a local scripted model.
// The phone uses the existing chat.abort route, never desktop-only voice controls.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { startPhoneDataDesktop } from "../../../packages/remote/dev/phone-data-desktop.ts";
import {
  memoryShare,
  memoryStorage,
  sessionLink,
  waitFor,
} from "../src/dev/phone-data-scenario.ts";
import { MobileRuntime } from "../src/runtime/runtime.ts";

const work = [
  ["Reader", "Read feedback"],
  ["Writer", "Draft introduction"],
];
const host = await startPhoneDataDesktop(
  [
    {
      toolCalls: work.map(([bot, title]) => ({
        name: "send_to_bot",
        arguments: { bot, title, task: `${title}. Local example only. Do not publish.` },
      })),
    },
    ...Array.from({ length: 5 }, () => ({
      text: "Preparing the local example. ".repeat(16),
      delayMs: 150,
    })),
  ],
  { renderer: true },
);
const { desktop, botId } = host;
const phone = new MobileRuntime(
  memoryStorage(memoryShare()),
  sessionLink(host, {
    id: host.desktopId,
    name: "Test",
    relay: "wss://development.invalid",
    publicKey: "development-public-key",
    safetyCode: "123456",
  }),
  0,
  { platform: "android" },
);
const active = new Set();
const off = desktop.on("chat.delta", ({ runId }) => active.add(runId));
try {
  await phone.initialize();
  await phone.preparePair("development-qr", "Test phone");
  await phone.savePair();
  await waitFor(() => phone.getSnapshot().status === "online", "online");
  const pi = (await desktop.call("bots.list", {})).find((b) => b.id === botId);
  for (const [name] of work) {
    const bot = await desktop.call("bots.create", {
      name,
      description: "Local fixture",
      systemPrompt: "Local example only",
    });
    await desktop.call("bots.update", {
      botId: bot.id,
      modelProvider: pi.modelProvider,
      modelId: pi.modelId,
      thinkingLevel: "off",
    });
  }
  const topic = { botId, conversationId: (await desktop.call("topics.create", { botId })).id };
  const source = await desktop.call("chat.send", {
    botId,
    topicId: topic.conversationId,
    text: "Have Reader read feedback and Writer draft an introduction. Do not publish.",
  });
  const read = () => desktop.call("teams.dispatchBatch", topic);
  const deadline = Date.now() + 20_000;
  let batch = [];
  let approved = 0;
  while (Date.now() < deadline) {
    for (const card of await desktop.call("approvals.pending", { botId })) {
      assert.equal(card.runId, source.runId);
      assert.equal(card.category, "work_dispatch");
      assert.ok(++approved <= 2);
      await desktop.call("approvals.resolve", { id: card.id, decision: "allow", remember: false });
    }
    batch = await read();
    if (batch.length === 2 && batch.every((item) => active.has(item.runId))) break;
    await sleep(50);
  }
  assert.equal(approved, 2);
  assert.deepEqual(
    batch.map((item) => item.targetName),
    work.map(([name]) => name),
  );
  assert.ok(batch.every((item) => active.has(item.runId)));
  const [first, second] = batch;
  const act = (action, revision) =>
    desktop.call("teams.controlDispatch", {
      ...topic,
      dispatchId: second.id,
      runId: second.runId,
      action,
      revision,
    });
  assert.equal((await act("pause")).state, "paused");
  assert.deepEqual(
    (await read()).map((t) => t.paused),
    [false, true],
  );
  assert.equal((await act("resume", "Only three sentences.")).state, "resumed");
  assert.deepEqual(
    (await read()).map((t) => t.paused),
    [false, false],
  );
  if (process.argv.includes("--desktop-stop")) {
    assert.ok(["stopping", "stopped"].includes((await act("stop")).state));
  } else {
    await phone.call("chat.abort", { runId: second.runId });
  }
  const end = Date.now() + 5000;
  while (Date.now() < end && (await read())[1]?.status !== "stopped") await sleep(50);
  const after = await read();
  assert.equal(after[0].runId, first.runId);
  assert.deepEqual(
    after.map((t) => t.status),
    ["working", "stopped"],
  );
  assert.equal((await act("resume")).state, "stale");
  console.log(
    JSON.stringify({
      approved,
      pausedItem: 2,
      revisedItem: 2,
      states: after.map((t) => t.status),
      revival: false,
    }),
  );
} finally {
  off();
  await phone.dispose();
  await host.stop();
}
