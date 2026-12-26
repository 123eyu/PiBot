import type { DatabaseSync } from "node:sqlite";
import {
  ApprovalSchema,
  computerCardText,
  isSimpleIslandApproval,
  type LiveActivityItem,
  LiveActivityItemSchema,
  type LiveIslandApproval,
  type LiveIslandHandoff,
  LiveIslandHandoffSchema,
  type NowRunning,
  type NowUpcoming,
  narrowestComputerAnswer,
  type UiNavigation,
} from "@pibot/protocol-base";
import { handoffExtra } from "../conversations/chat-notices.ts";

const MAX_ITEMS = 20;
const MAX_TITLE = 200;

// The avatar image lives in settings (see BotsRepo); everything else is a bots column.
const BOT = `b.name AS botName,b.avatar_shape AS shape,b.avatar_color AS color,b.avatar_eyes AS eyes,
  (SELECT value FROM settings WHERE key='avatar:bot:' || b.id) AS image`;
const PLACE = `COALESCE(source.kind,c.kind) AS placeKind,
  COALESCE(source.group_id,c.group_id) AS placeGroupId,c.bot_id AS placeBotId,c.routine_id AS routineId`;
const GROUP_CHILD = `LEFT JOIN task_instances child ON child.id=c.internal_task_id AND child.run_id=r.id
  AND child.archived_at IS NULL AND child.deleted_at IS NULL
  LEFT JOIN conversations source ON source.id=child.source_conversation_id AND source.archived_at IS NULL
  AND source.kind IN ('group','thread') AND source.group_id=json_extract(child.authority_json,'$.source.groupId')`;
const RUNNER = `LEFT JOIN remote_devices d ON d.id=r.runner_device_id
  AND d.kind='runner' AND d.revoked_at IS NULL`;

// The IN list repeats the runs_unfinished partial-index predicate so SQLite uses it (as
// RunsRepo.activeCount does); queued runs have not started any work yet.
const RUN_LABELS = `
  COALESCE(child.title,(SELECT t.title FROM group_tasks t WHERE t.id=r.task_id)) AS taskTitle,
  (SELECT ro.name FROM routine_runs rr JOIN routines ro ON ro.id=rr.routine_id WHERE rr.run_id=r.id) AS routineName,
  (SELECT e.plan_json FROM execution_todo e WHERE e.bot_id=r.bot_id AND e.conversation_id=r.conversation_id) AS plan`;
const RUN_SOURCE = `
  FROM runs r JOIN bots b ON b.id=r.bot_id AND b.archived_at IS NULL
  LEFT JOIN conversations c ON c.id=r.conversation_id
  ${GROUP_CHILD}
  ${RUNNER}
  WHERE r.status IN ('queued','running','waiting')
  AND (c.id IS NULL OR (c.archived_at IS NULL
    AND (c.internal_task_id IS NULL OR (source.id IS NOT NULL AND child.status IN ('running','stopping')))))
`;
const ISLAND_RUNS = `SELECT r.id AS runId,r.bot_id AS botId,COALESCE(source.id,r.conversation_id) AS conversationId,
  COALESCE(source.group_id,r.group_id) AS groupId,source.id IS NOT NULL AS groupChild,
  r.kind,COALESCE(r.started_at,r.created_at) AS startedAt,${BOT},${PLACE},d.name AS runnerName,${RUN_LABELS},
  (SELECT rr.trigger_message_id FROM routine_runs rr WHERE rr.run_id=r.id) AS routineMessageId
  ${RUN_SOURCE} AND r.status != 'queued' ORDER BY startedAt,r.id LIMIT 100`;
