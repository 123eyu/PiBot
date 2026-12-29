import type { DatabaseSync } from "node:sqlite";
import { type PiDispatch, PiDispatchSchema, type PiDispatchStatus } from "@pibot/teams-contract";

const columns = `id,tool_call_id AS toolCallId,pi_message_id AS messageId,target_kind AS targetKind,
  target_id AS targetId,target_name AS targetName,target_conversation_id AS targetConversationId,
  title,folder_name AS folderName,status,summary,outputs_json AS outputs,created_at AS createdAt,finished_at AS finishedAt,
  (SELECT json_group_array(json(item)) FROM (
    SELECT json_object('id', n.id, 'from',json_extract(n.detail,'$.from'),'to',json_extract(n.detail,'$.to'),
      'reason',json_extract(n.detail,'$.reason')) AS item
    FROM chat_notices n
    WHERE n.conversation_id=pi_dispatches.target_conversation_id AND n.kind='dispatch_model_switch'
      AND json_extract(n.detail,'$.dispatchId')=pi_dispatches.id
    ORDER BY n.created_at DESC, n.rowid DESC LIMIT 20
  )) AS modelSwitches`;

export interface FollowedDispatch {
  id: string;
  messageId: string;
  kind: "bot" | "group";
  targetId: string;
  conversationId: string;
  status: PiDispatchStatus;
  createdAt: string;
}

function followed(row: Record<string, unknown>): FollowedDispatch {
  return {
    id: String(row.id),
    messageId: String(row.messageId),
    kind: row.kind === "group" ? "group" : "bot",
    targetId: String(row.targetId),
    conversationId: String(row.conversationId),
    status: PiDispatchSchema.shape.status.parse(row.status),
    createdAt: String(row.createdAt),
  };
}

function parse(row: Record<string, unknown>): PiDispatch {
  const { folderName, modelSwitches, ...record } = row;
  return PiDispatchSchema.parse({
    ...record,
    outputs: JSON.parse(String(row.outputs)),
    modelSwitches: JSON.parse(String(modelSwitches)),
    ...(record.targetConversationId
      ? {
          open_topic: {
            kind: record.targetKind,
            id: record.targetId,
            name: record.targetName,
            conversationId: record.targetConversationId,
            title: record.title,
            ...(folderName ? { folderName } : {}),
          },
        }
      : {}),
  });
}

/** The default Pi's hand-offs (one per send_to_bot / send_to_group call). */
export class PiDispatchesRepo {
  constructor(private readonly db: DatabaseSync) {}

  create(input: {
    id: string;
    piBotId: string;
    piRunId: string;
    piMessageId: string;
    toolCallId: string;
    targetKind: "bot" | "group";
    targetId: string;
    targetName: string;
    title: string;
  }): void {
    this.db
      .prepare(`INSERT INTO pi_dispatches(id,pi_bot_id,pi_run_id,pi_message_id,tool_call_id,
        target_kind,target_id,target_name,title,status,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,'working',?)`)
      .run(
        input.id,
        input.piBotId,
        input.piRunId,
        input.piMessageId,
        input.toolCallId,
        input.targetKind,
        input.targetId,
        input.targetName.slice(0, 200),
        input.title.slice(0, 80),
        new Date().toISOString(),
      );
  }

  opened(id: string, conversationId: string, folderName?: string): void {
    this.db
      .prepare("UPDATE pi_dispatches SET target_conversation_id=?, folder_name=? WHERE id=?")
      .run(conversationId, folderName ?? null, id);
  }

  started(id: string, conversationId: string, runId: string, folderName?: string): void {
    this.db
      .prepare(
        "UPDATE pi_dispatches SET target_conversation_id=?, target_run_id=?, folder_name=? WHERE id=?",
      )
      .run(conversationId, runId, folderName ?? null, id);
  }

  settle(id: string, status: PiDispatchStatus, summary: string, outputs: readonly string[]): void {
    this.db
      .prepare(`UPDATE pi_dispatches SET status=?, summary=?, outputs_json=?,
        finished_at=CASE WHEN ? IN ('working','waiting') THEN NULL
          WHEN status=? AND finished_at IS NOT NULL THEN finished_at ELSE ? END WHERE id=?`)
      .run(
        status,
        summary.slice(0, 600),
        JSON.stringify(outputs.slice(0, 10).map((name) => name.slice(0, 255))),
        status,
        status,
        new Date().toISOString(),
        id,
      );
  }

