import type { DatabaseSync } from "node:sqlite";
import { CHAT_SEARCH_TARGET } from "@pibot/protocol-base";

/**
 * Text from outside may be in this topic. Either somebody other than the person and the topic's own
 * Bot wrote here (a messenger, a guest, another Bot, an outside event, an import), or the Bot used a
 * tool here that can bring such text in, and may have repeated it. What cannot be told counts too: a
 * run without an origin or without its events, work that came from another topic, a reply whose run
 * was cleaned up, and an external agent, whose own tools are not recorded.
 */
const HOLDS_OUTSIDE_TEXT = `(c.kind<>'dm' OR c.import_id IS NOT NULL OR c.import_source IS NOT NULL
  OR NOT EXISTS(SELECT 1 FROM bots b WHERE b.id=c.bot_id AND b.kind IS NOT 'agent')
  OR EXISTS(SELECT 1 FROM channel_guest_topics g WHERE g.pibot_conversation_id=c.id)
  OR EXISTS(SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND (
    m.import_id IS NOT NULL
    OR (m.role='assistant' AND m.run_id IS NULL)
    OR json_extract(m.usage,'$.inputOrigin')='channel'
    OR json_extract(m.usage,'$.channel') IS NOT NULL
    OR json_extract(m.usage,'$.botContact') IS NOT NULL
    OR json_extract(m.routine_trigger,'$.webhook') IS NOT NULL
    OR json_extract(m.routine_trigger,'$.connection') IS NOT NULL
    OR json_extract(m.routine_trigger,'$.calendar') IS NOT NULL
    OR json_extract(m.routine_trigger,'$.check') IS NOT NULL
    OR json_extract(m.routine_trigger,'$.github') IS NOT NULL))
  OR EXISTS(SELECT 1 FROM runs r WHERE r.conversation_id=c.id AND (
    r.external_request=1 OR r.origin_channel IS NOT NULL OR r.origin IS NULL
    OR NOT (r.origin IN ('desktop','phone','routine','system')
      OR (r.origin='bot' AND COALESCE(r.origin_bot_id=c.bot_id,0)))
    OR (r.parent_run_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM runs p
      WHERE p.id=r.parent_run_id AND p.conversation_id=c.id))
    OR (r.finished_at IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM run_events e WHERE e.run_id=r.id))))
  OR EXISTS(SELECT 1 FROM run_events e WHERE e.conversation_id=c.id AND e.kind='tool.called'
    AND COALESCE(json_extract(e.payload,'$.tool'),'')<>'read_messages'
    AND COALESCE(json_extract(e.payload,'$.tool'),'')
      NOT IN (SELECT value FROM json_each($ownTools))))`;

/** Topics looked at for one answer; more than that is not vouched for. */
const MAX_TOPICS = 200;

export interface OwnChatFacts {
  /** Tools whose result holds only the person's own things or the app's own answers. */
  ownTools: readonly string[];
  /** This app session began here: an older call without a result was cut off, a newer one runs. */
  since: string;
}

/** What `read_messages` read in a topic, from the audit entries; undefined when that is unknown. */
function readTargets(db: DatabaseSync, conversationId: string, since: string) {
  const calls = db
    .prepare(`SELECT e.run_id AS runId, e.at, (SELECT json_extract(d.payload,'$.status')
        FROM run_events d WHERE d.run_id=e.run_id AND d.kind='tool.result'
          AND json_extract(d.payload,'$.toolCallRecordId')=
            json_extract(e.payload,'$.toolCallRecordId') LIMIT 1) AS status
      FROM run_events e WHERE e.conversation_id=? AND e.kind='tool.called'
        AND json_extract(e.payload,'$.tool')='read_messages'`)
    .all(conversationId);
  const done = new Map<string, number>();
  for (const { runId, at, status } of calls) {
    // Cut off in the middle: nobody knows what it had already shown.
    if (status === "aborted" || (status === null && String(at) < since)) return undefined;
    if (status === "done") done.set(String(runId), (done.get(String(runId)) ?? 0) + 1);
  }
  const entries = db.prepare(`SELECT json_extract(detail,'$.target') AS target FROM audit_log
    WHERE run_id=? AND kind='messages.read' AND json_extract(detail,'$.reasonCode')='done'`);
  const targets = new Set<string>();
  for (const [runId, count] of done) {
    const found = entries.all(runId);
    // Entries are kept for 90 days; a read without its own is not vouched for.
    if (found.length < count) return undefined;
    for (const { target } of found) targets.add(String(target));
  }
  return targets;
}

/**
 * Whether every chat this topic read with `read_messages` was a private chat of the person with the
 * same Bot that holds no text from outside. Asks the stored rows each time, so the answer is the
 * same after a restart, and changes when a chat that was read gets such text later.
 */
export function readOnlyOwnChats(
  db: DatabaseSync,
  conversationId: string,
  facts: OwnChatFacts,
): boolean {
  const reader = db.prepare("SELECT bot_id AS botId FROM conversations WHERE id=?");
  const botId = reader.get(conversationId)?.botId;
  if (typeof botId !== "string") return false;
  const ownTools = JSON.stringify(facts.ownTools);
  const own = db.prepare(
    `SELECT 1 FROM conversations c WHERE c.id=$id AND c.bot_id=$bot AND NOT ${HOLDS_OUTSIDE_TEXT}`,
  );
  const seen = new Set([conversationId]);
  const pending = [conversationId];
  while (pending.length) {
    const targets = readTargets(db, pending.pop() as string, facts.since);
    if (!targets) return false;
    // A list or a search shows something of every topic the Bot can read, a group's name included.
    const listed = targets.delete("readable_conversations");
    if (targets.delete(CHAT_SEARCH_TARGET) || listed) {
      if (db.prepare("SELECT 1 FROM group_members WHERE bot_id=? LIMIT 1").get(botId)) return false;
      const all = db.prepare(
        "SELECT id FROM conversations WHERE bot_id=? AND internal_task_id IS NULL LIMIT ?",
      );
      for (const { id } of all.all(botId, MAX_TOPICS + 1)) targets.add(String(id));
    }
    for (const id of targets) {
      // What a chat had read may be repeated in it, so each one is followed once.
      if (seen.has(id)) continue;
      seen.add(id);
      if (seen.size > MAX_TOPICS || !own.get({ $id: id, $bot: botId, $ownTools: ownTools }))
        return false;
      pending.push(id);
    }
  }
  return true;
}
