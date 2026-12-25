import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { MessagesRepo } from "../workspace/repositories.ts";

const groupsSchema = z.array(z.string().min(1).max(100)).max(3);

/** Visibility hints belong to the owning reply, so deleting a conversation deletes its history. */
export class ConversationToolGroupsRepo {
  constructor(private readonly db: DatabaseSync) {}

  recent(botId: string, conversationId: string): string[] {
    const rows = this.db
      .prepare(`SELECT usage FROM messages WHERE bot_id=? AND conversation_id=?
        AND role='assistant' AND run_id IS NOT NULL ORDER BY rowid DESC LIMIT 32`)
      .all(botId, conversationId);
    const groups = new Set<string>();
    for (const row of rows) {
      const usage: unknown = row.usage ? JSON.parse(String(row.usage)) : null;
      const parsed = groupsSchema.safeParse(
        usage && typeof usage === "object" && !Array.isArray(usage)
          ? (usage as Record<string, unknown>).toolGroups
          : undefined,
      );
      if (!parsed.success) continue;
      for (const group of parsed.data) {
        groups.add(group);
        if (groups.size === 3) return [...groups];
      }
    }
    return [...groups];
  }

  remember(messageId: string, botId: string, conversationId: string, groups: readonly string[]) {
    const selected = groupsSchema.parse(groups);
    const messages = new MessagesRepo(this.db);
    const message = messages.get(messageId);
    if (
      !message?.runId ||
      message.role !== "assistant" ||
      message.botId !== botId ||
      message.conversationId !== conversationId
    )
      throw new Error("tool_groups_scope_changed");
    const usage = message.usage;
    messages.update(messageId, {
      usage: {
        ...(usage && typeof usage === "object" && !Array.isArray(usage) ? usage : {}),
        toolGroups: selected,
      },
    });
  }

  /**
   * Whether one of the Bot's last few replies, in any conversation and no older than `since`
   * (ISO time), loaded `group`. A hint for which tools a new conversation starts with, never a
   * permission: the run's own catalog still decides what can load.
   */
  usedRecently(botId: string, group: string, since: string, replies = 5): boolean {
    const rows = this.db
      .prepare(`SELECT usage FROM messages WHERE bot_id=? AND role='assistant'
        AND run_id IS NOT NULL AND created_at>=? ORDER BY created_at DESC LIMIT ?`)
      .all(botId, since, replies);
    return rows.some((row) => {
      const usage: unknown = row.usage ? JSON.parse(String(row.usage)) : null;
      const parsed = groupsSchema.safeParse(
        usage && typeof usage === "object" && !Array.isArray(usage)
          ? (usage as Record<string, unknown>).toolGroups
          : undefined,
      );
      return parsed.success && parsed.data.includes(group);
    });
  }
}