const NOW_RUNS = `SELECT r.id AS runId,r.kind,COALESCE(source.group_id,r.group_id) AS groupId,
  c.routine_id AS routineId,b.name AS botName,b.kind AS botKind,r.runner_device_id AS runnerId,
  d.name AS runnerName,COALESCE(r.started_at,r.created_at) AS startedAt,${RUN_LABELS}
  ${RUN_SOURCE} AND r.status='running'
  AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.run_id=r.id AND a.status='pending')
  ORDER BY startedAt DESC,r.id LIMIT ?`;

const QUEUED_GROUP_WORK = `SELECT * FROM (
  SELECT r.id, r.created_at AS queuedAt, COALESCE(t.title,g.name) AS title
  FROM runs r JOIN groups g ON g.id=r.group_id AND g.archived_at IS NULL
  JOIN bots b ON b.id=r.bot_id AND b.archived_at IS NULL
  LEFT JOIN conversations c ON c.id=r.conversation_id
  LEFT JOIN group_tasks t ON t.id=r.task_id
  WHERE r.status IN ('queued','running','waiting') AND r.status='queued' AND c.archived_at IS NULL
  UNION ALL
  SELECT w.id || ':' || s.step_id, s.updated_at, COALESCE(t.title,
    (SELECT json_extract(d.value,'$.title') FROM json_each(w.workflow_json,'$.contract.steps') d
      WHERE json_extract(d.value,'$.id')=s.step_id LIMIT 1), g.name)
  FROM group_workflow_runs w JOIN group_workflow_steps s ON s.workflow_run_id=w.id
  JOIN groups g ON g.id=w.group_id AND g.archived_at IS NULL
  JOIN bots b ON b.id=s.owner_bot_id AND b.archived_at IS NULL
  LEFT JOIN group_tasks t ON t.id=s.task_id
  WHERE w.status='running' AND s.status IN ('ready','waiting') AND s.decision_message_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.id=s.execution_run_id AND r.status IN ('queued','running'))
  AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.task_id=s.task_id AND r.status IN ('queued','running'))
) ORDER BY queuedAt,id LIMIT ?`;

const APPROVALS = `SELECT a.id,a.bot_id AS botId,a.run_id AS runId,a.message_id AS messageId,a.created_at AS startedAt,
  a.expires_at AS expiresAt,a.request AS requestJson,
  COALESCE(source.id,a.conversation_id,r.conversation_id) AS conversationId,${BOT},${PLACE},d.name AS runnerName,
  json_extract(a.request,'$.title') AS title,
  json_extract(a.request,'$.localized.zh.title') AS titleZh,
  json_extract(a.request,'$.localized.en.title') AS titleEn
  FROM approvals a JOIN bots b ON b.id=a.bot_id AND b.archived_at IS NULL
  LEFT JOIN runs r ON r.id=a.run_id
  LEFT JOIN conversations c ON c.id=COALESCE(a.conversation_id,r.conversation_id)
  ${GROUP_CHILD}
  ${RUNNER}
  WHERE a.status='pending' ORDER BY a.created_at,a.id LIMIT ${MAX_ITEMS}`;

const HANDOFFS = `SELECT n.id,n.bot_id AS botId,n.conversation_id AS conversationId,n.created_at AS startedAt,
  n.detail AS detailJson,n.extra AS extraJson,${BOT},${PLACE}
  FROM chat_notices n JOIN bots b ON b.id=n.bot_id AND b.archived_at IS NULL
  LEFT JOIN conversations c ON c.id=n.conversation_id
  LEFT JOIN task_instances child ON child.id=c.internal_task_id
    AND child.archived_at IS NULL AND child.deleted_at IS NULL
  LEFT JOIN conversations source ON source.id=child.source_conversation_id AND source.archived_at IS NULL
    AND source.kind IN ('group','thread') AND source.group_id=json_extract(child.authority_json,'$.source.groupId')
  WHERE n.kind='computer_handoff' AND json_extract(n.detail,'$.status')='pending'
  ORDER BY n.created_at,n.id LIMIT ${MAX_ITEMS}`;

