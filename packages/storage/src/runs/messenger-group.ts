import type { DatabaseSync } from "node:sqlite";

/** A run whose answer other people in a messenger group will see. */
export interface MessengerGroup {
  /** The group's name in the messenger; empty when it is not known. */
  name: string;
  /** The topics this work runs in: what they hold came from that group. */
  conversationIds: string[];
}

interface Source {
  conversationId: string;
  userMessageId: string | null;
  automatic: number;
  parentRunId: string | null;
  resumedFrom: string | null;
  dispatchFrom: string | null;
  answerOf: string | null;
  taskMessage: string | null;
  askedBy: string | null;
  fromMessenger: number;
  delivery: string | null;
}

/**
 * Follows the committed links of a run back to the message that caused it, as the reply route of a
 * messenger does, and also through `message_bot`: the asking Bot's answer carries what comes back.
 */
export function messengerGroupOf(db: DatabaseSync, runId: string): MessengerGroup | undefined {
  const source = db.prepare(`SELECT r.conversation_id AS conversationId,
      r.user_message_id AS userMessageId, r.automatic, r.parent_run_id AS parentRunId,
      rr.resumed_from AS resumedFrom,
      (SELECT d.pi_run_id FROM pi_dispatches d WHERE d.target_run_id=r.id LIMIT 1) AS dispatchFrom,
      (SELECT q.run_id FROM messages q
        WHERE q.id=json_extract(m.usage,'$.questionMessageId')) AS answerOf,
      (SELECT o.source_message_id FROM group_task_origins o
        WHERE o.task_id=r.task_id AND o.cycle_id=r.cycle_id) AS taskMessage,
      (SELECT b.from_run_id FROM bot_messages b
        WHERE b.id=json_extract(m.usage,'$.botContact.contactId')) AS askedBy,
      COALESCE(json_extract(m.usage,'$.inputOrigin')='channel',0) AS fromMessenger,
      (SELECT o.im_delivery FROM routine_runs w JOIN routines o ON o.id=w.routine_id
        WHERE w.run_id=r.id) AS delivery
    FROM runs r LEFT JOIN messages m ON m.id=r.user_message_id
    LEFT JOIN run_recovery rr ON rr.run_id=r.id WHERE r.id=?`);
  const route = db.prepare(`SELECT c.kind, c.title FROM channel_reply_routes r
    JOIN channel_conversations c ON c.id=r.channel_conversation_id
    WHERE r.root_run_id=? OR r.user_message_id=? OR r.user_message_id=? LIMIT 1`);
  const seen = new Set<string>();
  const conversationIds = new Set<string>();
  const pending = [runId];
  while (pending.length && seen.size < 64) {
    const id = pending.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const run = source.get(id) as Source | undefined;
    if (!run) continue;
    conversationIds.add(run.conversationId);
    // What woke an automatic run decides, not the first message of its task: a newer message from
    // this computer may have taken the task over.
    const woken = run.automatic && run.parentRunId && !run.dispatchFrom && !run.resumedFrom;
    const found = woken ? undefined : route.get(id, run.userMessageId, run.taskMessage);
    if (found?.kind === "group")
      return { name: String(found.title ?? ""), conversationIds: [...conversationIds] };
    if (found) continue;
    // The route is written just after the run is queued. Until then nobody knows which chat it is.
    if (!woken && run.fromMessenger) return { name: "", conversationIds: [...conversationIds] };
    // A routine posts into a group: work it handed on ends up there too. The routine's own run is
    // the caller's business, which knows whether the person's own words started it.
    if (run.delivery && id !== runId) {
      const name = messengerGroupName(db, JSON.parse(run.delivery));
      if (name !== undefined) return { name, conversationIds: [...conversationIds] };
    }
    for (const next of [
      run.dispatchFrom,
      run.resumedFrom,
      run.answerOf,
      run.askedBy,
      run.parentRunId,
    ])
      if (next) pending.push(next);
  }
  return undefined;
}

/** The name of a messenger group a routine posts into; undefined for the owner's private chat. */
export function messengerGroupName(
  db: DatabaseSync,
  chat: { accountId: string; chatId: string } | null | undefined,
): string | undefined {
  if (!chat) return undefined;
  const row = db
    .prepare(
      "SELECT kind, title FROM channel_conversations WHERE account_id=? AND platform_chat_id=?",
    )
    .get(chat.accountId, chat.chatId);
  return row?.kind === "group" ? String(row.title ?? "") : undefined;
}

/** Whether this routine run only makes up for one step that was skipped, as the person asked. */
export function isStepRerun(db: DatabaseSync, routineRunId: string | undefined): boolean {
  return (
    routineRunId !== undefined &&
    !!db
      .prepare("SELECT 1 FROM routine_runs WHERE id=? AND rerun_step_id IS NOT NULL")
      .get(routineRunId)
  );
}

/** The stored attachment files of these topics, newest first. */
export function conversationAttachmentPaths(db: DatabaseSync, conversationIds: string[]): string[] {
  if (!conversationIds.length) return [];
  const slots = conversationIds.map(() => "?").join(",");
  return db
    .prepare(`SELECT a.path, a.text_path AS textPath FROM attachments a
      WHERE a.id IN (
        SELECT x.id FROM attachments x JOIN messages m ON m.id=x.message_id
          WHERE m.conversation_id IN (${slots})
        UNION SELECT l.attachment_id FROM message_attachment_links l JOIN messages m
          ON m.id=l.message_id WHERE m.conversation_id IN (${slots}))
      ORDER BY a.created_at DESC LIMIT 300`)
    .all(...conversationIds, ...conversationIds)
    .flatMap((row) => [row.path, row.textPath])
    .filter((path): path is string => typeof path === "string" && path !== "");
}
