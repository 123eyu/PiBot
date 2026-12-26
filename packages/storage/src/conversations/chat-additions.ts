import type { DatabaseSync } from "node:sqlite";
import { type ChatAddition, chatAddition, type Message } from "@pibot/protocol-base";
import { transaction } from "../database/database.ts";
import { MessagesRepo } from "../workspace/repositories.ts";

export class ChatAdditionsRepo {
  private readonly messages: MessagesRepo;
  constructor(private readonly db: DatabaseSync) {
    this.messages = new MessagesRepo(db);
  }
  get(requestId: string) {
    const message = this.messages.get(requestId);
    return message && chatAddition(message) ? message : undefined;
  }
  pending(runId: string) {
    return Number(
      this.db
        .prepare(`SELECT count(*) AS n FROM messages WHERE run_id=?
      AND json_extract(usage,'$.chatAddition.state') IN ('queued','received')`)
        .get(runId)?.n ?? 0,
    );
  }
  /** The person added something to the task under way and the model has not been given it yet. */
  steering(runId: string) {
    return !!this.db
      .prepare(`SELECT 1 FROM messages WHERE run_id=?
      AND json_extract(usage,'$.chatAddition.state')='queued'
      AND json_extract(usage,'$.chatAddition.mode')='steer' LIMIT 1`)
      .get(runId);
  }
  /**
   * What the person added to the task and the model was given, oldest first. Another Bot's input to
   * a task it handed out is stored the same way; only what was sent from a chat has a fingerprint.
   */
  said(runId: string): string[] {
    return this.db
      .prepare(`SELECT content FROM messages WHERE run_id=?
      AND json_extract(usage,'$.chatAddition.state') IN ('received','processed')
      AND json_extract(usage,'$.chatAddition.mode')='steer'
      AND json_extract(usage,'$.appendFingerprint') IS NOT NULL ORDER BY created_at, rowid LIMIT 64`)
      .all(runId)
      .map((row) => String(row.content));
  }
  /** Something the model was given on the way was said in conversation mode. */
  spoken(runId: string) {
    return !!this.db
      .prepare(`SELECT 1 FROM messages WHERE run_id=?
      AND json_extract(usage,'$.chatAddition.state') IN ('received','processed')
      AND json_extract(usage,'$.spoken')=1 LIMIT 1`)
      .get(runId);
  }
  /** Something the model was given on the way came from a paired phone. */
  fromPhone(runId: string) {
    return !!this.db
      .prepare(`SELECT 1 FROM messages WHERE run_id=?
      AND json_extract(usage,'$.chatAddition.state') IN ('received','processed')
      AND json_extract(usage,'$.fromPhone')=1 LIMIT 1`)
      .get(runId);
  }
  // A steer already stored at release cannot settle another utterance lost during that hold.
  lastRow() {
    return Number(this.db.prepare("SELECT max(rowid) AS n FROM messages").get()?.n ?? 0);
  }
  /** Something the person added to the task since then reached the model or is about to. */
  steeredSince(runId: string, since: number, after = 0) {
    return !!this.db
      .prepare(`SELECT 1 FROM messages WHERE run_id=? AND created_at>=? AND rowid>?
      AND json_extract(usage,'$.chatAddition.state') IN ('queued','received','processed')
      AND json_extract(usage,'$.chatAddition.mode')='steer'
      AND json_extract(usage,'$.appendFingerprint') IS NOT NULL LIMIT 1`)
      .get(runId, new Date(since).toISOString(), after);
  }
  hasApproval(runId: string) {
    return !!this.db
      .prepare("SELECT 1 FROM approvals WHERE run_id=? AND status='pending' LIMIT 1")
      .get(runId);
  }
  state(requestId: string, state: ChatAddition["state"]): Message | undefined {
    const message = this.get(requestId);
    if (!message) return;
    const addition = chatAddition(message) as ChatAddition;
    if (["processed", "interrupted", "unsent", "cancelled"].includes(addition.state))
      return message;
    const usage =
      message.usage && typeof message.usage === "object" && !Array.isArray(message.usage)
        ? message.usage
        : {};
    this.messages.update(message.id, { usage: { ...usage, chatAddition: { ...addition, state } } });
    return this.messages.get(message.id);
  }
  /** Records a new mode for a still-queued addition; anything else is returned unchanged. */
  mode(requestId: string, mode: ChatAddition["mode"]): Message | undefined {
    const message = this.get(requestId);
    if (!message) return;
    const addition = chatAddition(message) as ChatAddition;
    if (addition.state !== "queued") return message;
    const usage =
      message.usage && typeof message.usage === "object" && !Array.isArray(message.usage)
        ? message.usage
        : {};
    this.messages.update(message.id, { usage: { ...usage, chatAddition: { ...addition, mode } } });
    return this.messages.get(message.id);
  }
  /**
   * The model finished a reply after these additions entered its context: they are handled, even
   * though the run goes on. Until the run ended they read "delivered, not yet confirmed" under
   * a message whose answer was already on screen.
   */
  settle(runId: string): Message[] {
    return transaction(this.db, () => {
      const rows = this.db
        .prepare(`SELECT id FROM messages WHERE run_id=?
        AND json_extract(usage,'$.chatAddition.state')='received' LIMIT 16`)
        .all(runId);
      return rows.flatMap((row) => {
        const updated = this.state(String(row.id), "processed");
        return updated ? [updated] : [];
      });
    });
  }
  finish(runId: string, completed: boolean): Message[] {
    return transaction(this.db, () => {
      const rows = this.db
        .prepare(`SELECT id FROM messages WHERE run_id=?
        AND json_extract(usage,'$.chatAddition.state') IN ('queued','received') LIMIT 16`)
        .all(runId);
      return rows.flatMap((row) => {
        const message = this.get(String(row.id));
        if (!message) return [];
        const was = chatAddition(message)?.state;
        // Never taken into the run: the model did not see it, so the user can simply send it again.
        const state =
          was === "queued"
            ? "unsent"
            : completed && was === "received"
              ? "processed"
              : "interrupted";
        const updated = this.state(message.id, state);
        return updated ? [updated] : [];
      });
    });
  }
  recover() {
    // Neither an admitted queue nor an uncertain JSONL boundary can be replayed after a crash.
    transaction(this.db, () => {
      this.db
        .prepare(`UPDATE messages SET usage=json_set(usage,'$.chatAddition.state','interrupted'), updated_at=?
        WHERE json_extract(usage,'$.chatAddition.state') IN ('queued','received')`)
        .run(new Date().toISOString());
      this.db
        .prepare(`UPDATE messages SET status='aborted',error_code='aborted',updated_at=?
        WHERE status='streaming' AND json_extract(usage,'$.chatSegment')=1`)
        .run(new Date().toISOString());
    });
  }
}
