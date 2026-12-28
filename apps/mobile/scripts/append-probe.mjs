// A real MobileRuntime, phone gateway, SQLite brain and SDK queue on a temporary profile.
// The model is scripted locally and the transport is in memory. No device or cloud account.
import assert from "node:assert/strict";
import { startPhoneDataDesktop } from "../../../packages/remote/dev/phone-data-desktop.ts";
import {
  memoryShare,
  memoryStorage,
  sessionLink,
  waitFor,
} from "../src/dev/phone-data-scenario.ts";
import { MobileRuntime } from "../src/runtime/runtime.ts";

const host = await startPhoneDataDesktop([
  { text: "Reading the local example and waiting for the next instruction.", delayMs: 90 },
  { text: "Noted." },
  { text: "A new task should not have started." },
]);
const computer = {
  id: host.desktopId,
  name: "Test",
  relay: "wss://development.invalid",
  publicKey: "development-public-key",
  safetyCode: "123456",
};
const storage = memoryStorage(memoryShare());
const startPhone = () =>
  new MobileRuntime(storage, sessionLink(host, computer), 0, { platform: "android" });
let phone = startPhone();
const streaming = new Set();
const off = host.desktop.on("chat.delta", ({ runId }) => streaming.add(runId));
try {
  await phone.initialize();
  await phone.preparePair("development-qr", "Test phone");
  await phone.savePair();
  await waitFor(() => phone.getSnapshot().status === "online", "online");
  assert(phone.supportsDurableAdditions());
  const botId = host.botId;
  const topicId = (await phone.call("topics.create", { botId })).id;
  const topic = { botId, topicId };
  const { runId } = await host.desktop.call("chat.send", {
    ...topic,
    text: "Check this local example.",
  });
  await waitFor(() => streaming.has(runId), "first_delta");
  const id = crypto.randomUUID();
  const text = "Keep it to three sentences.";
  const append = (body, clientId) =>
    phone.send(topic, body, undefined, undefined, clientId, { runId, mode: "steer" });
  for (let attempt = 0; attempt < 2; attempt++) {
    await append(text, id);
    await waitFor(
      () => phone.getSnapshot().pending === 0 || !!phone.getSnapshot().failed,
      "delivery",
    );
    assert.equal(phone.getSnapshot().failed, undefined, phone.getSnapshot().failedReason);
  }
  await host.settled();
  const history = () => host.desktop.call("chat.history", { ...topic, limit: 20 });
  const messages = await history();
  const sent = messages.filter((m) => m.content === text);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, id);
  assert.equal(sent[0].runId, runId);
  assert.equal(sent[0].usage?.chatAddition?.state, "processed");
  assert.equal(host.turns.filter((turn) => turn.body.includes(text)).length, 1);

  // Restore the unacknowledged outbox entry and restart both ends. The gateway must
  // reconcile against the kernel's existing message, even though that run has now ended.
  off();
  await phone.dispose();
  await host.restartAfterLostReceipt(id);
  await storage.enqueue({
    clientId: id,
    computerId: computer.id,
    target: topic,
    text,
    addition: { runId, mode: "steer" },
    createdAt: new Date().toISOString(),
  });
  phone = startPhone();
  await phone.initialize();
  await waitFor(() => phone.getSnapshot().status === "online", "reconnected", 30_000);
  await waitFor(
    () => phone.getSnapshot().pending === 0 || !!phone.getSnapshot().failed,
    "recovered",
    30_000,
  );
  assert.equal(phone.getSnapshot().failed, undefined, phone.getSnapshot().failedReason);
  assert.equal((await storage.outbox(computer.id)).length, 0);
  assert.equal((await history()).filter((m) => m.content === text).length, 1);
  assert.equal(host.turns.filter((turn) => turn.body.includes(text)).length, 1);
  const receipt = host.db
    .prepare("SELECT result FROM remote_send_receipts WHERE device_id=? AND client_id=?")
    .get(host.deviceId, id);
  assert.equal(JSON.parse(receipt.result).runId, runId);

  // A delayed correction to a finished task must never start a fresh conversation turn.
  const late = crypto.randomUUID();
  await append("Too late for this run.", late);
  await waitFor(() => phone.getSnapshot().failed === late, "stale_addition", 30_000);
  assert.equal((await storage.outbox(computer.id))[0]?.clientId, late);
  assert.equal((await history()).length, messages.length);
  console.log(
    JSON.stringify({ submissions: 3, recoveredAfterRestart: true, processed: 1, staleHeld: true }),
  );
} finally {
  off();
  await phone.dispose();
  await host.stop();
}
