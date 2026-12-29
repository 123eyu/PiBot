import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { BotsRepo, ConversationsRepo, MessagesRepo, RunsRepo, runMigrations } from "@pibot/storage";
import { expect, it, vi } from "vitest";
import type { ComputerContext } from "../../context.ts";
import { ComputerRuns } from "./computer-runs.ts";

it("binds a pause to the exact original task and rotates its identity on another pause", async () => {
  using db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  runMigrations(db);
  const { id: botId } = new BotsRepo(db).ensureMainBot();
  const runs = new RunsRepo(db);
  function start(parentRunId: string | null = null) {
    const conversationId = new ConversationsRepo(db).create({ botId }).id;
    const runId = randomUUID();
    const messageId = new MessagesRepo(db).create({
      conversationId,
      botId,
      role: "assistant",
      status: "streaming",
      content: "",
      runId,
    }).id;
    runs.create({
      id: runId,
      botId,
      conversationId,
      messageId,
      userMessageId: null,
      groupId: null,
      kind: "chat",
      taskId: null,
      cycleId: null,
      automatic: !!parentRunId,
      parentRunId,
      afterRunId: null,
      ancestry: [],
      triggerKey: null,
    });
    runs.start(runId);
    return runId;
  }
  const first = start();
  const second = start();
  const child = start(first);
  const local = {
    deps: { db, host: {}, peer: { emit: vi.fn() }, logger: { warn: vi.fn() } },
    shutdown: new AbortController(),
  } as unknown as ComputerContext;
  const gate = new ComputerRuns(local, async () => {});
  expect(gate.taskHold(botId, child, "pause")).toBeUndefined();
  expect(gate.taskHold(randomUUID(), first, "pause")).toBeUndefined();
  expect(gate.taskHold(botId, first)).toBeNull();
  const hold = gate.taskHold(botId, first, "pause");
  expect(typeof hold).toBe("symbol");
  expect(gate.dispatchHolds()).toMatchObject([{ botId, runId: first, state: "paused" }]);
  expect(gate.taskHold(botId, first)).toBe(hold);
  expect(gate.waitsForWords({ botId, runId: child })).toBe(true);
  expect(gate.waitsForWords({ botId, runId: second })).toBe(false);
  const stop = new AbortController();
  expect(gate.waitForDispatch(second, stop.signal)).toBeUndefined();
  const interrupted = gate.waitForDispatch(first, stop.signal);
  stop.abort();
  await expect(interrupted).rejects.toThrow();
  let advanced = false;
  const waiting = gate.waitForDispatch(first, new AbortController().signal)?.then(() => {
    advanced = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(advanced).toBe(false);
  expect(gate.taskHold(botId, first, "pause")).not.toBe(hold);
  expect(gate.taskHold(botId, child, "resume")).toBeUndefined();
  expect(gate.waitsForWords({ botId, runId: first })).toBe(true);
  expect(gate.taskHold(botId, first, "resume")).toBeNull();
  expect(gate.waitsForWords({ botId, runId: child })).toBe(false);
  await waiting;
  expect(advanced).toBe(true);
  expect(gate.waitForDispatch(first, new AbortController().signal)).toBeUndefined();
  runs.finish(first, "aborted", "user_stopped");
  expect(gate.taskHold(botId, first, "resume")).toBeUndefined();
  gate.guard.dispose();
});

it("cancels pending voice holds before the storage connection closes", async () => {
  vi.useFakeTimers();
  try {
    const db = new DatabaseSync(":memory:");
    runMigrations(db);
    const { id: botId } = new BotsRepo(db).ensureMainBot();
    const local = {
      deps: { db, host: {}, peer: { emit: vi.fn() }, logger: { warn: vi.fn() } },
      shutdown: new AbortController(),
    } as unknown as ComputerContext;
    const gate = new ComputerRuns(local, async () => {});
    gate.pause(botId, true, "voice", false, undefined, randomUUID());
    const resume = vi.spyOn(gate, "pause");
    gate.dispose();
    db.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resume).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
