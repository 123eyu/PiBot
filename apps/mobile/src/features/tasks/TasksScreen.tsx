import { useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useLinkState, useText } from "../../runtime/context.tsx";
import { useColors } from "../../theme/use-theme.ts";
import { Button, ErrorLine, FootNote, SectionTitle } from "../../ui/controls.tsx";
import { HeaderPill, OfflineBanner, TabHeader } from "../../ui/headers.tsx";
import { Sheet, SheetText, SheetTitle } from "../../ui/sheet.tsx";
import { useTabBarInset } from "../../ui/tab-bar.tsx";
import { useToast } from "../../ui/toast.tsx";
import { useConversations } from "../conversations/conversations-context.tsx";
import { routineRuns } from "./counts.ts";
import { FallbackTasks } from "./FallbackTasks.tsx";
import type { RoutineRun } from "./pages.ts";
import { RoutinesSection } from "./RoutinesSection.tsx";
import { RoutineRow, Rows } from "./TaskRows.tsx";
import { useTaskCenter } from "./tasks-context.tsx";

/** Routines tab: clean schedule list with per-routine toggles, weekly savings and pause controls. */
export function TasksScreen() {
  const colors = useColors(),
    t = useText(),
    toast = useToast(),
    router = useRouter(),
    mobile = useLinkState(),
    tasks = useTaskCenter(),
    conversations = useConversations(),
    tabInset = useTabBarInset();
  const [pauseOpen, setPauseOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const online = mobile.status === "online";
  const disabled = !online || tasks.write.busy;
  const center = tasks.center;
  const routines = routineRuns(center);
  const paused = !!center?.pausedUntil && Date.parse(center.pausedUntil) > Date.now();
  const routineCount = center?.routineList?.length ?? center?.checkRoutines?.length ?? 0;

  const act = async (work: Promise<unknown>, message: MobileKey) => {
    if ((await work) !== undefined) toast(t(message));
  };

  const routineRow = (run: RoutineRun) => (
    <RoutineRow
      run={run}
      disabled={disabled}
      onRunNow={() => run.routineId && void act(tasks.runNow(run.routineId), "ranNowToast")}
      onOpen={() =>
        router.push({ pathname: "/task/[kind]/[id]", params: { kind: "routine", id: run.id } })
      }
    />
  );

  const error = tasks.write.error ?? tasks.action.error;
  const subtitle = paused
    ? t("routinesSubtitlePaused")
    : routineCount > 0
      ? t(routineCount === 1 ? "routinesSubtitle.one" : "routinesSubtitle", {
          count: routineCount,
        })
      : t("routinesSubtitleEmpty");
  const mainBot =
    conversations.rows.find((row) => row.kind === "bot" && row.main) ??
    conversations.rows.find((row) => row.kind === "bot");

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader
        title={t("tasks")}
        tab="tasks"
        subtitle={subtitle}
        actions={
          <>
            <HeaderPill
              icon={paused ? "play" : "pause"}
              label={t(paused ? "resumeAll" : "pauseAll")}
              disabled={disabled}
              onPress={() =>
                paused ? void act(tasks.resume(), "resumedAllToast") : setPauseOpen(true)
              }
            />
            <HeaderPill
              icon="plus"
              label={t("routinesAddTitle")}
              onPress={() => setAddOpen(true)}
            />
          </>
        }
      />
      <ScrollView
        contentContainerStyle={{ paddingBottom: tabInset }}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={() => void tasks.load()}
            tintColor={colors.text2}
          />
        }
      >
        {!online && (
          <View style={{ marginHorizontal: 16, marginTop: 2, marginBottom: 8 }}>
            <OfflineBanner text={t("tasksOffline")} />
          </View>
        )}
        <ErrorLine text={error && t(error)} />
        {routines.active.length > 0 && (
          <>
            <SectionTitle title={t("sectionActiveCount", { count: routines.active.length })} />
            <Rows
              rows={routines.active}
              empty={t("noActive")}
              keyOf={(run) => run.id}
              render={routineRow}
            />
          </>
        )}
        <RoutinesSection
          center={center}
          tasks={tasks}
          disabled={disabled}
          act={act}
          pauseOpen={pauseOpen}
          onClosePause={() => setPauseOpen(false)}
        />
        <FallbackTasks />
        <FootNote text={t("tasksFoot")} />
      </ScrollView>

      <Sheet visible={addOpen} onClose={() => setAddOpen(false)}>
        <SheetTitle text={t("routinesAddTitle")} />
        <SheetText text={t("routinesAddHint")} />
        {mainBot && (
          <Button
            size="lg"
            variant="prim"
            title={t("routinesAddAction")}
            onPress={() => {
              setAddOpen(false);
              router.push(`/conversation/bot/${mainBot.id}`);
            }}
          />
        )}
        <Button size="lg" variant="ghost" title={t("close")} onPress={() => setAddOpen(false)} />
      </Sheet>
    </View>
  );
}
