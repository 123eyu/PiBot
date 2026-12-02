import type { DatabaseSync } from "node:sqlite";

interface RunRow {
  rowid: number;
  id: string;
  status: string;
  messageId: string;
  userMessageId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface MessageRow {
  rowid: number;
  id: string;
  role: string;
  runId: string | null;
  createdAt: string;
  historyAt: string | null;
  historyAfter: number | null;
}

interface OrderedMessage extends MessageRow {
  queuedTail: number;
  effectiveAt: string;
  runOrderAt: string;
  runOrderRowid: number;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareKey(
  aAt: string,
  aAfter: number,
  aRow: number,
  bAt: string,
  bAfter: number,
  bRow: number,
): number {
  return compareText(aAt, bAt) || aAfter - bAfter || aRow - bRow;
}

/**
 * Finds conversations where a run was created before or at the same millisecond an earlier run
 * finished. Any conversation without overlapping runs already has strictly ordered messages.
 */
function findCandidateConversations(db: DatabaseSync): string[] {
  const affected: string[] = [];
  let currentConv = "";
  let currentAdded = false;
  let maxFinishedAt = "";
  const stmt = db.prepare(
    "SELECT conversation_id AS conversationId, created_at AS createdAt, finished_at AS finishedAt FROM runs ORDER BY conversation_id, created_at, rowid",
  );
  for (const row of stmt.iterate()) {
    const conv = String(row.conversationId);
    const createdAt = String(row.createdAt);
    // An unfinished historical run may have overlapped any later run in the same conversation.
    const finishedAt = row.finishedAt === null ? "9999" : String(row.finishedAt);
    if (conv !== currentConv) {
      currentConv = conv;
      currentAdded = false;
      maxFinishedAt = finishedAt;
      continue;
    }
    if (!currentAdded && createdAt <= maxFinishedAt) {
      affected.push(conv);
      currentAdded = true;
    }
    if (finishedAt > maxFinishedAt) maxFinishedAt = finishedAt;
  }
  return affected;
}

function repairConversation(
  conversationId: string,
  selectMessages: ReturnType<DatabaseSync["prepare"]>,
  selectRuns: ReturnType<DatabaseSync["prepare"]>,
  updateOrder: ReturnType<DatabaseSync["prepare"]>,
): void {
  const messages = selectMessages.all(conversationId).map((row) => ({
    rowid: Number(row.rowid),
    id: String(row.id),
    role: String(row.role),
    runId: row.runId === null ? null : String(row.runId),
    createdAt: String(row.createdAt),
    historyAt: row.historyAt === null ? null : String(row.historyAt),
    historyAfter: row.historyAfter === null ? null : Number(row.historyAfter),
  })) as MessageRow[];
  if (messages.length < 2) return;

  const runs = selectRuns.all(conversationId).map((row) => ({
    rowid: Number(row.rowid),
    id: String(row.id),
    status: String(row.status),
    messageId: String(row.messageId),
    userMessageId: row.userMessageId === null ? null : String(row.userMessageId),
    createdAt: String(row.createdAt),
    startedAt: row.startedAt === null ? null : String(row.startedAt),
    finishedAt: row.finishedAt === null ? null : String(row.finishedAt),
  })) as RunRow[];
  if (runs.length < 2) return;

  const messageById = new Map<string, MessageRow>();
  const firstAssistantByRun = new Map<string, MessageRow>();
  const assistantRowids: number[] = [];
  for (const message of messages) {
    messageById.set(message.id, message);
    if (message.role === "assistant") {
      assistantRowids.push(message.rowid);
      if (message.runId) {
        const existing = firstAssistantByRun.get(message.runId);
        if (!existing || message.rowid < existing.rowid)
          firstAssistantByRun.set(message.runId, message);
      }
    }
  }
  assistantRowids.sort((a, b) => a - b);

  // Binary search checks whether any assistant rowid falls strictly between userRowid and assistantRowid.
  const hasAssistantBetween = (low: number, high: number): boolean => {
    let left = 0;
    let right = assistantRowids.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if ((assistantRowids[mid] as number) <= low) left = mid + 1;
      else right = mid;
    }
    return left < assistantRowids.length && (assistantRowids[left] as number) < high;
  };

  const runById = new Map<string, RunRow>();
  const initRunByMessageId = new Map<string, RunRow>();
  const seenUserMessages = new Set<string>();
  for (const run of runs) {
    runById.set(run.id, run);
    const firstAssistant =
      firstAssistantByRun.get(run.id) ??
      (() => {
        const direct = messageById.get(run.messageId);
        return direct?.role === "assistant" ? direct : undefined;
      })();
    if (firstAssistant) initRunByMessageId.set(firstAssistant.id, run);
    if (run.userMessageId) {
      if (!seenUserMessages.has(run.userMessageId) && firstAssistant) {
        const user = messageById.get(run.userMessageId);
        if (
          user &&
          user.role === "user" &&
          user.rowid < firstAssistant.rowid &&
          !hasAssistantBetween(user.rowid, firstAssistant.rowid)
        )
          initRunByMessageId.set(user.id, run);
      }
      seenUserMessages.add(run.userMessageId);
    }
  }

