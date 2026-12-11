import { isIndefinitePause } from "@pibot/protocol";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { useText } from "../../runtime/context.tsx";
import { confirmLocally } from "../../runtime/local-auth.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Button, ListCard, SectionTitle, Separator } from "../../ui/controls.tsx";
import { OptionRow, Sheet, SheetTitle } from "../../ui/sheet.tsx";
import { useTimeText } from "../../ui/time.ts";
import { useConversations } from "../conversations/conversations-context.tsx";
import { botLook } from "../conversations/model.ts";
import { type CheckAccessCard, CheckAccessSheet } from "./CheckAccessSheet.tsx";
import {
  latestByRoutine,
  type RoutineCheckEntry,
  type RoutineRun,
  type TaskCenter,
} from "./pages.ts";
import { CheckOnlyRoutineRow, RoutineRow, Rows } from "./TaskRows.tsx";
import type { PauseLength, useTasks } from "./use-tasks.ts";

type Act = (
  work: Promise<unknown>,
  message:
    | "pausedAllToast"
    | "resumedAllToast"
    | "ranNowToast"
    | "retriedCheckToast"
    | "pausedRoutineToast"
    | "allowedCheckAccessToast",
) => Promise<void>;
const lengths: [PauseLength, "pauseHour" | "pauseDay" | "pauseWeek"][] = [
  ["hour", "pauseHour"],
  ["day", "pauseDay"],
  ["week", "pauseWeek"],
];
/** Routines: latest run per routine, run now, and pause/resume all (single toggles stay on the computer). */
export function RoutinesSection({
  center,
  tasks,
  disabled,
  act,
}: {
  center: TaskCenter | undefined;
  tasks: ReturnType<typeof useTasks>;
  disabled: boolean;
  act: Act;
}) {
  const router = useRouter();
  const conversations = useConversations();
  const colors = useColors(),
    t = useText(),
    time = useTimeText();
  const [pausing, setPausing] = useState(false);
  const [accessFor, setAccessFor] = useState<{ routineId: string; card: CheckAccessCard }>();
  const allowAccess = (entry: RoutineCheckEntry | undefined) =>
    entry?.access?.status === "confirm"
      ? () => setAccessFor({ routineId: entry.routineId, card: entry.access as CheckAccessCard })
      : undefined;
  const paused = !!center?.pausedUntil && Date.parse(center.pausedUntil) > Date.now();
  // The list holds routines that ran in the window plus check-first routines active today without wakes.
  const latestRuns = latestByRoutine(center?.routines ?? []);
  const seenRoutineIds = new Set(
    latestRuns.map((run) => run.routineId).filter((id): id is string => !!id),
  );
  const checkEntryById = new Map(
    (center?.checkRoutines ?? []).map((entry) => [entry.routineId, entry]),
  );
  type RoutineListEntry =
    | { kind: "run"; run: RoutineRun }
    | { kind: "check"; entry: RoutineCheckEntry };
  const rows: RoutineListEntry[] = [
    ...latestRuns.map((run): RoutineListEntry => ({ kind: "run", run })),
    ...(center?.checkRoutines ?? [])
      .filter((entry) => !seenRoutineIds.has(entry.routineId))
      .map((entry): RoutineListEntry => ({ kind: "check", entry })),
  ];
  const next = center?.next;
  // time.list() is for past times (it already is the clock today), so future times get their own.
  const dayClock = (iso: string) => {
    const date = new Date(iso);
    return date.toDateString() === new Date().toDateString()
      ? time.clock(iso)
      : `${date.getMonth() + 1}/${date.getDate()} ${time.clock(iso)}`;
  };
  const pause = async (length: PauseLength) => {
    setPausing(false);
    await act(tasks.pause(length), "pausedAllToast");
  };
  return (
    <>
      <SectionTitle
        title={t("sectionRoutines")}
        right={
          <Button
            icon={paused ? "play" : "pause"}
            title={t(paused ? "resumeAll" : "pauseAll")}
            disabled={disabled}
            onPress={() =>
              paused ? void act(tasks.resume(), "resumedAllToast") : setPausing(true)
            }
          />
        }
      />
      {paused && center?.pausedUntil && (
        <Text
          style={{ paddingHorizontal: 20, paddingBottom: 8, fontSize: 12.5, color: colors.warn }}
        >
          {isIndefinitePause(center.pausedUntil)
            ? t("pausedIndefinitely")
            : t("pausedUntil", {
                time: dayClock(center.pausedUntil),
              })}
        </Text>
      )}
      <Rows
        rows={rows}
        empty={
          next
            ? t("noRoutineRunsNext", { name: next.name, time: dayClock(next.at) })
            : t("noRoutineRuns")
        }
        keyOf={(item) => (item.kind === "run" ? item.run.id : `check:${item.entry.routineId}`)}
        render={(item) => {
          if (item.kind === "check") {
            const bot = conversations.bots.get(item.entry.botId);
            return (
              <CheckOnlyRoutineRow
                entry={item.entry}
                botName={bot?.name}
                look={bot ? botLook(bot) : undefined}
                disabled={disabled || paused}
                onRunNow={() => void act(tasks.runNow(item.entry.routineId), "ranNowToast")}
                onRetryCheck={() =>
                  void act(tasks.retryCheck(item.entry.routineId), "retriedCheckToast")
                }
                onPauseRoutine={() =>
                  void act(tasks.pauseRoutine(item.entry.routineId), "pausedRoutineToast")
                }
                onAllowAccess={allowAccess(item.entry)}
              />
            );
          }
          const run = item.run;
          const checkSummary = run.routineId ? center?.checkSummaries?.[run.routineId] : undefined;
          const checkEntry = run.routineId ? checkEntryById.get(run.routineId) : undefined;
          return (
            <RoutineRow
              run={run}
              checkSummary={checkSummary}
              routineEnabled={checkEntry?.enabled ?? true}
              disabled={disabled || paused}
              onRunNow={() => run.routineId && void act(tasks.runNow(run.routineId), "ranNowToast")}
              onRetryCheck={
                run.routineId
                  ? () => void act(tasks.retryCheck(run.routineId as string), "retriedCheckToast")
                  : undefined
              }
              onPauseRoutine={
                run.routineId
                  ? () =>
                      void act(tasks.pauseRoutine(run.routineId as string), "pausedRoutineToast")
                  : undefined
              }
              onAllowAccess={allowAccess(checkEntry)}
              onOpen={() =>
                router.push({
                  pathname: "/task/[kind]/[id]",
                  params: { kind: "routine", id: run.id },
                })
              }
            />
          );
        }}
      />
      <Text
        style={{
          paddingHorizontal: 20,
          paddingTop: 8,
          fontSize: 12.5,
          lineHeight: 19,
          color: colors.text2,
        }}
      >
        {t("routineDesktop")}
      </Text>
      <CheckAccessSheet
        card={accessFor?.card}
        disabled={disabled}
        onClose={() => setAccessFor(undefined)}
        onAllow={() => {
          const routineId = accessFor?.routineId;
          setAccessFor(undefined);
          if (routineId)
            void act(
              tasks.allowCheckAccess(routineId, (signal) =>
                confirmLocally(t("unlockCheckAccess"), t("cancel"), signal),
              ),
              "allowedCheckAccessToast",
            );
        }}
      />
      <Sheet visible={pausing} onClose={() => setPausing(false)}>
        <SheetTitle text={t("pauseTitle")} />
        <ListCard flush>
          {lengths.map(([length, label], index) => (
            <View key={length}>
              {index > 0 && <Separator />}
              <OptionRow title={t(label)} disabled={disabled} onPress={() => void pause(length)} />
            </View>
          ))}
        </ListCard>
        <Button size="lg" variant="ghost" title={t("cancel")} onPress={() => setPausing(false)} />
      </Sheet>
    </>
  );
}
