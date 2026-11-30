import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { BotsRepo, ConversationsRepo, MessagesRepo, RunsRepo, runMigrations } from "@pibot/storage";
import { expect, it } from "vitest";
import type { LocalService } from "../local-service.ts";
import type { ToolRunContext } from "./local-types.ts";
import { mainAcpCreationRun } from "./main-direct.ts";

it("authorizes only create on the main Bot's own ACP turn", () => {
  using db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  runMigrations(db);
  const bots = new BotsRepo(db);
  const main = bots.ensureMainBot();
  const member = bots.create({
    name: "Member",
    isMain: false,
    avatarShape: "blob",
    avatarColor: "orange",
    avatarEyes: "marks",
    modelProvider: null,
    modelId: null,
    thinkingLevel: "off",
    systemPrompt: "",
  });
  const local = { deps: { db }, reviews: { profile: () => undefined } } as unknown as LocalService;
  const turn = (botId: string, usage: Record<string, string>) => {
    const { id: conversationId } = new ConversationsRepo(db).ensureDm(botId);
    const messages = new MessagesRepo(db);
    const user = messages.create({
      conversationId,
      role: "user",
      content: "Create a Bot",
      status: "done",
      usage,
    });
    const runId = randomUUID();
    const assistant = messages.create({
      botId,
      conversationId,
      role: "assistant",
      content: "",
      status: "streaming",
      runId,
    });
    new RunsRepo(db).create({
      id: runId,
      botId,
      conversationId,
      groupId: null,
      kind: "chat",
      messageId: assistant.id,
      userMessageId: user.id,
      taskId: null,
      cycleId: null,
      automatic: false,
      parentRunId: null,
      afterRunId: null,
      ancestry: [],
      triggerKey: null,
    });
    return { runId, botId, conversationId } as ToolRunContext;
  };
  const allowed = turn(main.id, { inputOrigin: "acp" });
  for (const tool of ["bot_manage", "group_manage"])
    expect(mainAcpCreationRun(local, allowed, tool, { action: "create" })).toBe(true);
  expect(mainAcpCreationRun(local, allowed, "bot_manage", { action: "archive" })).toBe(false);
  for (const context of [
    turn(member.id, { inputOrigin: "acp" }),
    turn(main.id, { inputOrigin: "user" }),
    turn(main.id, { inputOrigin: "acp", forward: "forwarded" }),
  ])
    expect(mainAcpCreationRun(local, context, "bot_manage", { action: "create" })).toBe(false);
}, 30_000);
