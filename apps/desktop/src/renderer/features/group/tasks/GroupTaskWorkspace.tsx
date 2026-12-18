import type { ChatPeer } from "@pibot/client-core";
import type { ExecutionMode, GroupTask, ModelInfo } from "@pibot/protocol";
import { useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { type ReactNode, useState } from "react";
import { EmptyTasks } from "../../execution/EmptyTasks.tsx";
import { TaskAttention } from "../../execution/TaskAttention.tsx";
import { TopicReceipt } from "../../execution/TopicReceipt.tsx";
import type { GroupSnapshot } from "../data.ts";
import styles from "../group.module.css";
import { CurrentGroupPlan } from "./CurrentGroupPlan.tsx";
import { GroupBudget } from "./GroupBudget.tsx";
import { GroupPlanHistory } from "./GroupPlanHistory.tsx";
import { GroupTaskDetails } from "./GroupTaskDetails.tsx";
import { UnifiedGroupTasks } from "./UnifiedGroupTasks.tsx";
import type { useGroupExecutionTasks } from "./use-group-execution-tasks.ts";
import type { useTaskSummary } from "./use-task-summary.ts";

export function GroupTaskWorkspace({
  peer,
  data,
  models,
  task,
  threadId,
  threadError,
  retryThread,
  openThread,
  refresh,
  taskSummary,
  execution,
  selectedExecutionTask,
  close,
  openLimits,
  start,
  controls,
  children,
}: {
  peer: ChatPeer;
  data: GroupSnapshot;
  models: readonly ModelInfo[];
  task?: GroupTask;
  threadId?: string;
  threadError: boolean;
  retryThread(): void;
  openThread(id?: string): void;
  refresh(): Promise<void>;
  taskSummary: ReturnType<typeof useTaskSummary>;
  execution: ReturnType<typeof useGroupExecutionTasks>;
  selectedExecutionTask?: { botId: string; taskId: string };
  close(): void;
  openLimits(): void;
  start?(mode: ExecutionMode): void;
  controls?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT();
  // The live plan already shows above; history lists the earlier ones only.
  const [currentPlanId, setCurrentPlanId] = useState<string | null>();
  const [groupHasRun, setGroupHasRun] = useState(false);
  if (selectedExecutionTask) return children;
  if (threadId)
    return (
      <div className={styles.taskWorkspace}>
        <Button className={styles.taskBack} variant="ghost" onClick={() => openThread()}>
          <Icon name="chevronRight" size={14} style={{ transform: "rotate(180deg)" }} />
          {t("group.back")}
        </Button>
        {task ? (
          <>
            <TaskAttention
              conversationId={task.threadConversationId}
              groupId={task.groupId}
              thread
              close={close}
            />
            <GroupTaskDetails key={task.id} peer={peer} data={data} task={task} refresh={refresh} />
            <TopicReceipt
              key={task.threadConversationId}
              conversationId={task.threadConversationId}
            />
          </>
        ) : (
          <p role={threadError ? "alert" : "status"}>
            {t(threadError ? "group.deleted" : "common.loading")}
            {threadError && (
              <Button variant="ghost" onClick={retryThread}>
                {t("common.retry")}
              </Button>
            )}
          </p>
        )}
      </div>
    );
  return (
    <div className={styles.taskWorkspace}>
      {data.group && (
        <TaskAttention
          conversationId={data.group.conversationId}
          groupId={data.group.id}
          close={close}
        />
      )}
      {data.group && (
        <CurrentGroupPlan
          group={data.group}
          bots={data.bots}
          onCurrent={setCurrentPlanId}
          controls={controls}
        />
      )}
      {currentPlanId === null &&
        taskSummary.summary?.openCount === 0 &&
        !execution.busy &&
        !execution.error &&
        !execution.page?.items.length && <EmptyTasks start={start} />}
      <UnifiedGroupTasks
        peer={peer}
        data={data}
        models={models}
        taskSummary={taskSummary}
        execution={execution}
        open={(task) => openThread(task.threadConversationId)}
      />
      {data.group && (
        <GroupBudget
          peer={peer}
          group={data.group}
          cycleId={data.cycle?.cycleId}
          openLimits={openLimits}
          onRunKnown={setGroupHasRun}
        />
      )}
      {data.group && groupHasRun && (
        <TopicReceipt key={data.group.conversationId} conversationId={data.group.conversationId} />
      )}
      {data.group && (
        <GroupPlanHistory
          key={`${data.group.id}:${data.group.conversationId}`}
          peer={peer}
          group={data.group}
          bots={data.bots}
          exclude={currentPlanId ?? undefined}
        />
      )}
    </div>
  );
}
