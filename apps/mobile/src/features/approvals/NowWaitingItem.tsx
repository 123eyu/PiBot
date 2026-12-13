import type { InboxItem } from "@pibot/protocol";
import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { useLinkState, useSharedText, useText } from "../../runtime/context.tsx";
import { space } from "../../theme/scale.ts";
import { Button, ErrorLine } from "../../ui/controls.tsx";
import { useQuestion } from "../chat/controls/use-question.ts";
import { QuestionCard } from "../chat/messages/cards.tsx";
import { GroupWorkflowDecisionCard } from "../chat/messages/GroupWorkflowDecisionCard.tsx";
import { NowRow } from "./NowSections.tsx";

export function NowWaitingItem({ item, refresh }: { item: InboxItem; refresh: () => void }) {
  const router = useRouter();
  const text = useText();
  const t = useSharedText();
  const { status } = useLinkState();
  const question = useQuestion(undefined);
  const [expanded, setExpanded] = useState(false);
  const origin = item.origin;
  const details = [origin?.groupName ?? origin?.botName, origin?.conversationTitle];
  if (item.kind === "connector_auth") details.push(item.name);
  if (item.kind === "provider") details.push(item.providerId);
  const groupId =
    item.kind === "group_plan" || item.kind === "group_plan_action"
      ? item.groupId
      : origin?.groupId;
  const topic =
    item.kind === "group_plan"
      ? item.conversationId
      : origin?.conversationKind !== "thread"
        ? origin?.conversationId
        : undefined;
  const botId = origin?.botId;
  const focus = item.kind === "group_plan" ? item.messageId : topic ? origin?.messageId : undefined;
  let open: (() => void) | undefined;
  if (item.kind === "user_question") {
    if (!expanded) details.push(item.pause.question.prompt);
    open = () => setExpanded(!expanded);
  } else if (item.kind === "routine_missed") {
    open = () =>
      router.push({ pathname: "/task/[kind]/[id]", params: { kind: "routine", id: item.run.id } });
  } else if (item.kind === "routine_trigger_error" || item.kind === "routines_paused_away") {
    if (item.kind === "routine_trigger_error") details.push(item.routine.name);
    open = () => router.push("/(tabs)/tasks");
  } else if (groupId || (botId && topic)) {
    open = () =>
      router.push({
        pathname: "/conversation/[kind]/[id]",
        params: {
          kind: groupId ? "group" : "bot",
          id: groupId ?? botId ?? "",
          ...(topic ? { topic } : {}),
          ...(focus ? { focus } : {}),
        },
      });
  }
  if (item.kind === "group_plan_action") {
    return (
      <GroupWorkflowDecisionCard
        message={item.message}
        groupId={item.groupId}
        onResolved={refresh}
        onOpenChat={open}
      />
    );
  }
  return (
    <>
      <NowRow
        title={t(`nowView.waiting.${item.kind}`)}
        details={open ? details : [...details, text("desktopOnly")]}
        action={
          open && (
            <Button title={expanded ? t("workspace.close") : t("nowView.open")} onPress={open} />
          )
        }
      />
      {item.kind === "user_question" && expanded && (
        <View style={{ paddingHorizontal: space.page, gap: 6 }}>
          <QuestionCard
            pause={item.pause}
            disabled={status !== "online" || question.action.busy}
            answered={question.answers[item.message.id]}
            onAnswer={(option, label) =>
              void question.answer(item.message, option, label).then((answered) => {
                if (answered) refresh();
              })
            }
          />
          <ErrorLine text={question.action.error && text(question.action.error)} />
        </View>
      )}
    </>
  );
}
