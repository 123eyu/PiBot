import type { Message } from "@pibot/protocol";
import {
  AppChoicePauseSchema,
  ExecutionStallSchema,
  UserQuestionPauseSchema,
} from "@pibot/protocol";
import { useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { AppChoiceCard } from "./AppChoiceCard.tsx";
import styles from "./execution.module.css";
import { UserQuestionCard } from "./UserQuestionCard.tsx";
import { useExecution } from "./workspace.tsx";

const reasons = [
  "approval",
  "blocked",
  "needs_user",
  "review",
  "checkpoint",
  "no_progress",
  "round_limit",
  "waiting_tasks",
  "check_blocked",
  "review_summary",
] as const;
export function MessageExecutionPause({ message }: { message: Message }) {
  const t = useT();
  const execution = useExecution();
  const usage = message.usage;
  if (message.role !== "assistant" || !usage || typeof usage !== "object" || Array.isArray(usage))
    return null;
  // A reply that was plain chat closed its task quietly, so its pause is not unfinished work.
  if (usage.quietChat === true) return null;
  const pause = usage.executionPause;
  if (!pause || typeof pause !== "object" || Array.isArray(pause)) return null;
  const question = UserQuestionPauseSchema.safeParse(pause);
  if (question.success) return <UserQuestionCard message={message} pause={question.data} />;
  const appChoice = AppChoicePauseSchema.safeParse(pause);
  if (appChoice.success) return <AppChoiceCard message={message} pause={appChoice.data} />;
  const reason = reasons.find((value) => value === pause.reason);
  if (!reason) return null;
  // An out-of-date pause is no longer waiting; its card already says why and what to do.
  if (reason === "approval" && pause.superseded === true) return null;
  const stall = ExecutionStallSchema.safeParse(pause.stall);
  const summary =
    reason === "checkpoint" &&
    typeof pause.groupPlanId === "string" &&
    pause.summary === "Group plan handed to the program / 群计划已交给程序"
      ? t("group.plan.handedToProgram")
      : typeof pause.summary === "string"
        ? pause.summary
        : "";
  // A pause is a band; stalls and hard stops are amber, routine hand-offs stay blue.
  const tone =
    stall.success ||
    pause.observation === "promised_without_tools" ||
    ["blocked", "no_progress", "round_limit", "check_blocked", "needs_user"].includes(reason)
      ? "warn"
      : "info";
  const text = `${
    stall.success
      ? t("execution.pause.stalledStep", { step: stall.data.index, title: stall.data.title })
      : pause.observation === "promised_without_tools"
        ? t("execution.pause.noToolExecution")
        : reason === "approval" && typeof pause.durationMs === "number"
          ? t("execution.pause.approvalResumed", { seconds: Math.floor(pause.durationMs / 1000) })
          : t(`execution.pause.${reason}`)
  }${summary ? ` ${summary}` : ""}`;
  const botId = message.botId ?? undefined;
  const canInspect = !!execution && !!botId;
  const showActions = tone === "warn" || reason === "waiting_tasks";
  return (
    <div className={styles.pauseBand} data-tone={tone} role="status">
      <span className={styles.pauseText}>{text}</span>
      {showActions && (
        <div className={styles.pauseActions}>
          {canInspect && (
            <Button
              variant="ghost"
              className={styles.compactAction}
              onClick={() =>
                tone === "warn" ? execution.revealPlan(botId) : execution.open(botId)
              }
            >
              {t(tone === "warn" ? "execution.pause.viewBlocker" : "agentWork.inSidePane")}
            </Button>
          )}
          {tone === "warn" && (
            <Button
              variant="secondary"
              className={styles.compactAction}
              onClick={(event) => {
                const input = event.currentTarget
                  .closest("main")
                  ?.querySelector<HTMLTextAreaElement>("[data-chat-composer-input]");
                if (!input || input.disabled) return;
                input.focus();
                input.scrollIntoView({ block: "nearest" });
              }}
            >
              {t("execution.pause.tryAgain")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
