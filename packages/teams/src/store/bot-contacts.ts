import type { DatabaseSync } from "node:sqlite";
import {
  type BotChatRead,
  BotChatReadSchema,
  type BotMessageRecord,
  BotMessageRecordSchema,
  type BotMessageStatus,
} from "@pibot/teams-contract";

const columns = `id,tool_call_id AS toolCallId,from_message_id AS messageId,to_bot_id AS toBotId,
  to_name AS toName,to_conversation_id AS toConversationId,title,status,summary,cost_usd AS costUsd,
  unknown_cost_requests AS unknownCostRequests,created_at AS createdAt,finished_at AS finishedAt`;

function parse(row: Record<string, unknown>): BotMessageRecord {
  const { toConversationId, ...record } = row;
  return BotMessageRecordSchema.parse({
    ...record,
    costUsd: record.costUsd == null ? null : Number(record.costUsd),
    unknownCostRequests: Number(record.unknownCostRequests ?? 0),
    ...(toConversationId
      ? {
          open_topic: {
            kind: "bot",
            id: record.toBotId,
            name: record.toName,
            conversationId: toConversationId,
            title: record.title,
          },
        }
      : {}),
  });
}

/** Messages between Bots (one row per `message_bot` call) and reads of another Bot's chats. */
export class BotContactsRepo {
  constructor(private readonly db: DatabaseSync) {}

  create(input: {
    id: string;
    fromBotId: string;
    fromRunId: string;
    fromMessageId: string;
    fromConversationId: string;
    toolCallId: string;
    toBotId: string;
    toName: string;
    chain: string[];
    title: string;
  }) {
    this.db
      .prepare(`INSERT INTO bot_messages(id,from_bot_id,from_run_id,from_message_id,from_conversation_id,
        tool_call_id,to_bot_id,to_name,chain_json,title,status,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,'working',?)`)
      .run(
        input.id,
        input.fromBotId,
        input.fromRunId,
        input.fromMessageId,
        input.fromConversationId,
        input.toolCallId,
        input.toBotId,
        input.toName,
        JSON.stringify(input.chain),
        input.title,
        new Date().toISOString(),
      );
  }

  started(id: string, conversationId: string, runId: string) {
    this.db
      .prepare("UPDATE bot_messages SET to_conversation_id=?,to_run_id=? WHERE id=?")
      .run(conversationId, runId, id);
  }

  finish(
    id: string,
    status: Exclude<BotMessageStatus, "working">,
    summary: string,
    cost: { costUsd: number | null; unknownCostRequests: number },
  ) {
    this.db
      .prepare(`UPDATE bot_messages SET status=?,summary=?,cost_usd=?,unknown_cost_requests=?,finished_at=?
        WHERE id=? AND status='working'`)
      .run(
        status,
        summary.slice(0, 600),
        cost.costUsd,
        cost.unknownCostRequests,
        new Date().toISOString(),
        id,
      );
  }

  /** Rows a restart left open: their waiting tool call is gone, so they ended with it. */
  closeInterrupted() {
    this.db
      .prepare("UPDATE bot_messages SET status='stopped',finished_at=? WHERE status='working'")
      .run(new Date().toISOString());
  }

  forMessage(messageId: string): BotMessageRecord[] {
    return this.db
      .prepare(
        `SELECT ${columns} FROM bot_messages WHERE from_message_id=? ORDER BY created_at,id LIMIT 20`,
      )
      .all(messageId)
      .map(parse);
  }

  countForRun(runId: string): number {
    return Number(
      this.db.prepare("SELECT COUNT(*) AS n FROM bot_messages WHERE from_run_id=?").get(runId)?.n ??
        0,
    );
  }

