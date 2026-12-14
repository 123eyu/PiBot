import type { TranslationKey } from "@pibot/i18n";
import {
  type GroupWorkflowDecision,
  GroupWorkflowDecisionSchema,
  GroupWorkflowRecommendationSchema,
  type Message,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useLinkState, useRuntime, useSharedText, useText } from "../../../runtime/context.tsx";
import { useAction } from "../../../runtime/use-action.ts";
import { radius, space, type } from "../../../theme/scale.ts";
import { useColors } from "../../../theme/use-theme.ts";
import { Banner, Button, ListCard } from "../../../ui/controls.tsx";
import { Icon } from "../../../ui/icons.tsx";
import { Radio } from "../../../ui/sheet.tsx";
import { useToast } from "../../../ui/toast.tsx";
import { useConversations } from "../../conversations/conversations-context.tsx";
import { ResultLine } from "./cards.tsx";

const MERGE_REASONS = new Set(["merge_conflict", "merge_timeout", "merge_failed"]);

const reasonHelp: Record<string, TranslationKey> = {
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
};

type ChoiceAction = "retry" | "reassign" | "accept";

function isOlderHostRefusal(error: unknown) {
  return (
    error instanceof RpcError &&
    ((error.code === RpcErrorCodes.invalidParams &&
      error.message === "remote_parameter_unavailable") ||
      error.code === RpcErrorCodes.methodNotFound ||
      error.code === RpcErrorCodes.unsupported)
  );
}

/**
 * Single-choice group workflow step decision card, matching the desktop card and staying backward
 * compatible with older computers that only permit Retry or omit the recommended-action hint.
 */
export function GroupWorkflowDecisionCard({
  message,
  groupId,
  flush = false,
  onResolved,
  onOpenChat,
}: {
  message: Message;
  groupId?: string;
  flush?: boolean;
  onResolved?: () => void;
  onOpenChat?: () => void;
}) {
  const usage = message.usage;
  const payload = usage && typeof usage === "object" && !Array.isArray(usage) ? usage : undefined;
  const parsed = GroupWorkflowDecisionSchema.safeParse(payload?.groupWorkflowDecision);
  const suggested = GroupWorkflowRecommendationSchema.safeParse(
    payload?.groupWorkflowRecommendedAction,
  ).data;
  const decision = parsed.success ? parsed.data : undefined;
  if (!decision || (groupId && decision.groupId !== groupId)) return null;
  return (
    <DecisionBody
      key={message.id}
      messageId={message.id}
      decision={decision}
      suggested={suggested}
      flush={flush}
      onResolved={onResolved}
      onOpenChat={onOpenChat}
    />
  );
}