  get(id: string): PiDispatch | undefined {
    const row = this.db.prepare(`SELECT ${columns} FROM pi_dispatches WHERE id=?`).get(id);
    return row ? parse(row) : undefined;
  }

  forMessage(messageId: string): PiDispatch[] {
    return this.db
      .prepare(
        `SELECT ${columns} FROM pi_dispatches WHERE pi_message_id=? ORDER BY created_at, id LIMIT 20`,
      )
      .all(messageId)
      .map(parse);
  }

  /** The last reply with receipts in this DM. Never fall back to another topic or a routine. */
  latestBatch(botId: string, conversationId: string) {
    const message = this.db
      .prepare(`SELECT m.id, m.run_id AS runId FROM messages m
        JOIN conversations c ON c.id=m.conversation_id AND c.bot_id=m.bot_id
        JOIN bots p ON p.id=c.bot_id
        WHERE m.conversation_id=? AND m.bot_id=? AND m.role='assistant'
          AND p.is_main=1 AND p.archived_at IS NULL AND c.archived_at IS NULL
          AND c.kind='dm' AND c.routine_id IS NULL AND c.internal_task_id IS NULL
          AND c.import_id IS NULL AND m.import_id IS NULL
          AND EXISTS (SELECT 1 FROM pi_dispatches d WHERE d.pi_message_id=m.id
            AND d.pi_bot_id=m.bot_id AND d.pi_run_id=m.run_id)
        ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`)
      .get(conversationId, botId);
    if (!message) return [];
    // A later message in the receiver's topic is not the dispatched run. Require the reverse
    // link from the original user message, even if another run happens to use the same Bot.
    const targets = this.db
      .prepare(`SELECT d.id,r.id AS runId FROM pi_dispatches d
      JOIN runs r ON r.id=d.target_run_id AND r.conversation_id=d.target_conversation_id
      JOIN conversations c ON c.id=r.conversation_id AND c.archived_at IS NULL
      JOIN messages u ON u.id=r.user_message_id AND u.conversation_id=c.id AND u.role='user'
      WHERE d.pi_message_id=? AND d.pi_bot_id=? AND d.pi_run_id=?
        AND json_extract(u.usage,'$.dispatch.dispatchId')=d.id
        AND ((d.target_kind='bot' AND c.kind='dm' AND c.bot_id=d.target_id AND r.bot_id=d.target_id
          AND c.routine_id IS NULL AND c.internal_task_id IS NULL AND r.group_id IS NULL)
          OR (d.target_kind='group' AND c.kind='group' AND c.group_id=d.target_id AND r.group_id=d.target_id))`)
      .all(String(message.id), botId, String(message.runId));
    const byId = new Map(targets.map((row) => [String(row.id), String(row.runId)]));
    return this.forMessage(String(message.id)).map((item) => ({
      ...item,
      runId: byId.get(item.id) ?? null,
    }));
  }

  /** Hand-offs this turn already made (the per-turn cap). */
  countForRun(runId: string): number {
    return Number(
      this.db.prepare("SELECT COUNT(*) AS n FROM pi_dispatches WHERE pi_run_id=?").get(runId)?.n ??
        0,
    );
  }

  /** Receipts still open (working or waiting for the person), oldest first, a page at a time. */
  open(limit = 50): FollowedDispatch[] {
    return this.db
      .prepare(`SELECT id,pi_message_id AS messageId,target_kind AS kind,target_id AS targetId,
        target_conversation_id AS conversationId,status,created_at AS createdAt
        FROM pi_dispatches WHERE status IN ('working','waiting')
        AND target_conversation_id IS NOT NULL AND target_run_id IS NOT NULL ORDER BY created_at LIMIT ?`)
      .all(limit)
      .map(followed);
  }

