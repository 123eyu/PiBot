import { localizedPlanStepTitle } from "@pibot/i18n";
import {
  GroupPlanCardSchema,
  type GroupWorkflowDecision,
  GroupWorkflowDecisionSchema,
  type Message,
  visibleTaskText,
} from "@pibot/protocol";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  useLanguage,
  useLinkState,
  useRuntime,
  useSharedText,
  useText,
} from "../../../runtime/context.tsx";
import { useAction } from "../../../runtime/use-action.ts";
import { type } from "../../../theme/scale.ts";
import { useColors } from "../../../theme/use-theme.ts";
import { Button, ListCard } from "../../../ui/controls.tsx";
import { Sheet, SheetLabel, SheetText, SheetTitle } from "../../../ui/sheet.tsx";
import { plainText } from "../../conversations/model.ts";

export function GroupPlanMessageCard({ message, groupId }: { message: Message; groupId: string }) {
  const t = useText(),
    shared = useSharedText(),
    language = useLanguage(),
    colors = useColors();
  const [open, setOpen] = useState(false);
  const usage = message.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  if (message.role === "assistant" && usage.groupWorkflowDecision) {
    const decision = GroupWorkflowDecisionSchema.safeParse(usage.groupWorkflowDecision);
    if (
      decision.success &&
      decision.data.groupId === groupId &&
      decision.data.state === "pending" &&
      decision.data.reviewSteps
    )
      return <FinalReviewFallback key={message.id} decision={decision.data} />;
  }
  const parsed = GroupPlanCardSchema.safeParse(usage.groupPlan);
  if (!parsed.success) return null;
  const { plan, status } = parsed.data;
  const state = t(
    status === "pending"
      ? "gpPlanPending"
      : status === "ready"
        ? "gpPlanReady"
        : status === "starting"
          ? "gpPlanStarting"
          : status === "modify"
            ? "gpPlanModify"
            : "gpPlanStarted",
  );
  return (
    <ListCard flush raised style={{ alignSelf: "stretch", padding: 12, gap: 6 }}>
      <Text style={[type.rowTitle, { color: colors.text }]} numberOfLines={2}>
        {shared("group.plan.title")} · {plan.name}
      </Text>
      <Text style={[type.caption, { color: colors.text2 }]}>{state}</Text>
      <Button
        title={t("gpOpenPlan")}
        style={{ alignSelf: "flex-end" }}
        onPress={() => setOpen(true)}
      />
      {open && (
        <Sheet visible onClose={() => setOpen(false)}>
          <SheetTitle text={plan.name} />
          <SheetText text={state} />
          {parsed.data.delivery?.folder && (
            <SheetText
              text={shared("group.plan.outputFolder", { folder: parsed.data.delivery.folder })}
            />
          )}
          {/* History can contain more than one plan; show the steps from this message. */}
          {plan.steps.map((step) => (
            <View key={step.id}>
              <SheetLabel text={localizedPlanStepTitle(step.title, language)} />
              {/* Planner tasks are Markdown; this sheet shows them as plain text. */}
              <SheetText text={plainText(visibleTaskText(step.task))} />
            </View>
          ))}
          <Button title={t("close")} onPress={() => setOpen(false)} />
        </Sheet>
      )}
    </ListCard>
  );
}

// The progress panel's Retry cannot accept a human review. Only the dedicated confirmation sends
// this decision, using the recorded review card and the active group's identity.
function FinalReviewFallback({ decision }: { decision: GroupWorkflowDecision }) {
  const t = useText();
  const shared = useSharedText();
  const runtime = useRuntime();
  const { peer, selectedId, status } = useLinkState();
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const action = useAction(
    selectedId && `${selectedId}:${decision.workflowRunId}:${decision.stepId}`,
    peer,
  );
  if (confirmed) return null;
  const accept = async () => {
    if (!peer || status !== "online" || !selectedId) return;
    const response = await action.run((signal) =>
      runtime.call(
        "groups.workflow.resolve",
        {
          groupId: decision.groupId,
          workflowRunId: decision.workflowRunId,
          stepId: decision.stepId,
          action: "accept",
          confirmed: true,
        },
        signal,
        30_000,
      ),
    );
    if (response?.ok) {
      setOpen(false);
      setConfirmed(true);
    }
  };
  return (
    <ListCard flush raised style={{ alignSelf: "stretch", padding: 12, gap: 6 }}>
      <SheetLabel text={decision.title} />
      <Button title={t("gpOpenPlan")} onPress={() => setOpen(true)} />
      {open && (
        <Sheet visible onClose={() => setOpen(false)}>
          <SheetTitle text={decision.title} />
          <SheetText text={shared("group.workflow.finalReviewHelp")} />
          {decision.reviewSteps?.map((step) => (
            <View key={step.stepId}>
              <SheetLabel text={step.title} />
              {[...new Set(step.checks)].map((check) => (
                <SheetText key={check} text={check} />
              ))}
            </View>
          ))}
          {action.error && <SheetText text={t(action.error)} />}
          <Button
            title={shared("group.workflow.accept")}
            disabled={action.busy || status !== "online"}
            onPress={() => void accept()}
          />
          <Button title={t("close")} onPress={() => setOpen(false)} />
        </Sheet>
      )}
    </ListCard>
  );
}