  /** Messages either way between two Bots since `since` (ISO), for the ping-pong cooldown. */
  pairCount(a: string, b: string, since: string): number {
    return Number(
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM bot_messages WHERE created_at>=? AND
          ((from_bot_id=? AND to_bot_id=?) OR (from_bot_id=? AND to_bot_id=?))`)
        .get(since, a, b, b, a)?.n ?? 0,
    );
  }

  /**
   * The chain that led to `botId` working in `conversationId`: the Bot ids from the one that
   * started the exchange to `botId`, when another Bot's message opened that topic.
   */
  chainInto(conversationId: string, botId: string): string[] | undefined {
    const row = this.db
      .prepare(
        "SELECT chain_json FROM bot_messages WHERE to_conversation_id=? AND to_bot_id=? ORDER BY created_at DESC LIMIT 1",
      )
      .get(conversationId, botId);
    if (!row) return undefined;
    const chain = JSON.parse(String(row.chain_json)) as unknown;
    return Array.isArray(chain) ? chain.map(String) : undefined;
  }

  /** Known cost of a finished run's own ledger (its topic is a root of its own). */
  runCost(runId: string): { costUsd: number | null; unknownCostRequests: number } {
    const row = this.db
      .prepare(`SELECT json_extract(snapshot_json,'$.knownCostUsd') AS cost,
        json_extract(snapshot_json,'$.unknownCostRequests') AS unknown,
        json_extract(snapshot_json,'$.requests') AS requests
        FROM execution_budgets WHERE root_run_id=?`)
      .get(runId);
    if (!row) return { costUsd: null, unknownCostRequests: 0 };
    const cost = Number(row.cost);
    const unknown = Number(row.unknown ?? 0);
    return {
      costUsd: Number.isFinite(cost) && Number(row.requests ?? 0) > unknown ? cost : null,
      unknownCostRequests: Number.isSafeInteger(unknown) && unknown > 0 ? unknown : 0,
    };
  }

  /** The recipient run's finished replies (text and display usage), oldest first. */
  replies(runId: string): { content: string; usage: unknown }[] {
    return this.db
      .prepare(`SELECT content,usage FROM messages WHERE run_id=? AND role='assistant' AND status='done'
        ORDER BY created_at,rowid LIMIT 20`)
      .all(runId)
      .map((row) => {
        let usage: unknown;
        try {
          usage = row.usage ? JSON.parse(String(row.usage)) : undefined;
        } catch {
          // A malformed usage record only loses the progress-notes boundary; the text stays.
          usage = undefined;
        }
        return { content: String(row.content ?? ""), usage };
      });
  }

  /** The recipient is itself waiting on a message to the caller (would deadlock both turns). */
  waitingOn(fromBotId: string, toBotId: string): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM bot_messages WHERE from_bot_id=? AND to_bot_id=? AND status='working' LIMIT 1",
      )
      .get(fromBotId, toBotId);
  }

  recordRead(input: {
    id: string;
    readerBotId: string;
    readerName: string;
    readerRunId: string;
    botId: string;
    conversationId: string;
    messageCount: number;
  }) {
    this.db
      .prepare(`INSERT INTO bot_chat_reads(id,reader_bot_id,reader_name,reader_run_id,bot_id,
        conversation_id,message_count,created_at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(
        input.id,
        input.readerBotId,
        input.readerName,
        input.readerRunId,
        input.botId,
        input.conversationId,
        input.messageCount,
        new Date().toISOString(),
      );
  }

  readsOf(conversationId: string): BotChatRead[] {
    return this.db
      .prepare(`SELECT reader_bot_id AS readerBotId,
        (SELECT r2.reader_name FROM bot_chat_reads r2 WHERE r2.conversation_id=r.conversation_id
          AND r2.reader_bot_id=r.reader_bot_id ORDER BY r2.created_at DESC LIMIT 1) AS reader,
        COUNT(*) AS reads,SUM(message_count) AS messageCount,MAX(created_at) AS lastAt
        FROM bot_chat_reads r WHERE conversation_id=? GROUP BY reader_bot_id
        ORDER BY lastAt DESC LIMIT 20`)
      .all(conversationId)
      .map((row) => BotChatReadSchema.parse({ ...row, messageCount: Number(row.messageCount) }));
  }
}