type Row = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : null);
/** One line, bounded; the island never shows more than a short title. */
function short(value: unknown, limit = MAX_TITLE): string | null {
  const line = text(value)?.replace(/\s+/gu, " ").trim();
  if (!line) return null;
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/**
 * Extracts Live Island card metadata for a pending approval.
 * Simple normal-risk confirmations get direct Allow/Deny (`approval` / `draft` / `calendar`).
 * High-risk, outside-sandbox, or multi-choice approvals get `kind: "review"` so the island still
 * drops down a visible alert card that opens the full approval in the main window (never Allow).
 */
function islandApprovalOf(row: Row): LiveIslandApproval | undefined {
  const raw = text(row.requestJson);
  const expiresAt = text(row.expiresAt);
  if (!raw || !expiresAt) return undefined;
  try {
    const parsed = ApprovalSchema.safeParse({
      ...(JSON.parse(raw) as Record<string, unknown>),
      id: String(row.id),
      botId: String(row.botId),
      runId: String(row.runId),
      messageId: String(row.messageId),
      status: "pending",
      remembered: false,
      createdAt: String(row.startedAt),
      resolvedAt: null,
      expiresAt,
    });
    if (!parsed.success) return undefined;
    const approval = parsed.data;
    const simple = isSimpleIslandApproval(approval);
    if (simple && approval.draft) {
      const targetLine = short(
        [approval.draft.connectorName, approval.draft.target].filter(Boolean).join(" · "),
        240,
      );
      return {
        approvalId: approval.id,
        kind: approval.draft.operation === "calendar_create" ? "calendar" : "draft",
        ...(targetLine ? { summary: targetLine } : {}),
        reviewedDigest: approval.draft.contentDigest,
        expiresAt,
      };
    }
    const full = simple ? computerCardText(approval) : undefined;
    const access = full && narrowestComputerAnswer(approval);
    const leadZh = short(
      approval.localized?.zh.lead ?? approval.localized?.zh.facts[0]?.value,
      240,
    );
    const leadEn = short(
      approval.localized?.en.lead ?? approval.localized?.en.facts[0]?.value,
      240,
    );
    const fallback = short(approval.facts[0]?.value, 240);
    const highRisk =
      !simple &&
      (approval.risk !== "normal" ||
        approval.isolation.reason === "outside_sandbox" ||
        approval.isolation.windowsYoloConsent === true ||
        Boolean(approval.secretUses?.length) ||
        Boolean(approval.login) ||
        approval.category === "settings_change");
    return {
      approvalId: approval.id,
      kind: simple ? "approval" : "review",
      ...(highRisk ? { highRisk: true } : {}),
      ...(full ? { full } : {}),
      ...(access ? { computerApps: access.apps } : {}),
      ...(leadZh && leadEn
        ? { localizedSummary: { zh: leadZh, en: leadEn } }
        : fallback
          ? { summary: fallback }
          : {}),
      expiresAt,
    };
  } catch {
    // Unparseable request falls back to opening the full card in chat.
    return undefined;
  }
}

function islandHandoffOf(row: Row): { handoff: LiveIslandHandoff; runId: string } | undefined {
  const raw = text(row.detailJson);
  if (!raw) return undefined;
  try {
    const detail = { ...JSON.parse(raw), ...handoffExtra(row.extraJson) } as {
      runId?: unknown;
      message?: unknown;
      app?: { name?: unknown };
      platform?: unknown;
      expiresAt?: unknown;
      status?: unknown;
      ask?: unknown;
    };
    if (detail.status !== "pending") return undefined;
    const ask = LiveIslandHandoffSchema.shape.ask.safeParse(detail.ask);
    const appName = short(detail.app?.name, 200);
    const expiresAt = text(detail.expiresAt);
    const runId = text(detail.runId);
    if (!appName || !expiresAt || !runId) return undefined;
    return {
      runId,
      handoff: {
        id: String(row.id),
        message: detail.message as LiveIslandHandoff["message"],
        appName,
        platform: detail.platform as LiveIslandHandoff["platform"],
        expiresAt,
        ...(ask.success && ask.data ? { ask: ask.data } : {}),
      },
    };
  } catch {
    return undefined;
  }
}

/** The plan step in progress and its goal, as shown in the conversation. */
function planLabels(plan: unknown) {
  const raw = text(plan);
  if (!raw) return undefined;
  try {
    const body = JSON.parse(raw) as {
      goal?: unknown;
      items?: { title?: unknown; status?: unknown }[];
    };
    const step = Array.isArray(body.items)
      ? body.items.find((item) => item?.status === "in_progress")
      : undefined;
    return { step: short(step?.title), goal: short(body.goal) };
  } catch {
    // An unreadable plan only costs the projection its labels.
    return undefined;
  }
}
function planTitle(plan: unknown) {
  const labels = planLabels(plan);
  return labels?.step ?? labels?.goal ?? null;
}

function avatar(row: Row) {
  let image: string | null = null;
  try {
    image = row.image == null ? null : (JSON.parse(String(row.image)) as string);
  } catch {
    // An unreadable stored image falls back to the drawn avatar, as in the Bot list.
    image = null;
  }
  return {
    shape: String(row.shape),
    color: String(row.color),
    eyes: String(row.eyes),
    image,
  };
}

/** Where a click goes: the DM topic, the group (task thread), or a safe page. */
function target(row: Row, botId: string, messageId?: string): UiNavigation {
  const conversationId = text(row.conversationId);
  const groupId = text(row.placeGroupId);
  if (conversationId && row.placeKind === "dm" && row.placeBotId === botId)
    return {
      botId,
      tab: "topics",
      conversationId,
      ...(messageId ? { messageId } : {}),
    };
  if (conversationId && groupId && row.placeKind === "thread")
    return { view: "group", groupId, threadId: conversationId };
  if (groupId) return { view: "group", groupId, ...(messageId ? { messageId } : {}) };
  return messageId ? { view: "inbox" } : { view: "new-chat", botId };
}

/**
 * Busy Bots for the live island, read from committed run and approval state: running or waiting
 * runs (direct chats, group steps, routines) and pending approval cards. The brain supplies
 * transient step labels. The query never selects message text, tool input or file contents.
 */
export class LiveActivityRepo {
  constructor(private readonly db: DatabaseSync) {}

  running(
    limit: number,
    stepForRun: (id: string) => Pick<LiveActivityItem, "step" | "replying"> | undefined,
    redact: (text: string) => string,
  ): NowRunning[] {
    return this.db
      .prepare(NOW_RUNS)
      .all(limit)
      .map((row) => {
        const id = String(row.runId);
        const progress = stepForRun(id);
        const tool = progress?.step?.split(":", 1)[0];
        const routine = row.kind === "routine" || row.routineId != null;
        const plan = planLabels(row.plan);
        const title = short(row.routineName) ?? short(row.taskTitle) ?? plan?.goal ?? null;
        const step = plan?.step && plan.step !== title ? short(redact(plan.step)) : null;
        return {
          id,
          kind: routine
            ? "routine"
            : row.botKind === "agent"
              ? "agent"
              : row.groupId
                ? "group"
                : "chat",
          botName: short(redact(String(row.botName))) ?? id,
          startedAt: String(row.startedAt),
          title: title ? short(redact(title)) : null,
          ...(step ? { step } : {}),
          ...(tool ? { tool } : {}),
          ...(progress?.replying ? { replying: true } : {}),
          runner: row.runnerId ? { name: short(redact(String(row.runnerName ?? ""))) } : null,
        };
      });
  }

  queuedGroups(limit: number, redact: (text: string) => string): NowUpcoming[] {
    return this.db
      .prepare(QUEUED_GROUP_WORK)
      .all(limit)
      .map((row) => ({
        id: String(row.id),
        kind: "group",
        title: short(redact(String(row.title ?? ""))),
        at: null,
      }));
  }

  list(
    stepForRun?: (
      runId: string,
    ) => Pick<LiveActivityItem, "step" | "replying" | "slow"> | undefined,
  ) {
    const items: LiveActivityItem[] = [];
    const waitingRuns = new Set<string>();
    const waitingPlaces = new Set<string>();
    for (const row of this.db.prepare(APPROVALS).all()) {
      const botId = String(row.botId);
      const zh = short(row.titleZh);
      const en = short(row.titleEn);
      const runnerName = short(row.runnerName);
      const islandApproval = islandApprovalOf(row);
      const parsed = LiveActivityItemSchema.safeParse({
        key: `approval:${String(row.id)}`,
        botId,
        botName: short(row.botName) ?? botId,
        ...(runnerName ? { runnerName } : {}),
        avatar: avatar(row),
        kind: "waiting",
        title: short(row.title),
        ...(zh && en ? { localizedTitle: { zh, en } } : {}),
        ...(islandApproval ? { islandApproval } : {}),
        startedAt: row.startedAt,
        target: target(row, botId, String(row.messageId)),
      });
      if (!parsed.success) continue;
      items.push(parsed.data);
      waitingRuns.add(String(row.runId));
      if (row.conversationId) waitingPlaces.add(`${botId}:${String(row.conversationId)}`);
    }
    for (const row of this.db.prepare(HANDOFFS).all()) {
      if (items.length >= MAX_ITEMS) break;
      const botId = String(row.botId);
      const parsedHandoff = islandHandoffOf(row);
      if (!parsedHandoff) continue;
      const parsed = LiveActivityItemSchema.safeParse({
        key: `handoff:${String(row.id)}`,
        botId,
        botName: short(row.botName) ?? botId,
        avatar: avatar(row),
        kind: "waiting",
        title: parsedHandoff.handoff.appName,
        islandHandoff: parsedHandoff.handoff,
        startedAt: row.startedAt,
        target: target(row, botId),
      });
      if (!parsed.success) continue;
      items.push(parsed.data);
      waitingRuns.add(parsedHandoff.runId);
      if (row.conversationId) waitingPlaces.add(`${botId}:${String(row.conversationId)}`);
    }
    const byPlace = new Map<string, Row>();
    for (const row of this.db.prepare(ISLAND_RUNS).all()) {
      const place = `${String(row.botId)}:${String(row.conversationId)}`;
      const current = byPlace.get(place);
      // A group child returns to its public task thread. Show its active work before the
      // owning turn's waiting state, without counting the same Bot twice in that thread.
      if (!current || (row.groupChild === 1 && current.groupChild !== 1)) byPlace.set(place, row);
    }
    for (const [place, row] of byPlace) {
      if (items.length >= MAX_ITEMS) break;
      const botId = String(row.botId);
      if (waitingRuns.has(String(row.runId)) || waitingPlaces.has(place)) continue;
      const routine = row.kind === "routine" || row.routineId != null;
      const group = !routine && row.groupId != null;
      const runnerName = short(row.runnerName);
      const parsed = LiveActivityItemSchema.safeParse({
        key: `run:${place}`,
        runId: String(row.runId),
        botId,
        botName: short(row.botName) ?? botId,
        ...(runnerName ? { runnerName } : {}),
        avatar: avatar(row),
        kind: routine ? "routine" : group ? "group" : "chat",
        ...stepForRun?.(String(row.runId)),
        title: routine
          ? short(row.routineName)
          : group
            ? (short(row.taskTitle) ?? planTitle(row.plan))
            : planTitle(row.plan),
        startedAt: row.startedAt,
        target: target(row, botId, text(row.routineMessageId) ?? undefined),
      });
      if (parsed.success) items.push(parsed.data);
    }
    return items;
  }
}
