import {
  type GroupWorkflowDecision,
  GroupWorkflowDecisionSchema,
  GroupWorkflowRecommendationSchema,
  type Message,
  RpcError,
} from "@pibot/protocol";
import { useNavigation, useRpc, useT } from "@pibot/renderer-kit";
import { ActionCard, Button, IconTile } from "@pibot/ui";
import { useChangesLink } from "@pibot/workspaces/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import cardStyles from "./chat-cards.module.css";
import styles from "./execution.module.css";

const reasonHelp = {
  permission_denied: "errors.permission_denied",
  policy_timeout: "group.workflow.policyTimeoutHelp",
  execution_interrupted: "group.workflow.interruptedHelp",
  restart_interrupted: "group.workflow.interruptedHelp",
  sleep_interrupted: "group.workflow.sleepInterruptedHelp",
  sleep_uncertain: "group.workflow.sleepUncertainHelp",
  acceptance_failed: "group.workflow.decisionHelp",
  cycle_replaced: "group.workflow.cycleReplacedHelp",
  task_not_completed: "group.workflow.taskIncompleteHelp",
  owner_unavailable: "group.workflow.ownerUnavailableHelp",
  model_price_unknown: "group.workflow.priceUnknownHelp",
  dependency_context_too_large: "group.workflow.inputTooLargeHelp",
  group_workspace_changed: "group.workflow.workspaceChangedHelp",
  step_input_too_large: "group.workflow.inputTooLargeHelp",
  skill_unavailable: "group.workflow.methodUnavailableHelp",
  precheck_failed: "group.workflow.precheckFailedHelp",
  image_step_prompts_missing: "group.workflow.imagePromptsHelp",
  image_step_prompts_invalid: "group.workflow.imagePromptsHelp",
  image_step_prompts_count: "group.workflow.imagePromptsHelp",
  queue_capacity: "group.workflow.queueFullHelp",
  scheduler_error: "group.workflow.schedulerErrorHelp",
  budget_exhausted: "errors.budget_exhausted",
  repeated_operation: "errors.repeated_operation",
  agent_auth_failed: "errors.agent_auth_failed",
  agent_login_required: "errors.agent_login_required",
  agent_unavailable: "errors.agent_unavailable",
  agent_unconfirmed: "errors.agent_unconfirmed",
  agent_folder_required: "errors.agent_folder_required",
  agent_wsl_path_unsupported: "errors.agent_wsl_path_unsupported",
  agent_version_incompatible: "errors.agent_version_incompatible",
  agent_failed: "errors.agent_failed",
  agent_quota: "errors.agent_quota",
  agent_rate_limited: "errors.agent_rate_limited",
  agent_model_unavailable: "errors.agent_model_unavailable",
  coordinator_handed_over: "group.workflow.handedOverHelp",
  dispositions_exhausted: "group.workflow.handedOverHelp",
  merge_conflict: "group.workflow.mergeConflictHelp",
  merge_timeout: "group.workflow.mergeTimeoutHelp",
  merge_failed: "group.workflow.mergeFailedHelp",
  disposition_wake_failed: "group.workflow.coordinatorInterruptedHelp",
} as const;

const MERGE_REASONS = new Set(["merge_conflict", "merge_timeout", "merge_failed"]);

