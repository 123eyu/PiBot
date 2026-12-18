import { approvalCountdown } from "@pibot/client-core";
import { GroupWorkflowDecisionSchema, type InboxItem } from "@pibot/protocol";
import { useNavigation, useSettings, useWorkspace } from "@pibot/renderer-kit";
import { Button, Icon, OneLineText } from "@pibot/ui";
import { useEffect, useState } from "react";
import styles from "./execution.module.css";

type Attention = Extract<
  InboxItem,
  { kind: "approval" | "user_question" | "group_plan" | "group_plan_action" }
>;

export function useTaskAttention(conversationId?: string) {
  const { inbox } = useWorkspace();
  return inbox.filter((item): item is Attention => {
    if (!conversationId) return false;
    switch (item.kind) {
      case "approval":
      case "group_plan":
        return item.conversationId === conversationId;
      case "user_question":
      case "group_plan_action":
        return item.message.conversationId === conversationId;
      default:
        return false;
    }
  });
}

function TimeLeft({ expiresAt }: { expiresAt: string }) {
  const { t } = useSettings();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return (
    <time dateTime={expiresAt}>
      {t("execution.attentionTime", { countdown: approvalCountdown(seconds) })}
    </time>
  );
}

export function TaskAttention({
  conversationId,
  groupId,
  close,
  thread = false,
}: {
  conversationId?: string;
  groupId?: string;
  close(): void;
  thread?: boolean;
}) {
  const items = useTaskAttention(conversationId);
  const { navigate } = useNavigation();
  const { language, t } = useSettings();
  const { bots } = useWorkspace();
  if (!items.length || !conversationId) return null;
  return (
    <section
      className={styles.attention}
      data-tasks-attention
      aria-label={t("execution.attentionCount", { count: items.length })}
    >
      {items.map((item) => {
        const approval = item.kind === "approval" ? item.approval : undefined;
        const message = "message" in item ? item.message : undefined;
        const plan = item.kind === "group_plan" ? item : undefined;
        const usage = item.kind === "group_plan_action" ? item.message.usage : undefined;
        const decision = GroupWorkflowDecisionSchema.safeParse(
          usage && typeof usage === "object" && !Array.isArray(usage)
            ? usage.groupWorkflowDecision
            : undefined,
        ).data;
        const botId =
          approval?.botId ??
          decision?.ownerBotId ??
          message?.botId ??
          plan?.origin?.botId ??
          undefined;
        const bot = bots.find((candidate) => candidate.id === botId);
        const title = approval
          ? (approval.localized?.[language === "zh" ? "zh" : "en"].title ?? approval.title)
          : item.kind === "user_question"
            ? item.pause.question.prompt
            : (decision?.title ?? plan?.card.plan.name ?? t("execution.questionTitle"));
        const messageId = approval?.messageId ?? message?.id ?? plan?.messageId;
        return (
          <div key={item.cursor} className={styles.attentionRow}>
            <Icon name="warning" size={15} className={styles.attentionIcon} />
            <div>
              <OneLineText>{bot ? `${bot.name} · ${title}` : title}</OneLineText>
              {approval && <TimeLeft expiresAt={approval.expiresAt} />}
            </div>
            {messageId && (groupId || botId) && (
              <Button
                variant="ghost"
                onClick={() => {
                  close();
                  navigate({
                    name: "chat",
                    ...(groupId ? { groupId } : { botId }),
                    ...(thread ? { threadId: conversationId } : { topicId: conversationId }),
                    focus: {
                      messageId,
                      ...(approval?.toolCallId ? { toolCallId: approval.toolCallId } : {}),
                    },
                    ...(groupId && approval ? { approvalFocus: { id: approval.id } } : {}),
                  });
                }}
              >
                {t("execution.handleAttention")}
              </Button>
            )}
          </div>
        );
      })}
    </section>
  );
}
