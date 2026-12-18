// Invoked via `node --import ./tools/dev/ts-hooks.mjs` to seed a temporary PIBOT_DATA_DIR
// before launching an isolated `test-env` instance. Never touches production user data.
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ProvidersRepo } from "../../../packages/models/src/store/index.ts";
import { PluginsRepo } from "../../../packages/plugins/src/store/index.ts";
import { RoutineRunsRepo, RoutinesRepo } from "../../../packages/routines/src/store/index.ts";
import {
  AuditRepo,
  BotsRepo,
  ConversationsRepo,
  GroupsRepo,
  MessagesRepo,
  openDatabase,
  RunsRepo,
  runMigrations,
  SettingsRepo,
  transaction,
} from "../../../packages/storage/src/index.ts";

const FAKE_PROVIDER_ID = "custom-replay-fake-llm";
const FAKE_MODEL_ID = "fake-model";
const BOT_RESEARCHER = "巡检研究员";
const BOT_WRITER = "巡检写手";
const GROUP_NAME = "巡检小组";
const ROUTINE_NAME = "巡检调度（不运行）";

function seedConnection(db, botId) {
  // Leave the installation disabled. Its saved inventory exercises the detail view without
  // contacting a server, starting a tool, granting access, or reading a real connection.
  const { connectors } = new PluginsRepo(
    db,
    new AuditRepo(db, { redact: (value) => value }),
  ).install({
    id: randomUUID(),
    digest: "0".repeat(64),
    sourceKind: "json",
    actorBotId: botId,
    manifest: {
      schemaVersion: 1,
      id: "replay.connection",
      version: "1",
      name: { zh: "回放测试连接", en: "Replay fixture connection" },
      description: { zh: "本地合成测试数据", en: "Synthetic test data" },
      servers: [
        { id: "fixture", transport: "http", url: "http://127.0.0.1:9/mcp", auth: { kind: "none" } },
      ],
    },
  });
  const connector = connectors[0];
  if (!connector) throw new Error("seed_fixture_connector_missing");
  db.prepare("UPDATE connectors SET catalog_version=1 WHERE id=?").run(connector.id);
  db.prepare(`INSERT INTO connector_tools
    (connector_id, catalog_version, tool_name, title, description, schema_json, enabled, read_only, suggested_read_only)
    VALUES (?,1,?,?,?,?,1,1,1)`).run(
    connector.id,
    "fixture_read",
    "Synthetic read-only tool",
    "Reads one synthetic record.",
    JSON.stringify({ type: "object" }),
  );
}

function localIsoDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function seedPendingQuestions(db, mainBot, memberBot) {
  const conversations = new ConversationsRepo(db);
  const messages = new MessagesRepo(db);
  const runs = new RunsRepo(db);
  const group = new GroupsRepo(db).create({
    name: "巡检待办小组",
    botIds: [mainBot.id, memberBot.id],
    coordinatorBotId: mainBot.id,
  });

  const addQuestion = (title, daysAgo, groupQuestion) => {
    const conversation = groupQuestion
      ? conversations.get(group.conversationId)
      : conversations.create({ botId: mainBot.id });
    if (!conversation) throw new Error("seed_question_conversation_missing");
    db.prepare("UPDATE conversations SET title=? WHERE id=?").run(title, conversation.id);
    const pause = {
      reason: "needs_user",
      summary: "合成等待确认的问题",
      question: {
        prompt: `请选择 ${title} 的输出格式`,
        options: [
          { id: "md", label: "Markdown", description: "纯文本" },
          { id: "docx", label: "Word", description: "文档" },
        ],
        recommendedId: "md",
      },
    };
    const message = messages.create({
      conversationId: conversation.id,
      botId: mainBot.id,
      role: "assistant",
      status: "done",
      content: "",
      usage: { executionPause: pause },
    });
    const run = runs.create({
      id: randomUUID(),
      botId: mainBot.id,
      conversationId: conversation.id,
      groupId: groupQuestion ? group.id : null,
      kind: "chat",
      messageId: message.id,
      userMessageId: null,
      taskId: null,
      cycleId: null,
      automatic: false,
      parentRunId: null,
      afterRunId: null,
      ancestry: [],
      triggerKey: null,
    });
    messages.update(message.id, { runId: run.id });
    runs.start(run.id);
    runs.finish(run.id, "done", "stop");
    db.prepare("UPDATE messages SET created_at=? WHERE id=?").run(
      new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
      message.id,
    );
  };

  addQuestion("待确认历史问题", 4, false);
  addQuestion("待确认最新问题", 0, false);
  addQuestion("待确认群问题", 1, true);
}