export function GroupWorkflowDecisionCard({
  message,
  embedded = false,
}: {
  message: Message;
  /**
   * Inside another card (the inbox): no frame, shadow or decision edge of its own; the content
   * lines up with the host card's text column and the actions sit left in one wrapping row.
   */
  embedded?: boolean;
}) {
  const usage = message.usage;
  const payload = usage && typeof usage === "object" && !Array.isArray(usage) ? usage : undefined;
  const parsed = GroupWorkflowDecisionSchema.safeParse(payload?.groupWorkflowDecision);
  const suggested = GroupWorkflowRecommendationSchema.safeParse(
    payload?.groupWorkflowRecommendedAction,
  ).data;
  const { peer } = useRpc();
  const { openBotPanel } = useNavigation();
  const changesLink = useChangesLink();
  const t = useT();
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [choice, setChoice] = useState<{
    messageId: string;
    action: "retry" | "reassign" | "accept";
  }>();
  const [owner, setOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"decisionError" | "stepActive">();
  const [membersError, setMembersError] = useState(false);
  const [resolved, setResolved] = useState<{
    action: GroupWorkflowDecision["resolution"];
    owner?: string;
  }>();
  const lifetime = useRef<AbortController | undefined>(undefined);
  const decision = parsed.success ? parsed.data : undefined;
  const decisionGroupId = decision?.groupId;
  const decisionState = decision?.state;
  const decisionOwnerBotId = decision?.ownerBotId;
  const finalReview = !!decision?.reviewSteps;
  useEffect(() => {
    const abort = new AbortController();
    lifetime.current = abort;
    setOwner("");
    setMembers([]);
    if (!peer || !decisionGroupId || decisionState === "resolved" || finalReview)
      return () => abort.abort();
    setMembersError(false);
    void Promise.all([
      peer.call(
        "groups.get",
        { groupId: decisionGroupId },
        { signal: abort.signal, timeoutMs: 10_000 },
      ),
      peer.call("bots.list", { limit: 200 }, { signal: abort.signal, timeoutMs: 10_000 }),
    ])
      .then(([group, bots]) => {
        if (abort.signal.aborted) return;
        const ids = new Set(group.members.map((member) => member.botId));
        const next = bots
          .filter((bot) => ids.has(bot.id) && bot.id !== decisionOwnerBotId)
          .map((bot) => ({ id: bot.id, name: bot.name }));
        setMembers(next);
      })
      .catch(() => {
        if (!abort.signal.aborted) setMembersError(true);
      });
    return () => abort.abort();
  }, [peer, decisionGroupId, decisionState, decisionOwnerBotId, finalReview]);
  const labels = useMemo(
    () => new Map(members.map((member) => [member.id, member.name])),
    [members],
  );
  if (!decision) return null;
  if (decision.state === "resolved" || resolved) {
    const action = decision.resolution ?? resolved?.action;
    const isMerge = MERGE_REASONS.has(decision.reasonCode ?? "");
    const summary =
      action === "retry" && isMerge
        ? t("group.workflow.mergeRetryRequested", { title: decision.title })
        : action
          ? t(`group.workflow.resolved.${action}`, {
              title: decision.title,
              name: decision.reassignedTo ?? resolved?.owner ?? t("group.member"),
            })
          : t("group.workflow.decisionResolved", { title: decision.title });
    const note = decision.note ?? (action === "accept" ? t("group.workflow.accept") : undefined);
    return (
      <section
        className={
          embedded
            ? `${styles.embeddedDecision} ${styles.embeddedResolved}`
            : `${styles.inlineCard} ${styles.cardHead} ${cardStyles.card}`
        }
        role="status"
      >
        {/* The host card already shows the item's mark. */}
        {!embedded && <IconTile icon="check" tone="green" size="sm" />}
        <span className={styles.planStep} title={summary}>
          <span className={styles.planCount}>{summary}</span>
        </span>
        {note && (
          <small className={`${styles.planStep} ${styles.hint}`} title={note}>
            <span className={styles.planCount}>{note}</span>
          </small>
        )}
      </section>
    );
  }
  // A run that stopped with a full context would only stop again on a plain retry.
  const contextFull = decision.reasonCode === "context_full" && !decision.confirmationRequired;
  const isMerge = MERGE_REASONS.has(decision.reasonCode ?? "");
  const submit = async (action: "retry" | "skip" | "reassign" | "accept") => {
    const signal = lifetime.current?.signal;
    if (!peer || !signal || signal.aborted || busy || (action === "reassign" && !owner)) return;
    setBusy(true);
    setError(undefined);
    try {
      await peer.call(
        "groups.workflow.resolve",
        {
          groupId: decision.groupId,
          workflowRunId: decision.workflowRunId,
          stepId: decision.stepId,
          action,
          ...(action === "reassign" ? { ownerBotId: owner } : {}),
          confirmed: true,
        },
        { signal, timeoutMs: 30_000 },
      );
      if (!signal.aborted) setResolved({ action, owner: labels.get(owner) });
    } catch (cause) {
      if (!signal.aborted)
        setError(
          cause instanceof RpcError && cause.message === "group_workflow_step_active"
            ? "stepActive"
            : "decisionError",
        );
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  const recommendation = finalReview
    ? "accept"
    : suggested === "accept" && decision.confirmationRequired
      ? "accept"
      : "retry";
  const selection = choice?.messageId === message.id ? choice.action : recommendation;
  const options = [
    ...(!finalReview
      ? [
          {
            action: "retry" as const,
            label: t(
              isMerge
                ? "group.workflow.retryMerge"
                : contextFull
                  ? "group.workflow.retryNarrower"
                  : "group.workflow.retry",
            ),
          },
          {
            action: "reassign" as const,
            // Once a member is picked the choice names them: 「换 小审 来做」.
            label: labels.get(owner)
              ? t("group.workflow.assignNamed", { name: labels.get(owner) ?? "" })
              : t("group.workflow.assignOther"),
          },
        ]
      : []),
    ...(decision.confirmationRequired || finalReview
      ? [
          {
            action: "accept" as const,
            label: t(finalReview ? "group.workflow.accept" : "group.workflow.reviewedAccept"),
          },
        ]
      : []),
  ];
  const description = contextFull
    ? t("group.workflow.contextFullHelp", {
        files: decision.reading || t("group.workflow.contextFullFiles"),
      })
    : t(
        finalReview
          ? "group.workflow.finalReviewHelp"
          : decision.confirmationRequired
            ? "group.workflow.confirmationHelp"
            : (reasonHelp[decision.reasonCode as keyof typeof reasonHelp] ??
              "group.workflow.blockedHelp"),
      );
  const controls = (
    <>
      {decision.note && <p className={styles.hint}>{decision.note}</p>}
      {decision.reviewSteps && (
        <ul>
          {decision.reviewSteps.map((step) => (
            <li key={step.stepId}>
              <b>{step.title}</b>
              {[...new Set(step.checks)].map((check) => (
                <p key={check}>{check}</p>
              ))}
            </li>
          ))}
        </ul>
      )}
      <fieldset className={styles.decisionChoices}>
        <legend>{t("group.workflow.decisionTitle")}</legend>
        {options.map((option) => (
          <label key={option.action}>
            <input
              type="radio"
              name={message.id}
              value={option.action}
              checked={selection === option.action}
              disabled={busy}
              onChange={() => setChoice({ messageId: message.id, action: option.action })}
            />
            {option.label}
            {option.action === recommendation && <small>{t("group.workflow.recommended")}</small>}
          </label>
        ))}
        {selection === "reassign" && (
          <select
            aria-label={t("group.workflow.chooseOwner")}
            value={owner}
            disabled={busy}
            onChange={(event) => setOwner(event.currentTarget.value)}
          >
            <option value="">{t("group.workflow.chooseOwner")}</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        )}
      </fieldset>
      {decision.reasonCode?.startsWith("agent_") && (
        <details>
          <summary>{t("approval.connectorDetails")}</summary>
          <Button variant="ghost" onClick={() => openBotPanel(decision.ownerBotId, "agent")}>
            {t("externalAgents.profile.settings")}
          </Button>
        </details>
      )}
      {error && <p role="alert">{t(`group.workflow.${error}`)}</p>}
      {membersError && selection === "reassign" && (
        <p role="alert">{t("group.workflow.membersError")}</p>
      )}
    </>
  );
  const skip = !finalReview
    ? { label: t("group.workflow.skip"), disabled: busy, onClick: () => void submit("skip") }
    : undefined;
  const changes =
    !finalReview && changesLink
      ? {
          label: t("group.workflow.viewChanges"),
          disabled: busy,
          onClick: () => changesLink.open({ scope: "uncommitted" }),
        }
      : undefined;
  const primary = {
    label: t("group.workflow.confirmChoice"),
    loading: busy,
    disabled: busy || (selection === "reassign" && !owner),
    onClick: () => void submit(selection),
  };
  return (
    <section
      className={embedded ? styles.embeddedDecision : styles.inlineCard}
      aria-label={t("group.workflow.decisionTitle")}
      data-chat-awaiting
      tabIndex={-1}
    >
      {embedded ? (
        <>
          <b>{decision.title}</b>
          <p className={styles.embeddedText}>{description}</p>
          {controls}
          <div className={styles.embeddedActions}>
            {skip && (
              <Button variant="ghost" disabled={skip.disabled} onClick={skip.onClick}>
                {skip.label}
              </Button>
            )}
            {changes && (
              <Button variant="secondary" disabled={changes.disabled} onClick={changes.onClick}>
                {changes.label}
              </Button>
            )}
            <Button loading={primary.loading} disabled={primary.disabled} onClick={primary.onClick}>
              {primary.label}
            </Button>
          </div>
        </>
      ) : (
        <ActionCard
          title={decision.title}
          description={description}
          tone="decision"
          icon={<IconTile icon="warning" tone="amber" size="sm" />}
          headerEnd={
            !finalReview ? t("group.workflow.attempt", { count: decision.attempt + 1 }) : undefined
          }
          dismiss={skip}
          alternate={changes}
          primary={primary}
        >
          {controls}
        </ActionCard>
      )}
    </section>
  );
}
