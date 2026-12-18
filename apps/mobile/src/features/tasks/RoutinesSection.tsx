import {
  routineCheckErrorText,
  routineCheckStatsLine,
  routineCheckSummaryText,
  routineCheckTotalsLine,
  routineCheckWeeklySavingsLine,
  routineScheduleText,
  runErrorText,
} from "@pibot/client-core";
import { isIndefinitePause, type RoutineCheckSummary } from "@pibot/protocol";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useLanguage, useSharedText, useStatusText, useText } from "../../runtime/context.tsx";
import { confirmLocally } from "../../runtime/local-auth.ts";
import { space, type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { type AvatarLook, BotAvatar } from "../../ui/avatar.tsx";
import { Button, ListCard, Separator, Switch } from "../../ui/controls.tsx";
import { OptionRow, Sheet, SheetLabel, SheetText, SheetTitle } from "../../ui/sheet.tsx";
import { useTimeText } from "../../ui/time.ts";
import { useConversations } from "../conversations/conversations-context.tsx";
import { botLook } from "../conversations/model.ts";
import { type CheckAccessCard, CheckAccessSheet } from "./CheckAccessSheet.tsx";
import {
  type ListedRoutine,
  latestByRoutine,
  type RoutineCheckEntry,
  type RoutineRun,
  type TaskCenter,
} from "./pages.ts";
import type { PauseLength, useTasks } from "./use-tasks.ts";

export type RoutineAct = (work: Promise<unknown>, message: MobileKey) => Promise<void>;

const lengths: [PauseLength, "pauseHour" | "pauseDay" | "pauseWeek"][] = [
  ["hour", "pauseHour"],
  ["day", "pauseDay"],
  ["week", "pauseWeek"],
];

interface UnifiedRoutineRow {
  id: string;
  name: string;
  botName?: string;
  look?: AvatarLook;
  enabled: boolean;
  canToggle: boolean;
  schedule?: string;
  lastRun?: RoutineRun;
  checkSummary?: RoutineCheckSummary;
  checkEntry?: RoutineCheckEntry;
  listed?: ListedRoutine;
}

function aggregateWeeklySavings(
  summaries: Record<string, RoutineCheckSummary> | undefined,
  shared: ReturnType<typeof useSharedText>,
) {
  if (!summaries) return null;
  let checks = 0;
  let wakes = 0;
  let saved = 0;
  let hasSavings = false;
  let first: RoutineCheckSummary | undefined;
  for (const summary of Object.values(summaries)) {
    if (!first) first = summary;
    if (summary.week) {
      checks += summary.week.checks;
      wakes += summary.week.wakes;
    }
    if (
      typeof summary.estimatedSavedUsd === "number" &&
      Number.isFinite(summary.estimatedSavedUsd)
    ) {
      saved += summary.estimatedSavedUsd;
      hasSavings = true;
    }
  }
  if (!first || checks < 1) return null;
  return routineCheckWeeklySavingsLine(
    {
      ...first,
      week: { checks, wakes },
      ...(hasSavings && saved > 0
        ? { estimatedSavedUsd: saved }
        : { estimatedSavedUsd: undefined }),
    },
    shared,
  );
}

/**
 * Unified routines list matching desktop: schedule + latest outcome + per-routine toggle,
 * red-tinted failure row, tap for actions/details, and rolling 7-day check-first savings below.
 */
export function RoutinesSection({
  center,
  tasks,
  disabled,
  act,
  pauseOpen,
  onClosePause,
}: {
  center: TaskCenter | undefined;
  tasks: ReturnType<typeof useTasks>;
  disabled: boolean;
  act: RoutineAct;
  pauseOpen: boolean;
  onClosePause: () => void;
}) {
  const router = useRouter(),
    conversations = useConversations(),
    colors = useColors(),
    t = useText(),
    shared = useSharedText(),
    statusText = useStatusText(),
    language = useLanguage(),
    time = useTimeText();
  const [accessFor, setAccessFor] = useState<{ routineId: string; card: CheckAccessCard }>();
  const [selected, setSelected] = useState<UnifiedRoutineRow>();
  const paused = !!center?.pausedUntil && Date.parse(center.pausedUntil) > Date.now();

  const rows = useMemo<UnifiedRoutineRow[]>(() => {
    const latestRuns = latestByRoutine(center?.routines ?? []);
    const runByRoutine = new Map<string, RoutineRun>();
    for (const run of latestRuns) if (run.routineId) runByRoutine.set(run.routineId, run);
    const checkEntryById = new Map(
      (center?.checkRoutines ?? []).map((entry) => [entry.routineId, entry]),
    );
    const result: UnifiedRoutineRow[] = [];
    const seen = new Set<string>();

    // Prefer the full routine catalog (supports toggles and never-run routines).
    for (const routine of center?.routineList ?? []) {
      seen.add(routine.id);
      const bot = conversations.bots.get(routine.botId);
      const trigger = routine.triggers[0]?.config;
      const schedule = routine.check
        ? routineCheckSummaryText(routine.check, shared)
        : trigger
          ? routineScheduleText(trigger, language)
          : undefined;
      result.push({
        id: routine.id,
        name: routine.name,
        botName: bot?.name,
        look: bot ? botLook(bot) : undefined,
        enabled: routine.enabled,
        canToggle: true,
        schedule,
        lastRun: runByRoutine.get(routine.id),
        checkSummary: center?.checkSummaries?.[routine.id],
        checkEntry: checkEntryById.get(routine.id),
        listed: routine,
      });
    }

    // Fallback for older hosts that do not return `routineList`: merge runs + check routines.
    for (const run of latestRuns) {
      const id = run.routineId ?? run.id;
      if (seen.has(id)) continue;
      seen.add(id);
      const checkEntry = run.routineId ? checkEntryById.get(run.routineId) : undefined;
      const look = run.bot
        ? {
            name: run.bot.name,
            shape: run.bot.avatarShape,
            color: run.bot.avatarColor,
            eyes: run.bot.avatarEyes,
          }
        : undefined;
      result.push({
        id,
        name: run.taskName ?? t("sectionRoutines"),
        botName: run.bot?.name,
        look,
        enabled: checkEntry?.enabled ?? true,
        canToggle: !!run.routineId && !run.taskDeleted,
        schedule: checkEntry ? routineCheckSummaryText(checkEntry.check, shared) : undefined,
        lastRun: run,
        checkSummary: run.routineId ? center?.checkSummaries?.[run.routineId] : undefined,
        checkEntry,
      });
    }
    for (const entry of center?.checkRoutines ?? []) {
      if (seen.has(entry.routineId)) continue;
      seen.add(entry.routineId);
      const bot = conversations.bots.get(entry.botId);
      result.push({
        id: entry.routineId,
        name: entry.name,
        botName: bot?.name,
        look: bot ? botLook(bot) : undefined,
        enabled: entry.enabled,
        canToggle: true,
        schedule: routineCheckSummaryText(entry.check, shared),
        checkSummary: entry.summary,
        checkEntry: entry,
      });
    }
    return result;
  }, [center, conversations.bots, language, shared, t]);

  const savingsLine = useMemo(
    () => aggregateWeeklySavings(center?.checkSummaries, shared),
    [center?.checkSummaries, shared],
  );

  const dayClock = (iso: string) => {
    const date = new Date(iso);
    return date.toDateString() === new Date().toDateString()
      ? time.clock(iso)
      : `${date.getMonth() + 1}/${date.getDate()} ${time.clock(iso)}`;
  };
  const pause = async (length: PauseLength) => {
    onClosePause();
    await act(tasks.pause(length), "pausedAllToast");
  };
  const next = center?.next;

  const statusMeta = (row: UnifiedRoutineRow) => {
    const checkFailed = row.checkSummary?.failureNoticeActive;
    const runFailed = row.lastRun?.status === "failed" || row.lastRun?.status === "timeout";
    if (checkFailed && row.checkSummary) {
      const reason = routineCheckErrorText(
        row.checkSummary.lastErrorCode,
        row.checkSummary.lastErrorMessage,
        shared,
      );
      return {
        failed: true,
        prefix: undefined,
        status: `${t("routineLastFailed", { reason })} · ${t("routineSeeReason")}`,
        tone: colors.danger,
      };
    }
    if (runFailed && row.lastRun) {
      const reason = runErrorText(row.lastRun.errorCode, shared) ?? shared("errors.genericFailure");
      return {
        failed: true,
        prefix: undefined,
        status: `${t("routineLastFailed", { reason })} · ${t("routineSeeReason")}`,
        tone: colors.danger,
      };
    }
    if (row.checkSummary) {
      if (row.checkSummary.today.wakes > 0) {
        return {
          failed: false,
          prefix: row.schedule,
          status: row.botName
            ? t("routineWokeToday", { name: row.botName })
            : t("routineWokeTodayUnnamed"),
          tone: colors.ok,
        };
      }
      if (row.checkSummary.today.checks > 0) {
        return {
          failed: false,
          prefix: row.schedule,
          status: t("routineNoChangeFree"),
          tone: colors.ok,
        };
      }
    }
    if (row.lastRun) {
      const at = row.lastRun.finishedAt ?? row.lastRun.startedAt ?? row.lastRun.scheduledFor;
      const done = row.lastRun.status === "done";
      return {
        failed: false,
        prefix: row.schedule ?? row.botName,
        status: t("lastRun", { time: time.list(at), status: statusText(row.lastRun.status) }),
        tone: done ? colors.ok : colors.text2,
      };
    }
    return {
      failed: false,
      prefix: row.schedule,
      status: row.botName,
      tone: colors.text2,
    };
  };

  return (
    <>
      {paused && center?.pausedUntil && (
        <Text
          style={{
            paddingHorizontal: 20,
            paddingBottom: 6,
            fontSize: 13,
            color: colors.warn,
          }}
        >
          {isIndefinitePause(center.pausedUntil)
            ? t("pausedIndefinitely")
            : t("pausedUntil", { time: dayClock(center.pausedUntil) })}
        </Text>
      )}
      <ListCard>
        {rows.length ? (
          rows.map((row, index) => {
            const meta = statusMeta(row);
            return (
              <View key={row.id}>
                {index > 0 && <Separator />}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSelected(row)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    minHeight: 68,
                    paddingVertical: 12,
                    paddingHorizontal: 14,
                    backgroundColor: pressed
                      ? colors.hover
                      : meta.failed
                        ? colors.dangerBg
                        : "transparent",
                  })}
                >
                  {row.look ? (
                    <BotAvatar bot={row.look} size={38} state={meta.failed ? "blocked" : "idle"} />
                  ) : (
                    <View style={{ width: 38 }} />
                  )}
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <Text numberOfLines={1} style={[type.rowTitle, { color: colors.text }]}>
                      {row.name}
                    </Text>
                    <Text numberOfLines={2} style={[type.caption, { color: colors.text2 }]}>
                      {meta.prefix ? `${meta.prefix} · ` : ""}
                      {!!meta.status && <Text style={{ color: meta.tone }}>{meta.status}</Text>}
                    </Text>
                  </View>
                  {row.canToggle && (
                    <Switch
                      label={row.name}
                      value={row.enabled}
                      disabled={disabled || paused}
                      onValueChange={(nextEnabled) =>
                        void act(
                          tasks.setRoutineEnabled(row.id, nextEnabled),
                          nextEnabled ? "routineEnabledToast" : "routineDisabledToast",
                        )
                      }
                    />
                  )}
                </Pressable>
              </View>
            );
          })
        ) : (
          <Text
            style={{
              paddingVertical: 16,
              paddingHorizontal: 16,
              fontSize: 13,
              lineHeight: 20,
              color: colors.text2,
            }}
          >
            {next
              ? t("noRoutineRunsNext", { name: next.name, time: dayClock(next.at) })
              : t("noRoutineRuns")}
          </Text>
        )}
      </ListCard>

      {savingsLine && (
        <Text
          style={{
            paddingHorizontal: space.page + 4,
            paddingTop: 10,
            fontSize: 13,
            lineHeight: 19,
            color: colors.text2,
          }}
        >
          {savingsLine}
        </Text>
      )}

      <Text
        style={{
          paddingHorizontal: space.page + 4,
          paddingTop: 8,
          fontSize: 12.5,
          lineHeight: 19,
          color: colors.text2,
        }}
      >
        {t("routineDesktop")}
      </Text>

      <Sheet visible={!!selected} onClose={() => setSelected(undefined)}>
        {selected && (
          <>
            <SheetTitle text={selected.name} />
            {!!selected.schedule && (
              <>
                <SheetLabel text={t("routineScheduleLabel")} />
                <SheetText text={selected.schedule} />
              </>
            )}
            {selected.checkSummary && (
              <View style={{ gap: 4 }}>
                <SheetText text={routineCheckStatsLine(selected.checkSummary, shared)} />
                {routineCheckTotalsLine(selected.checkSummary, shared) && (
                  <SheetText
                    small
                    text={routineCheckTotalsLine(selected.checkSummary, shared) ?? ""}
                  />
                )}
                {selected.checkSummary.failureNoticeActive && (
                  <Text style={[type.caption, { color: colors.danger }]}>
                    {shared("routines.checkFirst.failureNoticeInline", {
                      count: selected.checkSummary.consecutiveFailures,
                      reason: routineCheckErrorText(
                        selected.checkSummary.lastErrorCode,
                        selected.checkSummary.lastErrorMessage,
                        shared,
                      ),
                    })}
                  </Text>
                )}
              </View>
            )}
            <View style={{ gap: 8, paddingTop: 4 }}>
              {selected.checkEntry?.access?.status === "confirm" && (
                <Button
                  size="lg"
                  variant="prim"
                  title={shared("routines.checkFirst.allowAccess")}
                  disabled={disabled}
                  onPress={() => {
                    const card = selected.checkEntry?.access as CheckAccessCard;
                    const routineId = selected.id;
                    setSelected(undefined);
                    setAccessFor({ routineId, card });
                  }}
                />
              )}
              <Button
                size="lg"
                variant="prim"
                title={t("runNow")}
                disabled={disabled || paused}
                onPress={() => {
                  const id = selected.id;
                  setSelected(undefined);
                  void act(tasks.runNow(id), "ranNowToast");
                }}
              />
              {selected.checkSummary && (
                <Button
                  size="lg"
                  title={shared("routines.checkFirst.retry")}
                  disabled={disabled || paused}
                  onPress={() => {
                    const id = selected.id;
                    setSelected(undefined);
                    void act(tasks.retryCheck(id), "retriedCheckToast");
                  }}
                />
              )}
              {selected.lastRun && (
                <Button
                  size="lg"
                  title={t("routineRecentRuns")}
                  onPress={() => {
                    const runId = selected.lastRun?.id;
                    setSelected(undefined);
                    if (runId)
                      router.push({
                        pathname: "/task/[kind]/[id]",
                        params: { kind: "routine", id: runId },
                      });
                  }}
                />
              )}
              <Button
                size="lg"
                variant="ghost"
                title={t("close")}
                onPress={() => setSelected(undefined)}
              />
            </View>
          </>
        )}
      </Sheet>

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

      <Sheet visible={pauseOpen} onClose={onClosePause}>
        <SheetTitle text={t("pauseTitle")} />
        <ListCard flush>
          {lengths.map(([length, label], index) => (
            <View key={length}>
              {index > 0 && <Separator />}
              <OptionRow title={t(label)} disabled={disabled} onPress={() => void pause(length)} />
            </View>
          ))}
        </ListCard>
        <Button size="lg" variant="ghost" title={t("cancel")} onPress={onClosePause} />
      </Sheet>
    </>
  );
}
