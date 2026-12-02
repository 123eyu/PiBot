import type { DatabaseSync } from "node:sqlite";
import type { Message } from "@pibot/protocol-base";
import {
  historyAfter,
  historyAt,
  historyBeforePredicate,
  historyOrderDesc,
} from "../conversations/message-order.ts";
import { MessagesRepo } from "../workspace/repositories.ts";

/** Query image candidates directly: many intervening text messages must not hide the last picture. */
export class ImageContextRepo {
  constructor(private readonly db: DatabaseSync) {}
  before(conversationId: string, messageId: string): Message[] {
    const cursor = this.db
      .prepare(
        `SELECT ${historyAt()} AS at, ${historyAfter()} AS after, rowid FROM messages WHERE id=? AND conversation_id=?`,
      )
      .get(messageId, conversationId);
    if (!cursor) return [];
    const cursorAt = String(cursor.at);
    const cursorAfter = Number(cursor.after);
    const cursorRow = Number(cursor.rowid);
    const rows = this.db
      .prepare(`SELECT m.id FROM messages m WHERE m.conversation_id=?
      AND ${historyBeforePredicate("m")}
      AND (EXISTS(SELECT 1 FROM attachments a WHERE a.message_id=m.id AND a.kind='image')
        OR EXISTS(SELECT 1 FROM message_attachment_links l JOIN attachments a ON a.id=l.attachment_id WHERE l.message_id=m.id AND a.kind='image'))
      ORDER BY ${historyOrderDesc("m")} LIMIT 30`)
      .all(conversationId, cursorAt, cursorAt, cursorAfter, cursorRow);
    const messages = new MessagesRepo(this.db);
    return rows.flatMap((row) => {
      const message = messages.get(String(row.id));
      return message ? [message] : [];
    });
  }
}
