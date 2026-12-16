import { budgetAmount } from "@pibot/client-core";
import { type GroupPlanCard, type GroupPlanProgress as Progress, RpcError } from "@pibot/protocol";
import { AppSelect, BotAvatar, useRpc, useT } from "@pibot/renderer-kit";
import { Button, type DotState, Icon, OneLineText, StatusDot } from "@pibot/ui";
import { useChangesLink } from "@pibot/workspaces/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { PlanSegments, type SegmentState, TaskStatusCard } from "../../execution/PlanSegments.tsx";
import { TaskLiveActivity } from "../../execution/TaskLiveActivity.tsx";
import { BudgetRaise } from "../../receipt/RunReceipt.tsx";
import { useRunReceipt } from "../../receipt/receipt-store.ts";
import type { GroupSnapshot } from "../data.ts";
import { GroupPlanChoice } from "./GroupPlanChoice.tsx";
import { GroupPlanDecisionQueue } from "./GroupPlanDecisionQueue.tsx";
import { GroupPlanDeliveryCard, isGroupPlanCompleted } from "./GroupPlanDeliveryCard.tsx";
import { GroupPlanSaveAction } from "./GroupPlanSave.tsx";
import { GroupStepEvidence } from "./GroupStepEvidence.tsx";
import styles from "./group-plan.module.css";
import { PlanOutputFolder } from "./PlanOutputFolder.tsx";
import { PlanStepFiles } from "./PlanStepFiles.tsx";

/** Step events are not all broadcast; a slow poll covers them only while the plan is live. */
const POLL_MS = 4_000;
const live = (progress?: Progress) =>
  !progress || progress.status === "running" || progress.status === "waiting";
/** Step states as the shared status dots (the text label stays beside each). */
const dots: Record<Progress["steps"][number]["status"], DotState> = {
  passed: "done",
  running: "running",
  ready: "queued",
  waiting: "queued",
  blocked: "waiting",
  failed: "failed",
  skipped: "stopped",
};

/**
 * Live program facts of a started plan on its card (step states, attempts, ledger cost)
 * and the user's 「停止计划」 with an inline confirmation.
 */
