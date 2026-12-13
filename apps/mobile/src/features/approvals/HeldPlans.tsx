import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useSharedText, useText } from "../../runtime/context.tsx";
import { radius, type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Button, ErrorLine, ListCard } from "../../ui/controls.tsx";
import { Radio } from "../../ui/sheet.tsx";
import { useToast } from "../../ui/toast.tsx";
import { useApprovals } from "./approvals-context.tsx";
import type { HeldChoice, HeldPlan } from "./held-plans.ts";

type Choice = HeldChoice;
/** The desktop card's options for each kind of wait, with the recommended option first. */
const OPTIONS: Record<HeldPlan["progress"]["choice"]["kind"], readonly Choice[]> = {
  replan_limit: ["continue", "new_plan"],
  fix_skipped: ["accept", "stop"],
};
const LABEL: Record<Choice, MobileKey> = {
  continue: "gpHeldContinue",
  new_plan: "gpHeldNewPlan",
  accept: "gpHeldAccept",
  stop: "gpHeldStop",
};
const DONE: Record<Choice, MobileKey> = {
  continue: "gpHeldContinued",
  new_plan: "gpHeldNewPlanDone",
  accept: "gpHeldAccepted",
  stop: "gpHeldStopped",
};

function HeldPlanCard({
  plan,
  online,
  busy,
  onChoose,
  onOpenChat,
}: {
  plan: HeldPlan;
  online: boolean;
  busy: boolean;
  onChoose: (choice: Choice) => void;
  onOpenChat: () => void;
}) {
  const t = useText(),
    shared = useSharedText(),
    colors = useColors();
  const kind = plan.progress.choice.kind;
  const options = OPTIONS[kind];
  const recommended = options[0] as Choice;
  const [selected, setSelected] = useState<Choice>(recommended);
  const titles = new Map(plan.card.plan.steps.map((step) => [step.id, step.title]));
  const steps = plan.progress.choice.stepIds.map((id) => titles.get(id) ?? id).join(" · ");
  const disabled = !online || busy;
  return (
    <ListCard>
      <View style={{ borderLeftWidth: 3, borderLeftColor: colors["action-card-decision"] }}>
        <View style={{ padding: 14, gap: 10 }}>
          <View style={{ gap: 4 }}>
            <Text style={[type.small, { color: colors["action-card-decision"], fontWeight: "600" }]}>
              {t("gpHeldTitle")}
            </Text>
            <Text style={[type.rowTitle, { color: colors.text }]} numberOfLines={2}>
              {plan.card.plan.name}
            </Text>
            <Text style={[type.preview, { color: colors.text2 }]}>
              {kind === "replan_limit"
                ? t("gpHeldReplanLimit")
                : t("gpHeldFixSkipped", { steps })}
            </Text>
          </View>
          <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
            {options.map((choice) => {
              const active = selected === choice;
              return (
                <Pressable
                  key={choice}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: active, disabled }}
                  disabled={disabled}
                  onPress={() => setSelected(choice)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    minHeight: 44,
                    paddingVertical: 10,
                    paddingHorizontal: 12,
                    borderRadius: radius.row,
                    borderWidth: 1,
                    borderColor: active ? colors.accent : colors.b2,
                    backgroundColor: active
                      ? colors.accentBg
                      : pressed
                        ? colors.hover
                        : colors.card,
                  })}
                >
                  <Radio on={active} />
                  <Text style={[type.body, { flex: 1, color: colors.text }]}>
                    {t(LABEL[choice])}
                  </Text>
                  {choice === recommended && (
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
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingTop: 2,
            }}
          >
            <Button variant="ghost" title={t("openContext")} onPress={onOpenChat} />
            <Button
              variant="prim"
              title={shared("group.workflow.confirmChoice")}
              disabled={disabled}
              onPress={() => onChoose(selected)}
            />
          </View>
        </View>
      </View>
    </ListCard>
  );
}

/** The phone's inbox part for held plans: single-choice card matching desktop decisions. */
export function HeldPlans({ online }: { online: boolean }) {
  const t = useText(),
    toast = useToast(),
    router = useRouter(),
    held = useApprovals().held;
  if (!held.plans.length) return null;
  const choose = async (plan: HeldPlan, choice: Choice) => {
    const goal = await held.choose(plan, choice);
    if (goal === undefined) return;
    toast(t(DONE[choice]));
    // 新开计划: the group chat opens with the old goal in its input, to edit and send.
    if (choice === "new_plan")
      router.push({
        pathname: "/conversation/[kind]/[id]",
        params: { kind: "group", id: plan.groupId, ...(goal ? { draft: goal } : {}) },
      });
  };
  return (
    <>
      {held.plans.map((plan) => (
        <HeldPlanCard
          key={plan.progress.workflowRunId}
          plan={plan}
          online={online}
          busy={held.write.busy}
          onChoose={(choice) => void choose(plan, choice)}
          onOpenChat={() => router.push(`/conversation/group/${plan.groupId}`)}
        />
      ))}
      <ErrorLine text={held.write.error && t(held.write.error)} />
    </>
  );
}
