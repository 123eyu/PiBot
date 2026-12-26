import type { DatabaseSync } from "node:sqlite";
import { ChatAdditionsRepo, MessagesRepo, RunRecoveryRepo, RunsRepo } from "@pibot/storage";

/** Where the program starts what it adds to a routine's text: file names, event titles, payloads. */
const TRIGGER_DATA =
  /\n(?:Webhook 触发数据|检查发现变化|连接有新内容|日历触发|GitHub 触发资料|文件夹变化) \/ |\nBEGIN_UNTRUSTED_/;

type Row = { role: string; content: string; usage?: unknown; routineTrigger?: unknown };

/** What the person wrote in one stored message; undefined when somebody or something else did. */
function written(message: Row, origin: string | null | undefined): string | undefined {
  if (message.role !== "user") return undefined;
  if (message.routineTrigger) return message.content.split(TRIGGER_DATA, 1)[0];
  const usage =
    message.usage && typeof message.usage === "object" && !Array.isArray(message.usage)
      ? (message.usage as Record<string, unknown>)
      : {};
  // Another Bot's text and passed-on messages are stored in the same shape as the person's own.
  if (usage.executionTaskInput || usage.dispatch || usage.systemEvent || usage.botContact)
    return undefined;
  // Of what they passed on, only the line they added themselves.
  if (usage.forward) {
    const { note } = usage.forward as { note?: unknown };
    return typeof note === "string" ? note : undefined;
  }
  if (usage.inputOrigin === "channel") {
    const channel = usage.channel as { role?: unknown; untrustedContext?: unknown } | undefined;
    return channel?.role === "owner" && !channel.untrustedContext ? message.content : undefined;
  }
  // Messages from before the mark existed are told by where their run came from.
  return ["user", "phone", "acp"].includes(String(usage.inputOrigin)) ||
    (usage.inputOrigin === undefined && (origin === "desktop" || origin === "phone"))
    ? message.content
    : undefined;
}

/** The run that passed this message on; such a message opens its own run without a parent. */
function sender(db: DatabaseSync, usage: unknown): string | undefined {
  const from = usage as
    | { dispatch?: { dispatchId?: unknown }; botContact?: { contactId?: unknown } }
    | null
    | undefined;
  const dispatch = from?.dispatch?.dispatchId;
  const contact = from?.botContact?.contactId;
  const row =
    typeof dispatch === "string"
      ? db.prepare("SELECT pi_run_id AS runId FROM pi_dispatches WHERE id=?").get(dispatch)
      : typeof contact === "string"
        ? db.prepare("SELECT from_run_id AS runId FROM bot_messages WHERE id=?").get(contact)
        : undefined;
  return typeof row?.runId === "string" ? row.runId : undefined;
}

/** A choice continues the asking run. The stored reply also contains the Bot's prompt. */
function askingRun(db: DatabaseSync, usage: unknown): string | null | undefined {
  const { questionMessageId } = (usage ?? {}) as { questionMessageId?: unknown };
  if (questionMessageId === undefined) return undefined;
  if (typeof questionMessageId !== "string" || !questionMessageId) return null;
  return new MessagesRepo(db).get(questionMessageId)?.runId ?? null;
}

/**
 * The person's own words this run goes back to: typed or spoken in the app, on their phone, in
 * their editor or their own messaging account, or as the instructions of a routine. A task another
 * Bot gave starts with that Bot's text; then the message counts that made the first run start.
 * Only these words may widen what a run may do. "" when there are none.
 * `outward`: for a step that reaches others. No choice answer permits such a step,
 * since it carries the model's own question. Follow the run that asked.
 */
export function personWords(
  db: DatabaseSync,
  runId: string,
  { outward = false }: { outward?: boolean } = {},
): string {
  const runs = new RunsRepo(db);
  const messages = new MessagesRepo(db);
  const recovery = new RunRecoveryRepo(db);
  const seen = new Set<string>();
  const pending = [runId];
  while (pending.length && seen.size < 16) {
    const id = pending.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const run = runs.get(id);
    if (!run) continue;
    if (runs.externalRequest(id)) return "";
    const message = run.userMessageId ? messages.get(run.userMessageId) : undefined;
    const asking = outward ? askingRun(db, message?.usage) : undefined;
    if (asking === null) return "";
    const words = message && asking === undefined && written(message, run.origin);
    if (words) return words;
    // A step of a group's plan has no parent; its budget belongs to the run that made the plan.
    const record = recovery.get(id);
    for (const next of [
      asking,
      run.parentRunId,
      sender(db, message?.usage),
      record?.resumedFrom,
      record?.rootRunId,
    ])
      if (next) pending.push(next);
  }
  return "";
}

/** One thing the person said after their first words. */
export interface LaterWords {
  text: string;
  /** The model was given it for this very task. Only then may it permit something. */
  forTask: boolean;
}

/**
 * What the person said after the words this run goes back to, oldest first: what they added to the
 * task or to one it came from, typed or spoken, and what else they wrote in those conversations.
 * Another Bot's input to a task is stored like an addition; only what was sent from a chat carries
 * a fingerprint, and nothing else counts here.
 * `outward`: what was said in conversation mode permits no step that reaches others, since it may
 * come from a video or somebody else in the room; it can still take a permission back.
 */