function DecisionBody({
  messageId,
  decision,
  suggested,
  flush,
  onResolved,
  onOpenChat,
}: {
  messageId: string;
  decision: GroupWorkflowDecision;
  suggested?: "retry" | "accept";
  flush: boolean;
  onResolved?: () => void;
  onOpenChat?: () => void;
}) {
  const colors = useColors(),
    t = useText(),
    shared = useSharedText(),
    toast = useToast(),
    runtime = useRuntime(),
    conversations = useConversations(),
    { peer, selectedId, status } = useLinkState();
  const online = status === "online";
  const finalReview = !!decision.reviewSteps;
  const isMerge = MERGE_REASONS.has(decision.reasonCode ?? "");
  // A run that stopped with a full context would only stop again on a plain retry.
  const contextFull = decision.reasonCode === "context_full" && !decision.confirmationRequired;
  const recommendation: "retry" | "accept" = finalReview
    ? "accept"
    : suggested === "accept" && decision.confirmationRequired
      ? "accept"
      : "retry";
  const [selection, setSelection] = useState<ChoiceAction>(recommendation);
  const [owner, setOwner] = useState("");
  const [fetchedMembers, setFetchedMembers] = useState<{ id: string; name: string }[]>();
  const [olderHost, setOlderHost] = useState(false);
  const [submitError, setSubmitError] = useState<"decisionError" | "stepActive">();
  const [resolved, setResolved] = useState<{
    action: GroupWorkflowDecision["resolution"];
    owner?: string;
  }>();
  const action = useAction(
    selectedId && `${selectedId}:${decision.workflowRunId}:${decision.stepId}:${messageId}`,
    peer,
  );

  // Pull member list from the cached conversation first, falling back to groups.get if needed.
  const cachedMembers = useMemo(() => {
    const entry = conversations.find("group", decision.groupId);
    const ids = entry?.memberIds ?? [];
    return ids
      .filter((id) => id !== decision.ownerBotId)
      .flatMap((id) => {
        const bot = conversations.bots.get(id);
        return bot ? [{ id: bot.id, name: bot.name }] : [];
      });
  }, [conversations, decision.groupId, decision.ownerBotId]);

  useEffect(() => {
    if (
      !online ||
      !peer ||
      decision.state === "resolved" ||
      finalReview ||
      cachedMembers.length > 0
    )
      return;
    const abort = new AbortController();
    void runtime
      .call("groups.get", { groupId: decision.groupId }, abort.signal, 10_000)
      .then((group) => {
        if (abort.signal.aborted) return;
        const next = group.members
          .filter((member) => member.botId !== decision.ownerBotId)
          .map((member) => ({
            id: member.botId,
            name: conversations.bots.get(member.botId)?.name ?? t("gpMember"),
          }));
        setFetchedMembers(next);
      })
      .catch(() => {
        // Non-fatal: retry and skip stay available even if member names could not be refreshed.
      });
    return () => abort.abort();
  }, [
    online,
    peer,
    runtime,
    decision.groupId,
    decision.ownerBotId,
    decision.state,
    finalReview,
    cachedMembers.length,
    conversations.bots,
    t,
  ]);

  const members = cachedMembers.length > 0 ? cachedMembers : (fetchedMembers ?? []);
  const ownerName = members.find((member) => member.id === owner)?.name;

  if (decision.state === "resolved" || resolved) {
    const resolution = decision.resolution ?? resolved?.action;
    const summary =
      resolution === "retry" && isMerge
        ? shared("group.workflow.mergeRetryRequested", { title: decision.title })
        : resolution
          ? shared(`group.workflow.resolved.${resolution}` as TranslationKey, {
              title: decision.title,
              name: decision.reassignedTo ?? resolved?.owner ?? shared("group.member"),
            })
          : shared("group.workflow.decisionResolved", { title: decision.title });
    const note =
      decision.note ?? (resolution === "accept" ? shared("group.workflow.accept") : undefined);
    const content = (
      <View style={{ paddingVertical: 10, paddingHorizontal: 14, gap: 4 }}>
        <ResultLine icon="check" ok text={summary} />
        {!!note && <Text style={[type.caption, { color: colors.text2 }]}>{note}</Text>}
      </View>
    );
    return flush ? (
      <ListCard flush raised style={{ alignSelf: "stretch" }}>
        {content}
      </ListCard>
    ) : (
      <ListCard>{content}</ListCard>
    );
  }

  const options: { action: ChoiceAction; label: string }[] = [
    ...(!finalReview
      ? [
          {
            action: "retry" as const,
            label: shared(
              isMerge
                ? "group.workflow.retryMerge"
                : contextFull
                  ? "group.workflow.retryNarrower"
                  : "group.workflow.retry",
            ),
          },
          ...(!olderHost
            ? [
                {
                  action: "reassign" as const,
                  label: shared("group.workflow.assignOther"),
                },
              ]
            : []),
        ]
      : []),
    ...((decision.confirmationRequired || finalReview) && !olderHost
      ? [
          {
            action: "accept" as const,
            label: shared(finalReview ? "group.workflow.accept" : "group.workflow.reviewedAccept"),
          },
        ]
      : []),
  ];

  const description = contextFull
    ? shared("group.workflow.contextFullHelp", {
        files: decision.reading || shared("group.workflow.contextFullFiles"),
      })
    : shared(
        finalReview
          ? "group.workflow.finalReviewHelp"
          : decision.confirmationRequired
            ? "group.workflow.confirmationHelp"
            : (reasonHelp[decision.reasonCode ?? ""] ?? "group.workflow.blockedHelp"),
      );

  const submit = async (chosen: "retry" | "skip" | "reassign" | "accept") => {
    if (!online || !peer || action.busy || (chosen === "reassign" && !owner)) return;
    setSubmitError(undefined);
    try {
      const response = await action.run((signal) =>
        runtime.call(
          "groups.workflow.resolve",
          {
            groupId: decision.groupId,
            workflowRunId: decision.workflowRunId,
            stepId: decision.stepId,
            action: chosen,
            ...(chosen === "reassign" ? { ownerBotId: owner } : {}),
            confirmed: true,
          },
          signal,
          30_000,
        ),
      );
      if (response?.ok) {
        setResolved({ action: chosen, owner: ownerName });
        toast(t("gpDecisionApplied"));
        onResolved?.();
      }
    } catch (error) {
      if (isOlderHostRefusal(error)) {
        // Older computers only admit Retry from paired phones; degrade cleanly instead of failing.
        setOlderHost(true);
        if (!finalReview) setSelection("retry");
        return;
      }
      setSubmitError(
        error instanceof RpcError && error.message === "group_workflow_step_active"
          ? "stepActive"
          : "decisionError",
      );
    }
  };

  const disabled = !online || action.busy;
  const activeSelection = olderHost && !finalReview ? "retry" : selection;
  const primaryDisabled =
    disabled || (activeSelection === "reassign" && !owner) || (olderHost && finalReview);

  return (
    <ListCard
      flush={flush}
      raised
      style={{
        alignSelf: "stretch",
        ...(flush ? {} : { marginHorizontal: space.page }),
      }}
    >
      <View
        style={{
          borderLeftWidth: 3,
          borderLeftColor: colors["action-card-decision"],
        }}
      >
        <View
          style={{
            backgroundColor: colors["action-card-header-bg"],
            paddingHorizontal: 14,
            paddingVertical: 11,
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 10,
          }}
        >
          <View
            style={{
              width: 24,
              height: 24,
              borderRadius: 12,
              backgroundColor: colors.warnBg,
              alignItems: "center",
              justifyContent: "center",
              marginTop: 1,
            }}
          >
            <Icon name="hand" color={colors["action-card-decision"]} size={14} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Text style={[type.rowTitle, { color: colors.text, flex: 1 }]} numberOfLines={2}>
                {decision.title}
              </Text>
              {!finalReview && (
                <Text style={[type.small, { color: colors.text2 }]}>
                  {shared("group.workflow.attempt", { count: decision.attempt + 1 })}
                </Text>
              )}
            </View>
            <Text style={[type.caption, { color: colors.text2 }]}>{description}</Text>
          </View>
        </View>

        <View style={{ padding: 14, gap: 10 }}>
          {!!decision.note && (
            <Text style={[type.caption, { color: colors.text2 }]}>{decision.note}</Text>
          )}
          {decision.reviewSteps && (
            <View style={{ gap: 6 }}>
              {decision.reviewSteps.map((step) => (
                <View
                  key={step.stepId}
                  style={{
                    backgroundColor: colors.tert,
                    borderRadius: radius.code,
                    padding: 10,
                    gap: 3,
                  }}
                >
                  <Text style={[type.caption, { color: colors.text, fontWeight: "600" }]}>
                    {step.title}
                  </Text>
                  {[...new Set(step.checks)].map((check) => (
                    <Text key={check} style={[type.caption, { color: colors.text2 }]}>
                      · {check}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          )}

          {olderHost && <Banner tone="warn" icon="laptop" text={t("gpDecisionOlderHost")} />}

          {options.length > 0 && (
            <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
              {options.map((option) => {
                const selected = activeSelection === option.action;
                return (
                  <Pressable
                    key={option.action}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected, disabled }}
                    disabled={disabled}
                    onPress={() => setSelection(option.action)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      minHeight: 44,
                      paddingVertical: 10,
                      paddingHorizontal: 12,
                      borderRadius: radius.row,
                      borderWidth: 1,
                      borderColor: selected ? colors.accent : colors.b2,
                      backgroundColor: selected
                        ? colors.accentBg
                        : pressed
                          ? colors.hover
                          : colors.card,
                    })}
                  >
                    <Radio on={selected} />
                    <Text style={[type.body, { flex: 1, color: colors.text }]}>{option.label}</Text>
                    {option.action === recommendation && (
                      <View
                        style={{
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: radius.pill,
                          backgroundColor: colors.tert,
                        }}
                      >
                        <Text style={[type.small, { color: colors.text2, fontWeight: "600" }]}>
                          {shared("group.workflow.recommended")}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>
          )}

          {activeSelection === "reassign" && !olderHost && (
            <View
              style={{
                backgroundColor: colors.tert,
                borderRadius: radius.row,
                padding: 10,
                gap: 6,
              }}
            >
              <Text style={[type.small, { color: colors.text2, fontWeight: "600" }]}>
                {shared("group.workflow.chooseOwner")}
              </Text>
              {members.length === 0 ? (
                <Text style={[type.caption, { color: colors.text2 }]}>
                  {shared("group.workflow.membersError")}
                </Text>
              ) : (
                members.map((member) => {
                  const chosen = owner === member.id;
                  return (
                    <Pressable
                      key={member.id}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: chosen, disabled }}
                      disabled={disabled}
                      onPress={() => setOwner(member.id)}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        minHeight: 38,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        borderRadius: radius.code,
                        backgroundColor: pressed ? colors.hover : "transparent",
                      })}
                    >
                      <Radio on={chosen} />
                      <Text style={[type.body, { color: colors.text, flex: 1 }]}>
                        {member.name}
                      </Text>
                    </Pressable>
                  );
                })
              )}
            </View>
          )}

          {submitError && (
            <Text accessibilityRole="alert" style={[type.caption, { color: colors.danger }]}>
              {shared(`group.workflow.${submitError}`)}
            </Text>
          )}

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              paddingTop: 4,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {onOpenChat && (
                <Button variant="ghost" title={t("openContext")} onPress={onOpenChat} />
              )}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {!finalReview && !olderHost && (
                <Button
                  title={shared("group.workflow.skip")}
                  disabled={disabled}
                  onPress={() => void submit("skip")}
                />
              )}
              {(!olderHost || !finalReview) && (
                <Button
                  variant="prim"
                  title={
                    olderHost && !finalReview
                      ? shared("group.workflow.retry")
                      : shared("group.workflow.confirmChoice")
                  }
                  disabled={primaryDisabled}
                  onPress={() => void submit(activeSelection)}
                />
              )}
            </View>
          </View>
        </View>
      </View>
    </ListCard>
  );
}