  /** A stopped or finished group can resume later in the same topic. */
  changedGroups(groupId: string | null, after = "", limit = 50): FollowedDispatch[] {
    return this.db
      .prepare(`SELECT d.id,d.pi_message_id AS messageId,d.target_kind AS kind,d.target_id AS targetId,
        d.target_conversation_id AS conversationId,d.status,d.created_at AS createdAt
        FROM pi_dispatches d
        WHERE d.id>? AND d.target_kind='group' ${groupId ? "AND d.target_id=?" : ""}
          AND d.target_run_id IS NOT NULL AND d.target_conversation_id IS NOT NULL
          AND d.finished_at IS NOT NULL
          AND (EXISTS (
            SELECT 1 FROM messages m
            WHERE (m.conversation_id=d.target_conversation_id OR m.conversation_id IN
              (SELECT id FROM conversations WHERE thread_of=d.target_conversation_id))
              AND m.updated_at>d.finished_at)
          OR EXISTS (
            SELECT 1 FROM group_workflow_runs w JOIN messages m ON m.id=w.source_message_id
            WHERE w.group_id=d.target_id AND m.conversation_id=d.target_conversation_id
              AND w.updated_at>d.finished_at))
        ORDER BY d.id LIMIT ?`)
      .all(after, ...(groupId ? [groupId] : []), limit)
      .map(followed);
  }

  /** Hand-offs a quit cut off before their message reached the receiver. */
  abandonUnsent(): void {
    this.db
      .prepare(`UPDATE pi_dispatches SET status='failed', finished_at=?
        WHERE status='working' AND target_run_id IS NULL`)
      .run(new Date().toISOString());
  }

  /** A hand-off whose message never reached the receiver (refused, or the app stopped first). */
  abandon(id: string): void {
    this.db
      .prepare(`UPDATE pi_dispatches SET status='failed', finished_at=? WHERE id=?
        AND target_run_id IS NULL`)
      .run(new Date().toISOString(), id);
  }

  /**
   * A DM is reusable. Follow only the assigned run, a persisted resume, its automatic
   * continuation, or an explicit answer to its question. A later ordinary turn, including one
   * that was queued behind this run, supplies neither status, a reply nor an attachment.
   */
  botEvidence(dispatchId: string) {
    const rows = this.db
      .prepare(`WITH RECURSIVE work(id,bot,topic) AS (
        SELECT r.id,r.bot_id,r.conversation_id FROM pi_dispatches d
          JOIN runs r ON r.id=d.target_run_id AND r.bot_id=d.target_id
            AND r.conversation_id=d.target_conversation_id AND r.group_id IS NULL
          JOIN messages u ON u.id=r.user_message_id AND u.conversation_id=r.conversation_id
            AND u.role='user' AND json_extract(u.usage,'$.dispatch.dispatchId')=d.id
          WHERE d.id=? AND d.target_kind='bot'
        UNION SELECT r.id,w.bot,w.topic FROM work w
          JOIN run_recovery x ON x.resumed_from=w.id
          JOIN runs r ON r.id=x.run_id AND r.bot_id=w.bot AND r.conversation_id=w.topic
        UNION SELECT r.id,w.bot,w.topic FROM work w
          JOIN runs parent ON parent.id=w.id AND parent.status='done'
          JOIN runs r ON r.parent_run_id=w.id AND r.automatic=1
            AND r.bot_id=w.bot AND r.conversation_id=w.topic
        UNION SELECT r.id,w.bot,w.topic FROM work w
          JOIN messages q ON q.run_id=w.id AND q.role='assistant'
            AND json_extract(q.usage,'$.executionPause.answer') IS NOT NULL
          JOIN messages a ON a.conversation_id=w.topic AND a.role='user'
            AND json_extract(a.usage,'$.questionMessageId')=q.id
          JOIN runs r ON r.user_message_id=a.id AND r.group_id IS NULL
            AND r.bot_id=w.bot AND r.conversation_id=w.topic
        LIMIT 201
      )
      SELECT r.id,r.status,r.message_id AS messageId,m.status AS replyStatus,
        json_extract(m.usage,'$.executionPause.reason')='needs_user'
          AND json_extract(m.usage,'$.executionPause.answer') IS NULL AS question,
        EXISTS (SELECT 1 FROM approvals a WHERE a.run_id=w.id AND a.status='pending') AS pending
      FROM work w JOIN runs r ON r.id=w.id
      LEFT JOIN messages m ON m.id=r.message_id AND m.run_id=r.id
        AND m.conversation_id=w.topic AND m.role='assistant'
      ORDER BY r.rowid DESC`)
      .all(dispatchId);
    const last = rows[0];
    if (!last || rows.length > 200) return undefined;
    const pendingModel = this.db
      .prepare(`SELECT 1 FROM approvals a
      JOIN pi_dispatches d ON d.pi_message_id=a.message_id
      WHERE d.id=? AND a.status='pending' AND instr(a.tool_call_id, ?)=1`)
      .get(dispatchId, `dispatch-model:${dispatchId}:`);
    const waiting =
      pendingModel || last.question || rows.some((r) => r.pending || r.status === "waiting");
    const active = rows.some((r) => r.status === "running" || r.status === "queued");
    const status: PiDispatchStatus = waiting
      ? "waiting"
      : active
        ? "working"
        : last.status === "aborted"
          ? "stopped"
          : last.status === "error"
            ? "failed"
            : last.status === "done" && last.replyStatus === "done"
              ? "done"
              : "working";
    const reply =
      last.replyStatus === "done"
        ? this.db.prepare("SELECT content FROM messages WHERE id=?").get(String(last.messageId))
        : undefined;
    const outputs = this.db
      .prepare(`WITH replies AS (SELECT value AS id FROM json_each(?))
      SELECT name FROM attachments WHERE message_id IN (SELECT id FROM replies)
      UNION SELECT a.name FROM message_attachment_links l JOIN attachments a ON a.id=l.attachment_id
        WHERE l.message_id IN (SELECT id FROM replies)
      LIMIT 10`)
      .all(JSON.stringify(rows.filter((r) => r.replyStatus === "done").map((r) => r.messageId)))
      .map((row) => String(row.name));
    let summary = String(reply?.content ?? "");
    // A final file check can occupy the last assistant segment after the actual answer.
    // Look only inside this exact completed run and never across a correction or a new user turn.
    if (
      status === "done" &&
      /文件|交付|目录|file (?:is |was )?(?:saved|verified)/iu.test(summary) &&
      !/更正|错误|有误|修正|重新计算|不正确|结果[：:]|日均|总计|总销量|correction|incorrect/iu.test(
        summary,
      )
    ) {
      const segments = this.db
        .prepare(`SELECT role,substr(content,1,4000) AS body FROM messages
        WHERE run_id=? AND status='done' AND rowid < (SELECT rowid FROM messages WHERE id=?)
        ORDER BY rowid DESC LIMIT 8`)
        .all(String(last.id), String(last.messageId));
      for (const segment of segments) {
        const body = String(segment.body);
        if (segment.role !== "assistant" || /更正|修正|重新计算|不正确|incorrect/iu.test(body))
          break;
        const answer =
          /^(?:\*\*)?(?:最终结果|计算结果|结果|final answer|result)[：:]\s*([^|\x60\n]{1,220})$/imu.exec(
            body,
          );
        if (answer?.[1]) {
          summary = answer[1];
          break;
        }
      }
    }
    return { status, summary, outputs, activeRunId: active ? String(last.id) : undefined };
  }