export function GroupPlanProgressView({
  card,
  titles,
  bots,
  highlighted = false,
  taskPanel = false,
  controls,
  coordinatorBotId,
  fillComposer,
  openTasks,
  onProgress,
}: {
  card: GroupPlanCard;
  titles: ReadonlyMap<string, string>;
  bots?: ReadonlyMap<string, GroupSnapshot["bots"][number]>;
  highlighted?: boolean;
  taskPanel?: boolean;
  controls?: ReactNode;
  coordinatorBotId?: string;
  /** 「新开计划」 puts the old plan's request in the group's input (editable, never sent here). */
  fillComposer?(text: string): void;
  /** Opens the Tasks side pane to inspect full step evidence. */
  openTasks?(): void;
  /** The card's header badge follows the plan's live state (finished, stopped, waiting). */
  onProgress?(progress: Progress): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const changes = useChangesLink();
  const [progress, setProgress] = useState<Progress>();
  const reported = useRef(onProgress);
  reported.current = onProgress;
  useEffect(() => {
    if (progress) reported.current?.(progress);
  }, [progress]);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [selectedStep, setSelectedStep] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const [newPlan, setNewPlan] = useState<"done" | "filled">();
  const [revision, setRevision] = useState(0);
  const [reassigningStep, setReassigningStep] = useState<string>();
  const [reassignTarget, setReassignTarget] = useState("");
  const [resolvingStep, setResolvingStep] = useState<string>();
  const [resolveError, setResolveError] = useState<{
    stepId: string;
    key: "group.workflow.decisionError" | "group.workflow.stepActive";
  }>();
  const stopRequest = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!peer) return;
    const reload = (groupId: string) => {
      if (groupId === card.groupId) setRevision((value) => value + 1);
    };
    const off = [
      peer.on("groups.changed", (event) => reload(event.groupId)),
      peer.on("group.task", (event) => reload(event.task.groupId)),
      peer.on("groups.plan.changed", (event) => reload(event.groupId)),
      ...(taskPanel
        ? [
            peer.on("approval.resolved", () => reload(card.groupId)),
            peer.on("execution.question.answered", () => reload(card.groupId)),
          ]
        : []),
    ];
    return () => {
      for (const stop of off) stop();
    };
  }, [peer, card.groupId, taskPanel]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `revision` re-reads after a change event.
  useEffect(() => {
    if (!peer) return;
    const controller = new AbortController();
    void peer
      .call(
        "groups.plan.progress",
        {
          groupId: card.groupId,
          workflowRunId: card.id,
          includeBackgroundStatus: true,
          includeOutputFolder: true,
          ...(taskPanel ? { includeCollaborationFacts: true } : {}),
        },
        { signal: controller.signal, timeoutMs: 10_000 },
      )
      .then(
        (value) => {
          if (controller.signal.aborted) return;
          setProgress(value);
          setFailed(false);
        },
        () => {
          if (!controller.signal.aborted) setFailed(true);
        },
      );
    return () => controller.abort();
  }, [peer, card.groupId, card.id, revision, taskPanel]);
  const polling = live(progress);
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => setRevision((value) => value + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [polling]);
  useEffect(
    () => () => {
      stopRequest.current?.abort();
      stopRequest.current = undefined;
    },
    [],
  );
  const stop = async () => {
    // The ref is set synchronously: a double click sends one request (the brain is idempotent too).
    if (!peer || !progress || stopRequest.current) return;
    const controller = new AbortController();
    stopRequest.current = controller;
    setStopping(true);
    setFailed(false);
    try {
      const value = await peer.call(
        "groups.plan.stop",
        { groupId: card.groupId, workflowRunId: progress.workflowRunId, confirmed: true },
        { signal: controller.signal, timeoutMs: 15_000 },
      );
      if (controller.signal.aborted) return;
      setProgress((old) =>
        old?.outputFolder && !value.outputFolder
          ? { ...value, outputFolder: old.outputFolder }
          : value,
      );
      setConfirming(false);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (stopRequest.current === controller) {
        stopRequest.current = undefined;
        setStopping(false);
      }
    }
  };
  if (!progress)
    return failed ? (
      <p role="alert" className={styles.note}>
        {t("group.plan.progressFailed")}{" "}
        {taskPanel && (
          <Button variant="ghost" onClick={() => setRevision((n) => n + 1)}>
            {t("common.retry")}
          </Button>
        )}
      </p>
    ) : taskPanel ? (
      <p role="status">{t("common.loading")}</p>
    ) : null;
  const cost =
    progress.costUsd === null
      ? t("group.plan.costUnknown")
      : progress.budgetUsd === null
        ? t("group.plan.spent", { cost: budgetAmount(progress.costUsd) })
        : t("group.plan.spentOf", {
            cost: budgetAmount(progress.costUsd),
            budget: budgetAmount(progress.budgetUsd),
          });
  const state =
    progress.status === "failed"
      ? progress.stoppedReason === "user_stopped"
        ? t("group.plan.run.stopped")
        : t("group.plan.run.ended", { reason: t(stopReasonKey(progress.stoppedReason)) })
      : progress.choice
        ? t("group.plan.choice.title")
        : t(`group.plan.run.${progress.status}`);
  const choice = progress.choice && live(progress) ? progress.choice : undefined;
  const ownerIds = new Map(card.owners.map((entry) => [entry.stepId, entry.botId]));
  const owner = (stepId: string) => bots?.get(ownerIds.get(stepId) ?? "");
  const share = progress.total ? Math.round((progress.passed / progress.total) * 100) : 0;
  const terminalStopped =
    progress.status === "cancelled" ||
    (progress.status === "failed" && progress.stoppedReason === "user_stopped");
  // The user's stop marks the step it interrupted as blocked; on a stopped plan that step, like
  // every other unfinished one, reads 「已停止」 rather than asking the user to act.
  const stoppedHere = (step: Progress["steps"][number]) =>
    terminalStopped &&
    (step.paused || ["running", "blocked", "ready", "waiting"].includes(step.status));
  const facts = taskPanel ? progress.collaboration : undefined;
  const waitingOnUser = new Set(facts?.decisions.map((decision) => decision.stepId));
  const acceptance = new Map(facts?.acceptance.map((item) => [item.stepId, item.attempts]));
  const positions = new Map(progress.steps.map((step, index) => [step.stepId, index + 1]));
  const deliverables = new Map(card.plan.steps.map((step) => [step.id, step.deliverables]));
  const refresh = () => setRevision((n) => n + 1);
  const resolveStep = async (
    stepId: string,
    action: "retry" | "skip" | "reassign",
    ownerBotId?: string,
  ) => {
    if (!peer || resolvingStep || (action === "reassign" && !ownerBotId)) return;
    setResolvingStep(stepId);
    setResolveError(undefined);
    try {
      await peer.call(
        "groups.workflow.resolve",
        {
          groupId: card.groupId,
          workflowRunId: progress.workflowRunId,
          stepId,
          action,
          ...(action === "reassign" && ownerBotId ? { ownerBotId } : {}),
          confirmed: true,
        },
        { timeoutMs: 30_000 },
      );
      setReassigningStep(undefined);
      setReassignTarget("");
      refresh();
    } catch (cause) {
      setResolveError({
        stepId,
        key:
          cause instanceof RpcError && cause.message === "group_workflow_step_active"
            ? "group.workflow.stepActive"
            : "group.workflow.decisionError",
      });
    } finally {
      setResolvingStep(undefined);
    }
  };
  const assignableBots = bots ? [...bots.values()].filter((bot) => !bot.archivedAt) : [];
  const choiceCard = choice && (
    <GroupPlanChoice
      groupId={card.groupId}
      progress={{ ...progress, choice }}
      titles={titles}
      highlighted={highlighted}
      changed={({ newPlanGoal, ...value }, chosen) => {
        setProgress((old) =>
          old?.outputFolder && !value.outputFolder
            ? { ...value, outputFolder: old.outputFolder }
            : value,
        );
        if (taskPanel) refresh();
        if (chosen !== "new_plan") return;
        const fill = newPlanGoal ? fillComposer : undefined;
        fill?.(newPlanGoal ?? "");
        setNewPlan(fill ? "filled" : "done");
      }}
    />
  );
  const inlineChoice = facts?.decisions.some((item) => item.action?.kind === "plan_choice");
  const stopControl =
    live(progress) &&
    !choice &&
    (confirming ? (
      <div className={styles.modify}>
        <p>{t("group.plan.stopConfirm")}</p>
        <div className={styles.actions}>
          <Button variant="secondary" disabled={stopping} onClick={() => setConfirming(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={stopping} onClick={() => void stop()}>
            {t("group.plan.stopAction")}
          </Button>
        </div>
      </div>
    ) : (
      <div className={styles.actions}>
        <Button variant="secondary" disabled={!peer} onClick={() => setConfirming(true)}>
          {t("group.plan.stop")}
        </Button>
      </div>
    ));
  const activeRuns = progress.steps.flatMap((step) =>
    step.status === "running" && step.executionRunId ? [step.executionRunId] : [],
  );
  const spec = card.plan.steps.find((step) => step.id === selectedStep);
  const selected = progress.steps.find((step) => step.stepId === selectedStep);
  if (taskPanel && spec && selected) {
    const previous = spec.dependsOn.map((id) => titles.get(id) ?? id);
    const next = card.plan.steps.filter((step) => step.dependsOn.includes(spec.id));
    return (
      <section className={styles.modify} data-group-step-detail>
        <Button
          variant="ghost"
          onClick={() => {
            setSelectedStep(undefined);
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>(`[data-group-step="${CSS.escape(spec.id)}"]`)
                ?.focus(),
            );
          }}
        >
          {t("execution.allSteps")}
        </Button>
        <TaskStatusCard>
          <div className={styles.head}>
            <b>{titles.get(spec.id) ?? spec.title}</b>
            <span>{t(`group.plan.step.${selected.status}`)}</span>
          </div>
          {selected.executionRunId && selected.status === "running" && (
            <>
              <TaskLiveActivity runIds={[selected.executionRunId]} />
              {controls}
            </>
          )}
        </TaskStatusCard>
        <h3>{t("group.brief.what")}</h3>
        <p>{spec.task}</p>
        <h3>{t("group.brief.pass")}</h3>
        <ul>
          {spec.acceptance.map((item) => (
            <li key={item.id}>{item.text ?? t(`receipt.delivery.check.${item.check}`)}</li>
          ))}
        </ul>
        <h3>{t("group.brief.flow")}</h3>
        <p>
          {[
            ...previous,
            titles.get(spec.id) ?? spec.title,
            ...next.map((step) => titles.get(step.id) ?? step.title),
          ].join(" › ")}
        </p>
        {!!spec.inputs.length && (
          <>
            <h3>{t("group.brief.uses")}</h3>
            <ul>
              {spec.inputs.map((input) => {
                const file = deliverables
                  .get(input.stepId)
                  ?.find((item) => item.id === input.deliverableId);
                return (
                  <li key={`${input.stepId}:${input.deliverableId}`}>
                    {file?.path ?? input.deliverableId}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {selected.workspace && (
          <>
            <h3>{t("group.brief.where")}</h3>
            <p>{t(`group.plan.workspace.${selected.workspace}`)}</p>
            {selected.unisolated && <p>{t("group.plan.workspace.noIsolation")}</p>}
          </>
        )}
        <GroupStepEvidence attempts={acceptance.get(spec.id)} />
        <details>
          <summary>{t("execution.fullInstructions")}</summary>
          <p>{spec.task}</p>
        </details>
      </section>
    );
  }
  return (
    <div
      className={styles.modify}
      data-group-plan-state={taskPanel ? progress.status : undefined}
      aria-live="polite"
    >
      {facts && live(progress) && (
        <GroupPlanDecisionQueue
          decisions={facts.decisions}
          titles={titles}
          choice={choiceCard}
          refresh={refresh}
        />
      )}
      {taskPanel ? (
        <TaskStatusCard>
          <div className={styles.head}>
            <b>{progress.status === "passed" ? t("execution.planComplete") : state}</b>
            <span>
              {t("group.plan.progress", { done: progress.passed, total: progress.total })}
            </span>
          </div>
          <strong>
            <OneLineText>{card.plan.name}</OneLineText>
          </strong>
          <PlanSegments
            label={t("group.plan.progress", { done: progress.passed, total: progress.total })}
            states={progress.steps.map((step): SegmentState => {
              if (
                waitingOnUser.has(step.stepId) ||
                step.status === "failed" ||
                step.verdict?.verdict === "fail"
              )
                return "blocked";
              if (step.status === "passed") return "done";
              if (step.status === "running") return "running";
              return stoppedHere(step) ? "stopped" : "pending";
            })}
          />
          <TaskLiveActivity runIds={activeRuns} />
          {live(progress) && (
            <div className={styles.actions}>
              {controls}
              {stopControl}
            </div>
          )}
          {progress.status === "passed" && coordinatorBotId && (
            <GroupPlanSaveAction
              groupId={card.groupId}
              botId={coordinatorBotId}
              workflowRunId={progress.workflowRunId}
            />
          )}
          {card.delivery?.folder && (
            <PlanOutputFolder
              groupId={card.groupId}
              planName={card.plan.name}
              folder={card.delivery.folder}
              outputFolder={progress.outputFolder}
              checked
            />
          )}
        </TaskStatusCard>
      ) : (
        <>
          <div className={styles.head}>
            <b>{state}</b>
            <span>
              {t("group.plan.progress", { done: progress.passed, total: progress.total })} · {cost}
              {!!progress.pendingCostRequests &&
                ` · ${t("group.plan.costPending", { count: progress.pendingCostRequests })}`}
            </span>
          </div>
          <div className={styles.bar} aria-hidden="true">
            <i style={{ width: `${share}%` }} />
          </div>
        </>
      )}
      {!!facts?.criticalPath.length && (
        <details className={styles.note}>
          <summary>
            {t("group.collaboration.criticalPath", {
              path: facts.criticalPath.map((id) => positions.get(id) ?? id).join(" → "),
            })}
          </summary>
          {facts.round && ` · ${t("group.collaboration.round", { n: facts.round })}`}
        </details>
      )}
      <ul className={styles.progress}>
        {progress.steps.map((step, index) => {
          const stepDot: DotState =
            step.verdictResolution?.kind === "repaired"
              ? dots.passed
              : // A FAIL kept as it is reads like a skip: settled by the user, not passed.
                step.verdictResolution?.kind === "skipped" ||
                  step.verdictResolution?.kind === "accepted"
                ? dots.skipped
                : step.verdict?.verdict === "fail"
                  ? "failed"
                  : stoppedHere(step)
                    ? "stopped"
                    : waitingOnUser.has(step.stepId) || step.paused || step.waitingForBackground
                      ? "waiting"
                      : dots[step.status];
          const canResolveInline =
            taskPanel &&
            !!peer &&
            !stoppedHere(step) &&
            !step.verdictResolution &&
            !waitingOnUser.has(step.stepId) &&
            (step.status === "failed" ||
              step.verdict?.verdict === "fail" ||
              step.status === "blocked");
          const currentOwnerId = ownerIds.get(step.stepId);
          const reassignChoices = assignableBots.filter((bot) => bot.id !== currentOwnerId);
          const isReassigning = reassigningStep === step.stepId;
          const isResolving = resolvingStep === step.stepId;
          return (
            <li
              key={step.stepId}
              data-status={waitingOnUser.has(step.stepId) ? "blocked" : step.status}
              data-nonpassing={
                (taskPanel && (step.verdict?.verdict === "fail" || step.status === "failed")) ||
                undefined
              }
            >
              {bots ? (
                <span className={styles.stepAvatar}>
                  <BotAvatar
                    bot={owner(step.stepId)}
                    unknown={!owner(step.stepId)}
                    label={owner(step.stepId)?.name ?? t("group.member")}
                    size={taskPanel ? 24 : 20}
                  />
                  <span className={styles.avatarBadge} data-state={stepDot} aria-hidden="true">
                    {stepDot === "done" ? (
                      <Icon name="check" size={9} />
                    ) : stepDot === "failed" || stepDot === "waiting" ? (
                      "!"
                    ) : stepDot === "stopped" ? (
                      "–"
                    ) : null}
                  </span>
                </span>
              ) : (
                <StatusDot state={stepDot} className={styles.dot} />
              )}
              <span className={styles.stepLine}>
                {taskPanel ? (
                  <button
                    type="button"
                    className={styles.taskStepTitle}
                    data-group-step={step.stepId}
                    onClick={() => setSelectedStep(step.stepId)}
                  >
                    <OneLineText>{`${index + 1}. ${titles.get(step.stepId) ?? t("group.plan.step.untitled")}`}</OneLineText>
                    {owner(step.stepId)?.name && <small>{owner(step.stepId)?.name}</small>}
                  </button>
                ) : (
                  <>{titles.get(step.stepId) ?? t("group.plan.step.untitled")} · </>
                )}
                {step.verdictResolution
                  ? t(`group.plan.verdict.${step.verdictResolution.kind}`, {
                      step:
                        titles.get(step.verdictResolution.stepId) ?? t("group.plan.step.untitled"),
                    })
                  : step.verdict
                    ? t(`group.plan.verdict.${step.verdict.verdict}`, {
                        count: step.verdict.failures.length,
                      })
                    : stoppedHere(step)
                      ? t("group.plan.step.stopped")
                      : waitingOnUser.has(step.stepId)
                        ? t("group.plan.step.blocked")
                        : step.paused
                          ? t("group.plan.step.paused")
                          : step.waitingForBackground
                            ? t("group.plan.step.background")
                            : t(`group.plan.step.${step.status}`)}
                {step.attempt > 0 &&
                (taskPanel || (step.status === "running" && !step.waitingForBackground))
                  ? ` · ${t("group.plan.attempt", { n: step.attempt + 1 })}`
                  : ""}
                {step.workspace &&
                  (!taskPanel ||
                    step.conflictFiles?.length ||
                    (changes && step.executionRunId)) && (
                    <span className={styles.workspace} data-state={step.workspace}>
                      {!taskPanel && t(`group.plan.workspace.${step.workspace}`)}
                      {!taskPanel &&
                        step.unisolated &&
                        ` · ${t("group.plan.workspace.noIsolation")}`}
                      {!!step.conflictFiles?.length &&
                        ` · ${t("group.plan.workspace.files", { files: step.conflictFiles.slice(0, 5).join(", ") })}`}
                      {changes && step.executionRunId && step.workspace !== "shared" && (
                        <button
                          type="button"
                          onClick={() =>
                            changes.open({ scope: "turn", runId: step.executionRunId as string })
                          }
                        >
                          {t("group.plan.workspace.changes")}
                        </button>
                      )}
                    </span>
                  )}
                {!taskPanel && peer && (
                  <PlanStepFiles
                    peer={peer}
                    groupId={card.groupId}
                    step={step}
                    files={deliverables.get(step.stepId) ?? []}
                    outputFolder={progress.outputFolder}
                  />
                )}
                <GroupStepEvidence attempts={acceptance.get(step.stepId)} />
                {canResolveInline && (
                  <div className={styles.stepResolve}>
                    <div className={styles.stepResolveActions}>
                      <Button
                        variant="secondary"
                        disabled={!!resolvingStep}
                        loading={isResolving}
                        onClick={() => void resolveStep(step.stepId, "retry")}
                      >
                        {t("group.workflow.retry")}
                      </Button>
                      {reassignChoices.length > 0 && (
                        <Button
                          variant="ghost"
                          disabled={!!resolvingStep}
                          onClick={() => {
                            if (isReassigning) {
                              setReassigningStep(undefined);
                              setReassignTarget("");
                            } else {
                              setReassigningStep(step.stepId);
                              setReassignTarget(reassignChoices[0]?.id ?? "");
                            }
                          }}
                        >
                          {t("group.workflow.reassign")}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        disabled={!!resolvingStep}
                        onClick={() => void resolveStep(step.stepId, "skip")}
                      >
                        {t("group.workflow.skip")}
                      </Button>
                    </div>
                    {isReassigning && reassignChoices.length > 0 && (
                      <div className={styles.stepReassign}>
                        <AppSelect
                          variant="pill"
                          hideLabel
                          label={t("group.workflow.chooseOwner")}
                          value={reassignTarget}
                          disabled={!!resolvingStep}
                          change={setReassignTarget}
                          options={reassignChoices.map((bot) => ({
                            value: bot.id,
                            label: bot.name,
                          }))}
                        />
                        <Button
                          variant="primary"
                          disabled={!reassignTarget || !!resolvingStep}
                          loading={isResolving}
                          onClick={() => void resolveStep(step.stepId, "reassign", reassignTarget)}
                        >
                          {reassignTarget
                            ? t("group.workflow.assignNamed", {
                                name:
                                  reassignChoices.find((bot) => bot.id === reassignTarget)?.name ??
                                  "",
                              })
                            : t("group.workflow.confirmChoice")}
                        </Button>
                      </div>
                    )}
                    {resolveError?.stepId === step.stepId && (
                      <p role="alert" className={styles.outputFolderError}>
                        {t(resolveError.key)}
                      </p>
                    )}
                  </div>
                )}
                {progress.stoppedReason === "cost" && step.executionRunId && (
                  <PlanBudgetRecovery
                    runId={step.executionRunId}
                    changed={() => setRevision((n) => n + 1)}
                  />
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {peer && isGroupPlanCompleted(progress) && (
        <GroupPlanDeliveryCard
          peer={peer}
          card={card}
          progress={progress}
          bots={bots}
          openTasks={openTasks}
          taskPanel={taskPanel}
        />
      )}
      {taskPanel &&
        peer &&
        !isGroupPlanCompleted(progress) &&
        progress.steps.some(
          (step) =>
            step.status === "passed" &&
            (!step.workspace || step.workspace === "merged" || step.workspace === "shared") &&
            !!deliverables.get(step.stepId)?.length,
        ) && (
          <section className={styles.planOutputs}>
            <h3>{t("execution.planOutputs")}</h3>
            {progress.steps.flatMap((step) => {
              const files = deliverables.get(step.stepId);
              return files?.length
                ? [
                    <PlanStepFiles
                      key={step.stepId}
                      peer={peer}
                      groupId={card.groupId}
                      step={step}
                      files={files}
                      outputFolder={progress.outputFolder}
                      layout="cards"
                      ownerName={owner(step.stepId)?.name}
                    />,
                  ]
                : [];
            })}
          </section>
        )}
      {!inlineChoice && choiceCard}
      {newPlan && !live(progress) && (
        <p className={styles.note}>
          {t(
            newPlan === "filled"
              ? "group.plan.choice.newPlanFilled"
              : "group.plan.choice.newPlanDone",
          )}
        </p>
      )}
      {!taskPanel && stopControl}
      {failed && (
        <p role="alert" className={styles.note}>
          {t("group.plan.progressFailed")}
        </p>
      )}
    </div>
  );
}

function PlanBudgetRecovery({ runId, changed }: { runId: string; changed(): void }) {
  const { peer } = useRpc();
  const receipt = useRunReceipt(peer, runId);
  return receipt.data?.budgetRaise ? (
    <BudgetRaise
      receipt={receipt.data}
      reload={() => {
        receipt.retry();
        changed();
      }}
    />
  ) : null;
}
function stopReasonKey(reason: string | null) {
  switch (reason) {
    case "cost":
      return "group.plan.stop.cost";
    case "budget_exhausted":
      return "errors.budget_exhausted";
    case "model_requests":
      return "group.plan.stop.requests";
    case "active_seconds":
      return "group.plan.stop.time";
    case "round_limit":
      return "group.plan.stop.rounds";
    case "no_progress":
      return "group.plan.stop.progress";
    case "replan_limit":
      return "group.plan.stop.replans";
    default:
      return "group.plan.stop.other";
  }
}
