import type { DatabaseSync } from "node:sqlite";
import { AcpQuestionCardSchema, UserQuestionPauseSchema } from "@pibot/protocol-base";
import { MessagesRepo } from "../workspace/repositories.ts";
import type { InboxSource } from "./inbox.ts";
import { routineQuestionOriginSql } from "./question-origin.ts";

// Source cards only: forwarded group mirrors and program plan decisions have their own owner.
// A group thread's question is answerable only while its task is the thread's own, uncancelled
// task (`readUserQuestion`); otherwise the card could neither be answered nor cleared
// (acceptance 2026-12-03: a question from before 重试 stayed in 待办).
const pendingQuestions = `SELECT m.id,m.created_at AS at,m.id AS messageId FROM messages m
JOIN conversations c ON c.id=m.conversation_id
JOIN runs r ON r.id=m.run_id AND r.message_id=m.id AND r.bot_id=m.bot_id AND r.conversation_id=c.id
JOIN bots b ON b.id=m.bot_id AND b.archived_at IS NULL
WHERE c.archived_at IS NULL AND c.internal_task_id IS NULL
AND (c.routine_id IS NULL OR (${routineQuestionOriginSql}))
AND m.role='assistant' AND m.status='done' AND r.status='done'
AND r.kind IN ('chat','wake','group_task')
AND json_extract(m.usage,'$.executionPause.reason')='needs_user'
AND json_type(m.usage,'$.executionPause.question')='object'
AND json_extract(m.usage,'$.executionPause.answer') IS NULL
AND json_extract(m.usage,'$.executionPause.sourceMessageId') IS NULL
AND COALESCE(json_extract(m.usage,'$.executionPause.fixedOptions'),0)=0
AND (c.kind<>'dm' OR c.bot_id=m.bot_id)
AND (c.group_id IS NULL OR (c.kind<>'thread' AND r.kind<>'group_task') OR EXISTS (SELECT 1 FROM group_tasks t WHERE t.thread_conversation_id=c.id AND t.id=r.task_id AND t.assignee_bot_id=m.bot_id AND t.status<>'cancelled'))
AND (c.group_id IS NULL OR EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id=c.group_id AND gm.bot_id=m.bot_id AND gm.left_at IS NULL))
AND NOT EXISTS (SELECT 1 FROM messages newer WHERE newer.conversation_id=c.id AND newer.role='user' AND newer.rowid>m.rowid)`;

/** Caller proves the run set belongs to its ACP session before projecting cards. */
export function pendingQuestionsForRuns(db: DatabaseSync, runIds: readonly string[]) {
  if (!runIds.length) return [];
  const rows = db
    .prepare(
      `SELECT p.id, m.run_id AS runId, m.bot_id AS botId, b.name AS botName,
      r.task_id AS taskId, (SELECT step_id FROM group_workflow_steps WHERE task_id=r.task_id LIMIT 1) AS stepId,
      p.at AS createdAt, json_extract(m.usage,'$.executionPause') AS pause
      FROM (${pendingQuestions} AND r.id IN (${runIds.map(() => "?").join(",")})) p
      JOIN messages m ON m.id=p.id JOIN runs r ON r.id=m.run_id JOIN bots b ON b.id=m.bot_id
      ORDER BY p.at,m.rowid LIMIT 16`,
    )
    .all(...runIds);
  return rows.map((row) => {
    const pause = UserQuestionPauseSchema.parse(JSON.parse(String(row.pause)));
    return AcpQuestionCardSchema.parse({
      messageId: row.id,
      runId: row.runId,
      botId: row.botId,
      botName: String(row.botName).slice(0, 200),
      ...(row.taskId ? { taskId: row.taskId } : {}),
      ...(row.stepId ? { stepId: row.stepId } : {}),
      createdAt: row.createdAt,
      question: pause.question,
      fixedOptions: pause.fixedOptions,
    });
  });
}

export const questionInboxSource: InboxSource = {
  select: `SELECT 'user_question',id,at,messageId FROM (${pendingQuestions})`,
  counts: { user_question: `SELECT COUNT(*) FROM (${pendingQuestions})` },
  item(row, _context, db) {
    const message = new MessagesRepo(db).get(row.id);
    const usage = message?.usage;
    const pause = UserQuestionPauseSchema.parse(
      usage && typeof usage === "object" && !Array.isArray(usage)
        ? usage.executionPause
        : undefined,
    );
    return { message, pause };
  },
};