  let maxNonQueuedAt = "";
  for (const message of messages) {
    const initRun = initRunByMessageId.get(message.id);
    const isQueuedTail =
      initRun !== undefined &&
      initRun.status === "queued" &&
      initRun.startedAt === null &&
      initRun.finishedAt === null;
    if (!isQueuedTail && message.createdAt > maxNonQueuedAt) maxNonQueuedAt = message.createdAt;
  }

  const ordered: OrderedMessage[] = messages.map((message) => {
    const initRun = initRunByMessageId.get(message.id);
    const run = initRun ?? (message.runId ? runById.get(message.runId) : undefined);
    const queuedTail =
      initRun !== undefined &&
      initRun.status === "queued" &&
      initRun.startedAt === null &&
      initRun.finishedAt === null
        ? 1
        : 0;
    let effectiveAt = message.createdAt;
    if (initRun) {
      const execAt = initRun.startedAt ?? initRun.finishedAt;
      if (execAt !== null) {
        if (execAt > effectiveAt) effectiveAt = execAt;
      } else if (maxNonQueuedAt > effectiveAt) {
        effectiveAt = maxNonQueuedAt;
      }
    }
    const runOrderAt = run ? (run.startedAt ?? run.finishedAt ?? run.createdAt) : message.createdAt;
    const runOrderRowid = run ? run.rowid : 0;
    return { ...message, queuedTail, effectiveAt, runOrderAt, runOrderRowid };
  });

  ordered.sort(
    (a, b) =>
      a.queuedTail - b.queuedTail ||
      compareText(a.effectiveAt, b.effectiveAt) ||
      compareText(a.runOrderAt, b.runOrderAt) ||
      a.runOrderRowid - b.runOrderRowid ||
      a.rowid - b.rowid,
  );

  let orderChanged = false;
  let hasStoredOverride = false;
  for (let i = 0; i < ordered.length; i++) {
    const target = ordered[i] as OrderedMessage;
    const original = messages[i] as MessageRow;
    if (target.id !== original.id) orderChanged = true;
    if (target.historyAt !== null || target.historyAfter !== null) hasStoredOverride = true;
  }
  if (!orderChanged && !hasStoredOverride) return;

  let prevAt = "";
  let prevAfter = 0;
  let prevRowid = 0;
  for (let i = 0; i < ordered.length; i++) {
    const message = ordered[i] as OrderedMessage;
    let nextAt: string | null = null;
    let nextAfter: number | null = null;
    if (
      i === 0 ||
      compareKey(message.createdAt, 0, message.rowid, prevAt, prevAfter, prevRowid) > 0
    ) {
      prevAt = message.createdAt;
      prevAfter = 0;
      prevRowid = message.rowid;
    } else {
      const candidateAt = message.effectiveAt > prevAt ? message.effectiveAt : prevAt;
      if (candidateAt > prevAt) {
        nextAt = candidateAt;
        nextAfter = null;
        prevAt = candidateAt;
        prevAfter = 0;
        prevRowid = message.rowid;
      } else if (message.rowid > prevRowid) {
        nextAt = prevAt;
        nextAfter = prevAfter === 0 ? null : prevAfter;
        prevRowid = message.rowid;
      } else {
        nextAt = prevAt;
        nextAfter = prevAfter + 1;
        prevAfter = nextAfter;
        prevRowid = message.rowid;
      }
    }
    if (message.historyAt !== nextAt || message.historyAfter !== nextAfter) {
      updateOrder.run(nextAt, nextAfter, message.id);
    }
  }
}

/**
 * Repairs historical message ordering for conversations that had overlapping/queued runs.
 * Runs inside migration 0220's transaction, touches only out-of-order non-imported rows,
 * never alters content or created_at, and is safe/idempotent to re-run.
 */
export function migrateMessageHistoryOrder(db: DatabaseSync): void {
  const candidates = findCandidateConversations(db);
  if (candidates.length === 0) return;

  const selectMessages = db.prepare(
    `SELECT rowid, id, role, run_id AS runId, created_at AS createdAt,
      history_at AS historyAt, history_after AS historyAfter
    FROM messages
    WHERE conversation_id = ? AND import_id IS NULL
    ORDER BY created_at, rowid`,
  );
  const selectRuns = db.prepare(
    `SELECT rowid, id, status, message_id AS messageId, user_message_id AS userMessageId,
      created_at AS createdAt, started_at AS startedAt, finished_at AS finishedAt
    FROM runs
    WHERE conversation_id = ?
    ORDER BY rowid`,
  );
  const updateOrder = db.prepare(
    "UPDATE messages SET history_at = ?, history_after = ? WHERE id = ? AND import_id IS NULL",
  );

  for (const conversationId of candidates) {
    repairConversation(conversationId, selectMessages, selectRuns, updateOrder);
  }
}
