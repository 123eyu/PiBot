import type { LiveRunActivity } from "@pibot/client-core";
import type { ExecutionMode } from "@pibot/protocol";
import { useNavigation, useT } from "@pibot/renderer-kit";
import { Button, Icon, OneLineText, StatusDot } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { BackgroundCommands } from "./BackgroundCommands.tsx";
import { BudgetPanel } from "./BudgetPanel.tsx";
import { CollectionActions } from "./CollectionActions.tsx";
import { EmptyTasks } from "./EmptyTasks.tsx";
import { ExecutionArchive } from "./ExecutionArchive.tsx";
import styles from "./execution.module.css";
import { PlanSegments, type SegmentState, TaskStatusCard } from "./PlanSegments.tsx";
import { PlanSteps, planHeading } from "./PlanSteps.tsx";
import { TaskAttention } from "./TaskAttention.tsx";
import { TaskDetails } from "./TaskDetails.tsx";
import { TaskLiveActivity } from "./TaskLiveActivity.tsx";
import { TopicReceipt } from "./TopicReceipt.tsx";
import { taskDot } from "./task-look.ts";
import { useExecution } from "./workspace.tsx";

export function TasksPane({
  selected,
  back,
  close,
  start,
  supplement,
  stop,
  runId,
  activity,
}: {
  selected?: { botId: string; taskId: string };
  back(): void;
  close?(): void;
  start?(mode: ExecutionMode): void;
  supplement?(): void;
  stop?(): void;
  runId?: string;
  activity?: LiveRunActivity;
}) {
  const workspace = useExecution(),
    t = useT();
  const { openBotPanel } = useNavigation();
  const root = useRef<HTMLDivElement>(null),
    prior = useRef<string | undefined>(undefined),
    handledReveal = useRef(0);
  const [flashed, setFlashed] = useState<string>();
  // Bots in this topic known to have run; the topic receipt has nothing to show until one has.
  const [ran, setRan] = useState<{ conversationId?: string; bots: ReadonlySet<string> }>({
    bots: new Set(),
  });
  const conversationId = workspace?.conversationId;
  const runKnown = useCallback(
    (botId: string, hasRun: boolean) =>
      setRan((current) => {
        const same = current.conversationId === conversationId;
        if (same && current.bots.has(botId) === hasRun) return current;
        const bots = new Set(same ? current.bots : []);
        if (hasRun) bots.add(botId);
        else bots.delete(botId);
        return { conversationId, bots };
      }),
    [conversationId],
  );
  const topicHasRun = ran.conversationId === conversationId && ran.bots.size > 0;
  const reveal = workspace?.planReveal;
  useEffect(() => {
    if (selected?.taskId) root.current?.querySelector<HTMLElement>("button")?.focus();
    else if (prior.current)
      root.current
        ?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(prior.current)}"]`)
        ?.focus();
    prior.current = selected?.taskId;
  }, [selected?.taskId]);
  // The pane may mount before its plan loads, so retry on topic updates until an anchor exists.
  // Scrolling happens next frame: opening the pane focuses its first button, which would otherwise
  // pull the list back to the top after this effect ran.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a loaded plan is only visible through the rendered anchors.
  useEffect(() => {
    if (!reveal || reveal.nonce === handledReveal.current) return;
    const selector = `[data-plan-anchor="${CSS.escape(reveal.botId)}"]`,
      target =
        root.current?.querySelector<HTMLElement>(selector) ??
        root.current?.querySelector<HTMLElement>(`[data-topic="${CSS.escape(reveal.botId)}"]`);
    if (!target) return;
    handledReveal.current = reveal.nonce;
    setFlashed(reveal.botId);
    const frame = window.requestAnimationFrame(() => target.scrollIntoView({ block: "start" })),
      timer = window.setTimeout(() => setFlashed(undefined), 1600);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [reveal, workspace?.topics]);
  if (!workspace) return null;
  const task =
    selected &&
    workspace.topics
      .find((topic) => topic.botId === selected.botId)
      ?.tasks.find((entry) => entry.id === selected.taskId);
  if (task)
    return (
      <div ref={root} className={styles.taskPane} data-task-detail>
        <div className={styles.toolbar}>
          <Button variant="ghost" onClick={back}>
            <Icon name="chevronRight" style={{ transform: "rotate(180deg)" }} />
            {t("agentWork.backToTasks")}
          </Button>
          <CollectionActions
            target={{
              botId: task.botId,
              conversationId: task.conversationId,
              kind: "task",
              id: task.id,
              expectedVersion: task.version,
            }}
            disabled={["queued", "running", "stopping"].includes(task.status)}
          />
        </div>
        <TaskDetails key={task.id} task={task} />
      </div>
    );
  return (
    <div ref={root} className={styles.taskPane}>
      {close && <TaskAttention conversationId={workspace.conversationId} close={close} />}
      {!workspace.conversationId ? (
        <EmptyTasks start={start} />
      ) : (
        !workspace.topics.length && <p role="status">{t("common.loading")}</p>
      )}
      {workspace.conversationId &&
        workspace.topics.map((topic) => (
          <section key={topic.botId} className={styles.topic} data-topic={topic.botId}>
            {workspace.topics.length > 1 && <h3>{topic.name}</h3>}
            {topic.loading && <p role="status">{t("common.loading")}</p>}
            {topic.error && (
              <p role="alert">
                {t("execution.loadError")}{" "}
                <Button variant="ghost" onClick={workspace.retry}>
                  {t("common.retry")}
                </Button>
              </p>
            )}
            {(() => {
              const plan = topic.plan;
              if (!plan || (!plan.items.length && !plan.goal))
                return (
                  <BackgroundCommands
                    botId={topic.botId}
                    conversationId={workspace.conversationId}
                    empty={
                      !topic.tasks.length && !topic.loading && !topic.error ? (
                        <EmptyTasks start={start} />
                      ) : undefined
                    }
                  />
                );
              const heading = planHeading(plan, t),
                states = plan.items.map(
                  (item): SegmentState =>
                    item.status === "done"
                      ? "done"
                      : item.status === "in_progress"
                        ? "running"
                        : item.status === "cancelled"
                          ? "stopped"
                          : "pending",
                );
              return (
                <div
                  className={`${styles.planArea} ${flashed === topic.botId ? styles.planReveal : ""}`}
                  data-plan-anchor={topic.botId}
                >
                  <TaskStatusCard>
                    <div className={styles.toolbar}>
                      <h3 className={styles.collectionTitle} data-tone="amber">
                        {heading}
                      </h3>
                      <CollectionActions
                        disabled={topic.error || topic.mutating}
                        target={{
                          botId: topic.botId,
                          conversationId: plan.conversationId,
                          kind: "plan",
                          expectedVersion: plan.version,
                        }}
                      />
                    </div>
                    {plan.goal && (
                      <strong>
                        <OneLineText>{plan.goal}</OneLineText>
                      </strong>
                    )}
                    <PlanSegments states={states} label={heading} />
                    {runId && <TaskLiveActivity runIds={[runId]} initial={activity} />}
                    {runId && (supplement || stop) && (
                      <div className={styles.statusActions}>
                        {supplement && (
                          <Button variant="ghost" onClick={supplement}>
                            {t("execution.supplement")}
                          </Button>
                        )}
                        {stop && (
                          <Button variant="ghost" onClick={stop}>
                            {t("chat.stop")}
                          </Button>
                        )}
                      </div>
                    )}
                    <BackgroundCommands
                      botId={topic.botId}
                      conversationId={workspace.conversationId}
                    />
                  </TaskStatusCard>
                  <PlanSteps
                    plan={plan}
                    hideGoal
                    disabled={topic.error || topic.mutating}
                    changeStep={(id, status) => void workspace.changeStep(topic.botId, id, status)}
                  />
                </div>
              );
            })()}
            {!!topic.tasks.length && (
              <>
                <h3 data-tone="blue">{t("execution.children")}</h3>
                <div className={styles.taskList}>
                  {topic.tasks.map((task) => (
                    <div className={styles.collectionRow} key={task.id}>
                      <button
                        className={styles.taskRow}
                        data-state={task.status}
                        data-task-id={task.id}
                        type="button"
                        onClick={() => workspace.open(topic.botId, task.id)}
                      >
                        <StatusDot state={taskDot(task.status)} />
                        <span>
                          <b>
                            <OneLineText>{task.title}</OneLineText>
                          </b>
                          <small>{t(`execution.task.${task.status}`)}</small>
                        </span>
                        <Icon name="chevronRight" size={14} />
                      </button>
                      <CollectionActions
                        disabled={
                          topic.error || ["queued", "running", "stopping"].includes(task.status)
                        }
                        target={{
                          botId: task.botId,
                          conversationId: task.conversationId,
                          kind: "task",
                          id: task.id,
                          expectedVersion: task.version,
                        }}
                      />
                    </div>
                  ))}
                </div>
              </>
            )}
            {topic.next && topic.tasks.length < 100 && (
              <Button
                variant="ghost"
                disabled={topic.loading}
                onClick={() => void workspace.older(topic.botId)}
              >
                {t("execution.older")}
              </Button>
            )}
            {topic.tasks.length >= 100 && <p className={styles.hint}>{t("execution.listBound")}</p>}
            {topic.settings && (
              <BudgetPanel
                settings={topic.settings}
                openLimits={() => openBotPanel(topic.botId, "details", true)}
                onRunKnown={(hasRun) => runKnown(topic.botId, hasRun)}
              />
            )}
          </section>
        ))}
      {workspace.conversationId && (
        <>
          {topicHasRun && (
            <TopicReceipt
              key={workspace.conversationId}
              conversationId={workspace.conversationId}
            />
          )}
          {workspace.topics.map((topic) => (
            <ExecutionArchive
              key={topic.botId}
              botId={topic.botId}
              conversationId={workspace.conversationId as string}
            />
          ))}
        </>
      )}
    </div>
  );
}
