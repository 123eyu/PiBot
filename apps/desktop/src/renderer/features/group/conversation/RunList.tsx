import type { ChatPeer } from "@pibot/client-core";
import type { GroupTask, Message } from "@pibot/protocol";
import { BotAvatar, botAvatarLook, useT, waitRpc } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { GroupSnapshot, PublicRun } from "../data.ts";
import styles from "../group.module.css";
import { ExecutionTaskTree } from "../tasks/ExecutionTaskTree.tsx";
import { groupTaskIsChild } from "../tasks/group-task-tree.ts";
import { TaskRecovery } from "../tasks/TaskRecovery.tsx";
import { TaskStatus } from "../tasks/TaskStatus.tsx";
import type { GroupExecutionTask } from "../tasks/use-group-execution-tasks.ts";

export function GroupRunStop({
  peer,
  run,
  name,
  bot,
  refresh,
  task,
  showLabel = true,
  siblings = [],
}: {
  peer: ChatPeer;
  run: PublicRun;
  name: string;
  /** G-main: the replying pill takes this member's colour. */
  bot?: GroupSnapshot["bots"][number];
  refresh(): Promise<void>;
  task: boolean;
  showLabel?: boolean;
  /** Other runs of the same task (a queued wake): stopping the card must not let them restart it. */
  siblings?: PublicRun[];
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const lifetime = useRef(new AbortController());
  const locked = useRef(false);
  useEffect(() => {
    lifetime.current = new AbortController();
    return () => lifetime.current.abort();
  }, []);
  const stop = async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(12_000)]);
    try {
      await Promise.all(
        [run, ...siblings].map((target) =>
          waitRpc(() => peer.call("chat.abort", { runId: target.id }, { signal }), signal),
        ),
      );
    } catch {
      if (!lifetime.current.signal.aborted) setError(true);
    } finally {
      if (!lifetime.current.signal.aborted) {
        setBusy(false);
        await refresh();
      }
      locked.current = false;
    }
  };
  const color = bot ? botAvatarLook(bot).color : undefined;
  return (
    <div
      className={styles.run}
      style={
        color
          ? ({
              "--chat-c": `var(--avatar-${color})`,
              "--chat-ink": `var(--ink-${color})`,
            } as CSSProperties)
          : undefined
      }
    >
      {showLabel && (
        <span>
          {t(
            run.status === "queued"
              ? "group.runQueued"
              : task
                ? "group.runTask"
                : "group.runRunning",
            { name },
          )}
        </span>
      )}
      <Button variant="ghost" className={styles.stopRun} loading={busy} onClick={() => void stop()}>
        <Icon name="stop" size={12} />
        {t("group.stopRun", { name })}
      </Button>
      {error && (
        <span role="alert" className={styles.error}>
          {t("group.stopFailed")}
        </span>
      )}
    </div>
  );
}
export function GroupRuns({
  peer,
  data,
  conversationId,
  refresh,
  messages,
  openTask,
  openApproval,
  pendingByRun,
  executionTasks = [],
}: {
  peer: ChatPeer;
  data: GroupSnapshot;
  conversationId: string;
  refresh(): Promise<void>;
  messages: Message[];
  openTask?(threadId: string): void;
  openApproval(id: string): void;
  pendingByRun: ReadonlyMap<string, string>;
  executionTasks?: readonly GroupExecutionTask[];
}) {
  const t = useT();
  const main = conversationId === data.group?.conversationId;
  const visible = new Set(messages.map((message) => message.runId));
  const tasks = new Map(data.tasks.map((task) => [task.id, task]));
  const bots = new Map(data.bots.map((bot) => [bot.id, bot]));
  const active = data.runs.filter(
    (run) =>
      (main || run.conversationId === conversationId) &&
      (run.status === "queued" || run.status === "running" || run.status === "waiting") &&
      !visible.has(run.id),
  );
  const runRank = { running: 3, waiting: 2, queued: 1, done: 0, error: 0, aborted: 0 };
  // A parked turn and its queued wake belong to the same task.
  const taskRuns = new Map<string, PublicRun[]>();
  const otherRuns: PublicRun[] = [];
  for (const run of active) {
    if (!run.taskId || run.conversationId === data.group?.conversationId) {
      if (run.status !== "waiting") otherRuns.push(run);
      continue;
    }
    const siblings = taskRuns.get(run.taskId) ?? [];
    siblings.push(run);
    taskRuns.set(run.taskId, siblings);
  }
  const activeChildren = new Map<string, GroupExecutionTask[]>();
  const standalone: GroupExecutionTask[] = [];
  for (const child of executionTasks) {
    if (!["queued", "running", "stopping"].includes(child.status)) continue;
    if (!main && child.conversationId !== conversationId) continue;
    const parent = child.groupTaskId ? tasks.get(child.groupTaskId) : undefined;
    if (parent?.status !== "open") {
      standalone.push(child);
      continue;
    }
    const children = activeChildren.get(parent.id) ?? [];
    children.push(child);
    activeChildren.set(parent.id, children);
  }
  const cardIds = new Set(taskRuns.keys());
  for (const task of tasks.values()) {
    if ((!main && task.threadConversationId !== conversationId) || task.status !== "open") continue;
    const activity = task.activity;
    if (
      activeChildren.has(task.id) ||
      activity?.waitingForChildren ||
      activity?.waitingForBackground ||
      activity?.waitingForTasks ||
      activity?.waitingForBotId ||
      activity?.waitingForUser
    )
      cardIds.add(task.id);
  }
  const card = (taskId: string, task: GroupTask | undefined) => {
    const runs = taskRuns.get(taskId) ?? [];
    const run = runs.reduce<PublicRun | undefined>(
      (best, next) => (!best || runRank[next.status] > runRank[best.status] ? next : best),
      undefined,
    );
    const bot = bots.get(task?.assigneeBotId ?? run?.botId ?? "");
    const name = bot?.name ?? t("group.member");
    const approval = runs.map((entry) => pendingByRun.get(entry.id)).find(Boolean);
    const threadId = task?.threadConversationId ?? run?.conversationId;
    const children = activeChildren.get(taskId);
    return (
      <div key={taskId}>
        <div className={styles.taskRun}>
          <button
            type="button"
            className={styles.task}
            onClick={() => {
              if (approval) openApproval(approval);
              else if (threadId) openTask?.(threadId);
            }}
          >
            <span className={styles.taskText}>
              <b>{task?.title ?? t("group.taskViewDetails")}</b>
              <strong>{name}</strong>
            </span>
            {approval ? (
              <span className={styles.taskStatus} data-status="waiting">
                {t("group.taskWaitingUser")}
              </span>
            ) : task ? (
              <TaskStatus task={task} data={data} />
            ) : (
              <span className={styles.taskStatus}>
                {t(
                  run?.status === "running" ? "group.taskState.running" : "group.taskState.waiting",
                )}
              </span>
            )}
            <Icon name="chevronRight" size={12} />
          </button>
          {run && run.status !== "waiting" && (
            <GroupRunStop
              peer={peer}
              run={run}
              name={name}
              bot={bot}
              refresh={refresh}
              task
              showLabel={false}
              siblings={runs.filter((entry) => entry !== run)}
            />
          )}
        </div>
        {!!children?.length && <ExecutionTaskTree tasks={children} />}
      </div>
    );
  };
  return (
    <div className={styles.runs}>
      {otherRuns.map((run) => {
        const bot = bots.get(run.botId);
        const name = bot?.name ?? t("group.member");
        return (
          <div key={run.id} className={styles.workingMessage}>
            <BotAvatar
              bot={bot}
              unknown
              state={run.status === "running" ? "working" : "idle"}
              label={name}
              size={28}
            />
            <div>
              <GroupRunStop
                peer={peer}
                run={run}
                task={run.conversationId !== data.group?.conversationId}
                name={name}
                bot={bot}
                refresh={refresh}
              />
              {openTask && run.conversationId !== data.group?.conversationId && (
                <Button variant="ghost" onClick={() => openTask(run.conversationId)}>
                  {t("group.taskViewDetails")}
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {[...cardIds].map((id) => card(id, tasks.get(id)))}
      {!!standalone.length && <ExecutionTaskTree tasks={standalone} />}
      {conversationId === data.group?.conversationId &&
        data.tasks
          .filter((task) => groupTaskIsChild(task, data.group?.coordinatorBotId ?? ""))
          .map((task) => (
            <TaskRecovery
              key={task.id}
              peer={peer}
              task={task}
              bot={data.bots.find((bot) => bot.id === task.assigneeBotId)}
              refresh={refresh}
              cancellable
            />
          ))}
      {(data.runsLoading || data.partialRuns) && (
        <p role="status" className={styles.note}>
          {t(data.runsLoading ? "group.loadingRuns" : "group.partialRuns")}
        </p>
      )}
    </div>
  );
}