  /**
   * Whether the receiver's topic waits for the person: an unanswered card, a question to the
   * person, a group plan to confirm, or a group plan paused for them.
   */
  waitingForPerson(conversationId: string, since: string, dispatchId: string): boolean {
    const topic = `(m.conversation_id=? OR m.conversation_id IN
      (SELECT id FROM conversations WHERE thread_of=?))`;
    // A corrected submission creates another card in the same cycle. Keep the earlier
    // Modify card in history without treating it as an outstanding request.
    return !!this.db
      .prepare(`SELECT 1 WHERE EXISTS (
          SELECT 1 FROM approvals a JOIN runs r ON r.id=a.run_id
          WHERE a.status='pending' AND r.created_at>=? AND (r.conversation_id=? OR r.conversation_id IN
            (SELECT id FROM conversations WHERE thread_of=?)))
        OR EXISTS (SELECT 1 FROM approvals a JOIN pi_dispatches d ON d.pi_message_id=a.message_id
          WHERE d.id=? AND a.status='pending' AND instr(a.tool_call_id, ?)=1)
        OR EXISTS (SELECT 1 FROM messages m WHERE ${topic} AND m.created_at>=?
          AND m.role='assistant'
          AND json_extract(m.usage,'$.executionPause.reason')='needs_user'
          AND json_extract(m.usage,'$.executionPause.answer') IS NULL
          AND NOT EXISTS (SELECT 1 FROM messages newer WHERE newer.conversation_id=m.conversation_id
            AND newer.role='user' AND newer.rowid>m.rowid))
        OR EXISTS (SELECT 1 FROM messages m WHERE ${topic} AND m.created_at>=?
          AND json_extract(m.usage,'$.groupPlan.status') IN ('pending','ready','modify')
          AND NOT EXISTS (SELECT 1 FROM group_workflow_runs w
            WHERE w.id=json_extract(m.usage,'$.groupPlan.id'))
          AND NOT (json_extract(m.usage,'$.groupPlan.status')='modify'
            AND EXISTS (SELECT 1 FROM messages newer WHERE newer.conversation_id=m.conversation_id
              AND newer.rowid>m.rowid
              AND json_extract(newer.usage,'$.groupPlan.cycleId')=
                json_extract(m.usage,'$.groupPlan.cycleId'))))`)
      .get(
        since,
        conversationId,
        conversationId,
        dispatchId,
        `dispatch-model:${dispatchId}:`,
        conversationId,
        conversationId,
        since,
        conversationId,
        conversationId,
        since,
      );
  }

