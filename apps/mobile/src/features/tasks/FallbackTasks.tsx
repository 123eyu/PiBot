import { useEffect, useState } from "react";
import { View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useOffline, useOfflineEngine } from "../../offline/OfflineProvider.tsx";
import { useText } from "../../runtime/context.tsx";
import { Button, FootNote, SectionTitle } from "../../ui/controls.tsx";
import { useTimeText } from "../../ui/time.ts";
import { Rows, TaskItem } from "./TaskRows.tsx";

/** Seconds left before a host that came back takes the queued tasks. */
function useCountdown(until: string | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return until ? Math.max(0, Math.ceil((Date.parse(until) - now) / 1000)) : 0;
}

/**
 * Two sections of the Tasks tab while the phone stands in for its hosts: tasks waiting for a host
 * (cancellable until it takes them) and routines that ran, or were missed, on the phone. Both are
 * hidden when empty, so the tab looks as before for anyone who never needed them.
 */
export function FallbackTasks() {
  const offline = useOffline(),
    engine = useOfflineEngine(),
    t = useText(),
    time = useTimeText();
  const waiting = offline.queue.filter(
    (item) => item.state === "waiting" || item.state === "starting",
  );
  const starting = waiting.find((item) => item.state === "starting")?.startAt;
  const seconds = useCountdown(starting);
  const runs = [...offline.phoneRuns].reverse().slice(0, 20);
  const name = (botId?: string, groupId?: string) =>
    groupId
      ? (offline.fallback?.groups.find((group) => group.id === groupId)?.name ?? "")
      : (offline.manifest?.bots.find((bot) => bot.id === botId)?.name ?? "");
  const lookOf = (botId: string | undefined) => {
    const bot = offline.manifest?.bots.find((row) => row.id === botId);
    return bot
      ? { name: bot.name, shape: bot.avatarShape, color: bot.avatarColor, eyes: bot.avatarEyes }
      : undefined;
  };
  return (
    <>
      {waiting.length > 0 && (
        <>
          <SectionTitle title={t("fallbackWaitingTitle")} />
          {starting && (
            <View style={{ marginHorizontal: 16, gap: 8 }}>
              <FootNote text={t("fallbackStarting", { seconds })} />
              <Button title={t("fallbackStartNow")} onPress={() => engine.releaseNow()} />
            </View>
          )}
          <Rows
            rows={waiting}
            empty=""
            keyOf={(item) => item.clientId}
            render={(item) => (
              <TaskItem
                look={lookOf(item.botId)}
                title={item.task}
                state={{
                  kind: item.state === "starting" ? "run" : "wait",
                  label: t("fallbackWaitingTitle"),
                }}
                meta={[
                  name(item.botId, item.groupId),
                  item.needs.map((need) => t(`fallbackNeed_${need}` as MobileKey)).join("、"),
                  time.stamp(item.createdAt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                action={
                  <Button
                    title={t("fallbackCancelTask")}
                    onPress={() => void engine.cancelQueued(item.clientId)}
                  />
                }
              />
            )}
          />
          <FootNote text={t("fallbackWaitingNote")} />
        </>
      )}
      {runs.length > 0 && (
        <>
          <SectionTitle title={t("fallbackPhoneRunsTitle")} />
          <Rows
            rows={runs}
            empty=""
            keyOf={(run) => run.key}
            render={(run) => (
              <TaskItem
                look={lookOf(run.botId)}
                title={run.name}
                state={{
                  kind:
                    run.status === "ran"
                      ? "done"
                      : run.status === "partial"
                        ? "wait"
                        : run.status === "missed"
                          ? "paused"
                          : "fail",
                  label: t(
                    run.status === "ran"
                      ? "fallbackRunRan"
                      : run.status === "partial"
                        ? "fallbackRunPartial"
                        : run.status === "missed"
                          ? "fallbackRunMissed"
                          : "fallbackRunFailed",
                  ),
                }}
                meta={[
                  time.stamp(run.due),
                  run.rerun === "requested"
                    ? t("fallbackRerunRequested")
                    : run.rerun === "done"
                      ? t("fallbackRerunDone")
                      : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                action={
                  run.rerun === "offered" ? (
                    <Button
                      title={t("fallbackRerun")}
                      onPress={() => void engine.requestRerun(run.key)}
                    />
                  ) : undefined
                }
              />
            )}
          />
        </>
      )}
    </>
  );
}
