import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import { useOfflineEngine } from "../../offline/OfflineProvider.tsx";
import { useSharedText } from "../../runtime/context.tsx";
import { Button } from "../../ui/controls.tsx";
import { FallbackCard } from "../offline/FallbackCard.tsx";
import { RunnerExecutionView } from "../offline/RunnerExecutionView.tsx";
import { NowRow } from "./NowSections.tsx";

export function PhoneWaiting({ empty }: { empty: ReactNode }) {
  const engine = useOfflineEngine();
  const router = useRouter();
  const t = useSharedText();
  const pendingRunner = useSyncExternalStore(
    engine.subscribe,
    () => engine.getSnapshot().runnerApproval?.id,
  );
  const pendingFallback = useSyncExternalStore(
    engine.subscribe,
    () => engine.getSnapshot().fallbackApproval,
  );
  const topics = useSyncExternalStore(engine.subscribe, () => engine.getSnapshot().topics);
  const offline = useSyncExternalStore(engine.subscribe, () => engine.getSnapshot().unreachable);
  const activeKey = useSyncExternalStore(engine.subscribe, () => engine.getSnapshot().live?.key);
  const { live, manifest } = engine.getSnapshot();
  const questions = offline
    ? Object.entries(topics).flatMap(([key, topic]) => {
        const last = topic.messages.at(-1);
        return key !== activeKey && topic.state === "open" && last?.question
          ? [{ topic, message: last, question: last.question }]
          : [];
      })
    : [];
  if (!pendingRunner && !pendingFallback && !questions.length) return empty;
  return (
    <>
      {pendingRunner && live && <RunnerExecutionView botId={live.botId} approvalOnly />}
      {pendingFallback && <FallbackCard runKey={pendingFallback.key} />}
      {questions.map(({ topic, message, question }) => {
        const bot = manifest?.bots.find((item) => item.id === topic.botId);
        const group = manifest?.groups.find((item) => item.id === topic.groupId);
        return (
          <NowRow
            key={message.clientId}
            title={t("nowView.waiting.user_question")}
            details={[group?.name ?? bot?.name, question.prompt]}
            action={
              <Button
                title={t("nowView.open")}
                onPress={() =>
                  router.push({
                    pathname: "/conversation/[kind]/[id]",
                    params: {
                      kind: topic.groupId ? "group" : "bot",
                      id: topic.groupId ?? topic.botId,
                      ...(topic.groupId ? {} : { topic: topic.joinTopicId ?? topic.id }),
                    },
                  })
                }
              />
            }
          />
        );
      })}
    </>
  );
}
