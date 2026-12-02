import type { DatabaseSync } from "node:sqlite";

/**
 * Canonical conversation history order key: `(COALESCE(history_at, created_at), COALESCE(history_after, 0), rowid)`.
 * Matches the `messages_conversation_history` expression index.
 */
export function historyAt(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  return `COALESCE(${prefix}history_at, ${prefix}created_at)`;
}

export function historyAfter(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  return `COALESCE(${prefix}history_after, 0)`;
}

export function historyOrderAsc(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  return `${historyAt(alias)}, ${historyAfter(alias)}, ${prefix}rowid`;
}

export function historyOrderDesc(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  return `${historyAt(alias)} DESC, ${historyAfter(alias)} DESC, ${prefix}rowid DESC`;
}

/**
 * Predicate matching rows strictly earlier than `(at, after, rowid)` while allowing SQLite to use
 * the `messages_conversation_history` index range seek via the leading `<=` bound.
 */
export function historyBeforePredicate(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  const at = historyAt(alias);
  const after = historyAfter(alias);
  return `${at} <= ? AND (${at}, ${after}, ${prefix}rowid) < (?, ?, ?)`;
}

export function historyBeforeNamedPredicate(alias?: string): string {
  const prefix = alias ? `${alias}.` : "";
  const at = historyAt(alias);
  const after = historyAfter(alias);
  return `${at} <= $at AND (${at}, ${after}, ${prefix}rowid) < ($at, $after, $row)`;
}

/** SQL condition matching messages owned by any currently queued run in `conversation_id`. */
const queuedRunMessageOwner = (table: string) => `EXISTS (
  SELECT 1 FROM runs q
  WHERE q.conversation_id = ${table}.conversation_id
    AND q.status = 'queued'
    AND (
      q.message_id = ${table}.id
      OR (
        q.user_message_id = ${table}.id
        AND ${table}.role = 'user'
        AND NOT EXISTS (
          SELECT 1 FROM runs o
          WHERE o.conversation_id = ${table}.conversation_id
            AND o.user_message_id = q.user_message_id
            AND o.rowid < q.rowid
        )
        AND NOT EXISTS (
          SELECT 1 FROM messages later
          WHERE later.conversation_id = ${table}.conversation_id
            AND later.role = 'assistant'
            AND later.rowid > ${table}.rowid
            AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = q.message_id)
        )
      )
    )
)`;

export interface InsertOrderPosition {
  historyAt: string | null;
  historyAfter: number | null;
  effectiveAt: string;
  effectiveAfter: number;
  activeRun: boolean;
}

/**
 * Computes the history sort key for a newly inserted live message so it stays strictly after
 * existing messages in the same turn/conversation even within the same millisecond.
 */
export function computeInsertOrder(
  db: DatabaseSync,
  conversationId: string,
  stamp: string,
  runId: string | null,
): InsertOrderPosition {
  const activeRun =
    runId !== null &&
    !!db
      .prepare(
        "SELECT 1 FROM runs WHERE id = ? AND conversation_id = ? AND status <> 'queued' LIMIT 1",
      )
      .get(runId, conversationId);
  const tail = activeRun
    ? db
        .prepare(`SELECT ${historyAt("m")} AS at, ${historyAfter("m")} AS after,
            m.history_at AS historyAt, m.history_after AS historyAfter
          FROM messages m
          WHERE m.conversation_id = ? AND NOT ${queuedRunMessageOwner("m")}
          ORDER BY ${historyOrderDesc("m")}
          LIMIT 1`)
        .get(conversationId)
    : db
        .prepare(`SELECT ${historyAt()} AS at, ${historyAfter()} AS after,
            history_at AS historyAt, history_after AS historyAfter
          FROM messages
          WHERE conversation_id = ?
          ORDER BY ${historyOrderDesc()}
          LIMIT 1`)
        .get(conversationId);
  // Only inherit a repositioned tail's slot; ordinary creation-time ordering stays untouched.
  if (tail && (tail.historyAt !== null || tail.historyAfter !== null)) {
    const tailAt = String(tail.at);
    const tailAfter = Number(tail.after);
    if (stamp < tailAt || (stamp === tailAt && tailAfter > 0)) {
      return {
        historyAt: tailAt,
        historyAfter: tailAfter === 0 ? null : tailAfter,
        effectiveAt: tailAt,
        effectiveAfter: tailAfter,
        activeRun,
      };
    }
  }
  return {
    historyAt: null,
    historyAfter: null,
    effectiveAt: stamp,
    effectiveAfter: 0,
    activeRun,
  };
}

/**
 * Keeps still-queued runs' pre-created messages strictly after newly inserted messages of an
 * active run, so live history never places queued turns ahead of the active turn's continuation.
 */
export function pushQueuedRunsAfter(
  db: DatabaseSync,
  conversationId: string,
  effectiveAt: string,
  effectiveAfter: number,
): void {
  if (
    !db
      .prepare("SELECT 1 FROM runs WHERE conversation_id = ? AND status = 'queued' LIMIT 1")
      .get(conversationId)
  )
    return;
  db.prepare(`UPDATE messages
    SET history_at = ?, history_after = ?
    WHERE conversation_id = ?
      AND import_id IS NULL
      AND ${queuedRunMessageOwner("messages")}
      AND (${historyAt()}, ${historyAfter()}) <= (?, ?)`).run(
    effectiveAt,
    effectiveAfter + 1,
    conversationId,
    effectiveAt,
    effectiveAfter,
  );
}