async function main() {
  const { values } = parseArgs({
    strict: true,
    allowPositionals: false,
    options: {
      "data-dir": { type: "string" },
      fixture: { type: "string", default: "seed-default" },
      "fake-llm-url": { type: "string" },
    },
  });
  if (!values["data-dir"]) throw new Error("seed-worker requires --data-dir");
  if (values.fixture === "none") return;

  await mkdir(values["data-dir"], { recursive: true, mode: 0o700 });
  const db = openDatabase(join(values["data-dir"], "pibot.db"));
  try {
    runMigrations(db);
    transaction(db, () => {
      const hasFakeLlm = Boolean(values["fake-llm-url"]);
      if (hasFakeLlm) {
        const baseUrl = `${values["fake-llm-url"].replace(/\/+$/, "")}/v1`;
        new ProvidersRepo(db).upsert({
          id: FAKE_PROVIDER_ID,
          kind: "custom",
          config: {
            name: "Replay Fake LLM",
            baseUrl,
            api: "openai-completions",
            models: [{ id: FAKE_MODEL_ID, contextWindow: 65536, maxTokens: 4096 }],
          },
        });
      }

      new SettingsRepo(db).set({
        onboardingCompleted: true,
        language: "zh",
        theme: "light",
        openAtLogin: false,
        browserExtensionPreference: "bot",
        memoryExtractionDailyCostUsd: 0,
        memoryExtractionDailyTokens: 0,
        ...(hasFakeLlm
          ? {
              defaultModel: { provider: FAKE_PROVIDER_ID, id: FAKE_MODEL_ID, thinkingLevel: "off" },
            }
          : {}),
      });

      const bots = new BotsRepo(db);
      const main = bots.ensureMainBot();
      if (hasFakeLlm) {
        bots.update(main.id, {
          modelProvider: FAKE_PROVIDER_ID,
          modelId: FAKE_MODEL_ID,
          thinkingLevel: "off",
          memoryExtraction: false,
        });
      }
      const member = bots.create({
        ...main,
        name: BOT_RESEARCHER,
        isMain: false,
        memoryExtraction: false,
        ...(hasFakeLlm
          ? { modelProvider: FAKE_PROVIDER_ID, modelId: FAKE_MODEL_ID, thinkingLevel: "off" }
          : {}),
      });
      bots.create({
        ...main,
        name: BOT_WRITER,
        isMain: false,
        memoryExtraction: false,
        ...(hasFakeLlm
          ? { modelProvider: FAKE_PROVIDER_ID, modelId: FAKE_MODEL_ID, thinkingLevel: "off" }
          : {}),
      });

      const conversations = new ConversationsRepo(db);
      const messages = new MessagesRepo(db);
      for (const bot of [main, member]) {
        const topic = conversations.create({ botId: bot.id });
        conversations.switchTopic(bot.id, topic.id);
        db.prepare("UPDATE conversations SET title=? WHERE id=?").run(
          "巡检历史话题标题至少八个字",
          topic.id,
        );
        messages.create({
          conversationId: topic.id,
          role: "user",
          content: "replay-synthetic 合成问题",
          status: "done",
        });
        messages.create({
          conversationId: topic.id,
          botId: bot.id,
          role: "assistant",
          content: "这是回放测试专用的合成回复。",
          status: "done",
        });
      }

      const groups = new GroupsRepo(db);
      const group = groups.create({
        name: GROUP_NAME,
        botIds: [main.id, member.id],
        coordinatorBotId: main.id,
      });
      db.prepare("UPDATE conversations SET title=? WHERE id=?").run(
        "巡检群话题标题至少八个字",
        group.conversationId,
      );
      messages.create({
        conversationId: group.conversationId,
        role: "user",
        content: "合成群消息",
        status: "done",
      });

      const routines = new RoutinesRepo(db);
      const routine = routines.create({
        botId: member.id,
        name: ROUTINE_NAME,
        instructions: "合成调度，不执行",
        workplace: { kind: "folder", folderId: "home" },
        enabled: false,
        triggers: [{ kind: "cron", expr: "0 12 * * *", timezone: "UTC" }],
      });

      // Seed one completed daily run with period_key matching local YYYY-MM-DD so routine-fixes
      // can verify RunHistory omits duplicate daily dates without running an extra model call.
      const now = new Date();
      const nowIso = now.toISOString();
      const runs = new RoutineRunsRepo(db);
      const seededRun = runs.enqueue({
        routineId: routine.id,
        botId: member.id,
        triggerId: routine.triggers[0]?.id ?? null,
        reason: "cron",
        scheduledFor: nowIso,
        dedupeKey: `replay-seed:${routine.id}:${localIsoDate(now)}`,
      });
      runs.setPeriod(seededRun.id, localIsoDate(now));
      db.prepare(
        "UPDATE routine_runs SET status='done', started_at=?, finished_at=?, queued_at=NULL, queue_expires_at=NULL, summary=? WHERE id=?",
      ).run(nowIso, nowIso, "合成历史运行已完成", seededRun.id);

      if (values.fixture === "seed-present") {
        const archivedBot = bots.create({ ...main, name: "巡检归档Bot", isMain: false });
        bots.archive(archivedBot.id);
        const archivedGroup = groups.create({
          name: "巡检归档群",
          botIds: [main.id, member.id],
          coordinatorBotId: main.id,
        });
        db.prepare("UPDATE groups SET archived_at=?, paused=1 WHERE id=?").run(
          nowIso,
          archivedGroup.id,
        );
      }
      if (values.fixture === "seed-questions") {
        seedPendingQuestions(db, main, member);
      }
      if (values.fixture === "seed-connections") {
        seedConnection(db, main.id);
      }
    });
  } finally {
    db.close();
  }
}

await main();