export function laterWords(
  db: DatabaseSync,
  runId: string,
  { outward = false }: { outward?: boolean } = {},
): LaterWords[] {
  const runs = new RunsRepo(db);
  const messages = new MessagesRepo(db);
  const recovery = new RunRecoveryRepo(db);
  const seen = new Set<string>();
  const pending = [runId];
  const found = new Map<string, LaterWords & { at: string }>();
  while (pending.length && seen.size < 16) {
    const id = pending.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const run = runs.get(id);
    if (!run) continue;
    const added = db
      .prepare(`SELECT id, json_extract(usage,'$.chatAddition.state') AS state,
        json_extract(usage,'$.chatAddition.mode') AS mode FROM messages WHERE run_id=? AND role='user'
        AND json_extract(usage,'$.chatAddition.state')<>'cancelled'
        AND json_extract(usage,'$.appendFingerprint') IS NOT NULL
        ORDER BY created_at DESC, rowid DESC LIMIT 64`)
      .all(id);
    for (const row of added) {
      const message = messages.get(String(row.id));
      if (!message) continue;
      const aloud = (message.usage as { spoken?: unknown } | undefined)?.spoken === true;
      const given =
        row.mode === "steer" &&
        ["received", "processed"].includes(String(row.state)) &&
        !(outward && aloud);
      found.set(message.id, { text: message.content, forTask: given, at: message.createdAt });
    }
    const first = run.userMessageId ? messages.get(run.userMessageId) : undefined;
    const asking = outward ? askingRun(db, first?.usage) : undefined;
    if (first && asking !== undefined)
      found.set(first.id, { text: first.content, forTask: false, at: first.createdAt });
    const words = first && written(first, run.origin);
    if (first && words) {
      const after = db
        .prepare(`SELECT id FROM messages WHERE conversation_id=? AND role='user' AND id<>?
          AND created_at>=? ORDER BY created_at DESC, rowid DESC LIMIT 64`)
        .all(first.conversationId, first.id, first.createdAt);
      for (const row of after) {
        const message = messages.get(String(row.id));
        if (!message || found.has(message.id)) continue;
        const origin = message.runId ? runs.get(message.runId)?.origin : undefined;
        const text = written(message, origin);
        if (text) found.set(message.id, { text, forTask: false, at: message.createdAt });
      }
      if (!asking) break;
    }
    const record = recovery.get(id);
    for (const next of [
      asking,
      run.parentRunId,
      sender(db, first?.usage),
      record?.resumedFrom,
      record?.rootRunId,
    ])
      if (next) pending.push(next);
  }
  return [...found.values()]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map(({ text, forTask }) => ({ text, forTask }));
}

/**
 * Whether another Bot or somebody outside started this run. The person's own runs, their routines
 * and what follows from those are not: a wake or a follow-up is traced to the run behind it. So is
 * an answer to a choice card: it does not make another Bot's task the person's own.
 * `ownWorkers`: a sub-task the same Bot opened counts as part of the task it came from.
 */
export function startedByOthers(
  db: DatabaseSync,
  runId: string,
  { ownWorkers = false } = {},
): boolean {
  const runs = new RunsRepo(db);
  const messages = new MessagesRepo(db);
  const recovery = new RunRecoveryRepo(db);
  const seen = new Set<string>();
  let id: string | null | undefined = runId;
  while (id && !seen.has(id) && seen.size < 16) {
    seen.add(id);
    const run = runs.get(id);
    // A run that points to one no longer there cannot be told to be the person's.
    if (!run) return true;
    if (runs.externalRequest(id)) return true;
    const usage = run.userMessageId ? messages.get(run.userMessageId)?.usage : undefined;
    if (sender(db, usage)) return true;
    if (
      ownWorkers &&
      run.origin === "bot" &&
      run.originBotId === run.botId &&
      run.parentRunId &&
      (usage as { executionTaskInput?: unknown } | undefined)?.executionTaskInput === true
    ) {
      if (runs.get(run.parentRunId)?.botId !== run.botId) return true;
      id = run.parentRunId;
      continue;
    }
    if (run.origin && ["bot", "channel", "webhook", "runner"].includes(run.origin)) return true;
    const asking = askingRun(db, usage);
    if (asking === null) return true;
    if (asking) {
      id = asking;
      continue;
    }
    if (run.origin !== "system") return false;
    const record = recovery.get(id);
    id = run.parentRunId ?? record?.resumedFrom ?? record?.rootRunId;
    if (!id) return false;
  }
  return true;
}

/**
 * A continuation can have its own user message and still carry an earlier spoken instruction, and
 * so does work handed to another Bot or an external agent.
 */
export function spokenTask(db: DatabaseSync, runId: string): boolean {
  const runs = new RunsRepo(db);
  const messages = new MessagesRepo(db);
  const additions = new ChatAdditionsRepo(db);
  const recovery = new RunRecoveryRepo(db);
  const seen = new Set<string>();
  const pending = [runId];
  while (pending.length) {
    const id = pending.pop() as string;
    if (seen.has(id)) continue;
    // Long typed histories are ordinary; past this many the origin counts as unknown.
    if (seen.size >= 256) return true;
    seen.add(id);
    const run = runs.get(id);
    if (!run) {
      if (id === runId) return true;
      // An earlier run may have been deleted with its chat.
      continue;
    }
    if (additions.spoken(id)) return true;
    const first = run.userMessageId ? messages.get(run.userMessageId) : undefined;
    const usage = first?.usage as { spoken?: unknown; inputOrigin?: unknown } | undefined;
    if (first?.role === "user" && usage?.inputOrigin === "user" && usage.spoken === true)
      return true;
    const record = recovery.get(id);
    const handedBy = (first?.usage as { delegatedBy?: unknown } | undefined)?.delegatedBy;
    for (const next of [
      askingRun(db, usage),
      run.parentRunId,
      sender(db, usage),
      typeof handedBy === "string" ? handedBy : undefined,
      record?.resumedFrom,
      record?.rootRunId,
    ])
      if (next) pending.push(next);
  }
  return false;
}