  /** A plan belongs to the dispatched topic through its source message. */
  groupPlan(groupId: string, conversationId: string, since: string) {
    const row = this.db
      .prepare(`SELECT w.id,w.status FROM group_workflow_runs w JOIN messages m ON m.id=w.source_message_id
        WHERE w.group_id=? AND m.conversation_id=? AND w.created_at>=?
        ORDER BY w.created_at DESC, w.rowid DESC LIMIT 1`)
      .get(groupId, conversationId, since);
    return row ? { id: String(row.id), status: String(row.status) } : undefined;
  }

  /** The receiver's last finished reply in the topic since the hand-off (a short excerpt). */
  lastReply(conversationId: string, since: string, group: boolean, workflowId?: string): string {
    const conclusion = workflowId
      ? this.db
          .prepare(`SELECT content FROM messages WHERE conversation_id=? AND role='assistant'
            AND status='done' AND json_extract(usage,'$.groupPlanConclusion.workflowRunId')=?
            ORDER BY created_at DESC, rowid DESC LIMIT 1`)
          .get(conversationId, workflowId)
      : undefined;
    if (conclusion) return String(conclusion.content);
    const row = this.db
      .prepare(`SELECT content FROM messages WHERE (conversation_id=? OR (? AND conversation_id IN
        (SELECT id FROM conversations WHERE thread_of=?))) AND role='assistant'
        AND status='done' AND created_at>=? AND length(content)>0 AND (NOT ? OR run_id IS NOT NULL)
        ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get(conversationId, Number(group), conversationId, since, Number(group));
    return row ? String(row.content) : "";
  }

  /** Bots and groups with a run queued, running or waiting (busy), for the team list. */
  busy(): { bots: Set<string>; groups: Set<string> } {
    const rows = this.db
      .prepare(`SELECT DISTINCT bot_id AS botId, group_id AS groupId FROM runs
        WHERE status IN ('queued','running','waiting','stopping') LIMIT 500`)
      .all();
    return {
      bots: new Set(rows.map((row) => String(row.botId))),
      groups: new Set(rows.flatMap((row) => (row.groupId === null ? [] : [String(row.groupId)]))),
    };
  }

  /** Runs in the receiver's topic since the hand-off (a group plan spreads over several). */
  topicRuns(
    conversationId: string,
    since: string,
  ): { id: string; status: string; errorCode: string | null; messageId: string }[] {
    return this.db
      .prepare(`SELECT id,status,error_code AS errorCode,message_id AS messageId FROM runs
        WHERE (conversation_id=? OR conversation_id IN (
          SELECT id FROM conversations WHERE thread_of=?)) AND created_at>=?
        ORDER BY created_at DESC, rowid DESC LIMIT 200`)
      .all(conversationId, conversationId, since)
      .map((row) => ({
        id: String(row.id),
        status: String(row.status),
        errorCode: row.errorCode === null ? null : String(row.errorCode),
        messageId: String(row.messageId),
      }));
  }

  /** File names attached to the receiver's replies since the hand-off. */
  outputNames(conversationId: string, since: string): string[] {
    return this.db
      .prepare(`WITH replies AS (SELECT id FROM messages WHERE role='assistant' AND created_at>=?
          AND (conversation_id=? OR conversation_id IN (SELECT id FROM conversations WHERE thread_of=?)))
        SELECT a.name AS name FROM attachments a WHERE a.message_id IN (SELECT id FROM replies)
        UNION
        SELECT a.name FROM message_attachment_links l JOIN attachments a ON a.id=l.attachment_id
        WHERE l.message_id IN (SELECT id FROM replies)
        LIMIT 10`)
      .all(since, conversationId, conversationId)
      .map((row) => String(row.name));
  }
}
