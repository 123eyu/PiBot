import type { DatabaseSync } from "node:sqlite";
import type { InitialHistoryMessage } from "@pibot/agent";
import type { BrainRedactor } from "../../core/privacy.ts";

const MAX_TURNS = 10;

/**
 * The turns right before this message that ran as a fixed command, without the model ("open
 * Notes", "scroll down"), oldest first. The model has never seen them, so without this the next
 * "that one" has nothing to refer to. Stops at the last turn the model did answer; a local
 * answer (/help, a reply without a run) was not the model's, so it is passed over.
 */
export function instantTurns(
  db: DatabaseSync,
  conversationId: string,
  beforeMessageId: string,
  redactor: Pick<BrainRedactor, "redact">,
): InitialHistoryMessage[] {
  const rows = db
    .prepare(`SELECT a.content AS reply, a.created_at AS repliedAt, a.status AS status,
      json_extract(a.usage,'$.instant') AS instant, u.content AS request, u.created_at AS askedAt
      FROM messages a LEFT JOIN runs r ON r.id=a.run_id LEFT JOIN messages u ON u.id=r.user_message_id
      WHERE a.conversation_id=? AND a.role='assistant'
        AND a.run_id IS NOT NULL
        AND a.rowid<COALESCE((SELECT rowid FROM messages WHERE id=?),0)
      ORDER BY a.rowid DESC LIMIT ?`)
    .all(conversationId, beforeMessageId, MAX_TURNS);
  const turns: InitialHistoryMessage[][] = [];
  for (const row of rows) {
    if (row.instant !== 1 || row.status !== "done" || !row.request || !row.reply) break;
    const message = (role: "user" | "assistant", text: unknown, at: unknown) => ({
      role,
      text: redactor.redact(String(text)),
      createdAt: String(at),
      imported: false,
    });
    turns.push([
      message("user", row.request, row.askedAt),
      message("assistant", row.reply, row.repliedAt),
    ]);
  }
  return turns.reverse().flat();
}
