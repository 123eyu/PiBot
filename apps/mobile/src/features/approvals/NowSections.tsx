import { nowDateTime, nowRunDetail } from "@pibot/client-core";
import { NOW_VIEW_LIMIT, type NowRunning, type NowUpcoming } from "@pibot/protocol";
import { type ReactNode, useRef, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { upcoming } from "../../offline/fallback/runtime.ts";
import { useOfflineEngine } from "../../offline/OfflineProvider.tsx";
import {
  useLanguage,
  useLinkState,
  useMobileSelector,
  useRuntime,
  useSharedText,
} from "../../runtime/context.tsx";
import { useAction } from "../../runtime/use-action.ts";
import { space, type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Button, ErrorLine, FootNote, ListCard, SectionTitle } from "../../ui/controls.tsx";
import type { useNowView } from "./use-now-view.ts";

export function NowRow({
  title,
  details,
  action,
}: {
  title: string;
  details: (string | null | undefined)[];
  action?: ReactNode;
}) {
  const colors = useColors();
  const description = details.filter(Boolean).join("\n");
  return (
    <ListCard>
      <View style={{ flexDirection: "row", alignItems: "center", padding: 14, gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={[type.rowTitle, { color: colors.text }]} numberOfLines={2}>
            {title}
          </Text>
          {description && (
            <Text style={[type.preview, { color: colors.text2 }]} numberOfLines={5}>
              {description}
            </Text>
          )}
        </View>
        {action}
      </View>
    </ListCard>
  );
}

export function NowNote({ text }: { text: string }) {
  return (
    <View style={{ paddingHorizontal: space.page }}>
      <FootNote text={text} />
    </View>
  );
}

type PhoneRun = Omit<NowRunning, "runner"> & { onRunner?: boolean; waiting: boolean };

/** Streaming text belongs to the conversation. Refresh this row only when its metadata changes. */
function usePhoneRun() {
  const engine = useOfflineEngine();
  const cache = useRef<{ signature: string; run: PhoneRun } | undefined>(undefined);
  const read = () => {
    const state = engine.getSnapshot();
    const live = state.live;
    if (!live) return undefined;
    const [mode, origin] = live.key.split(":");
    const kind = mode === "group" || mode === "routine" ? mode : "chat";
    const bot = state.manifest?.bots.find((bot) => bot.id === (live.member ?? live.botId));
    const title =
      kind === "group"
        ? state.manifest?.groups.find((group) => group.id === origin)?.name
        : kind === "routine"
          ? state.fallback?.routines.find((routine) => routine.id === origin)?.name
          : undefined;
    const waiting = !!state.runnerApproval || state.fallbackApproval?.key === live.key;
    const replying = live.text.length > 0 && !live.tool;
    const signature = JSON.stringify([
      live.clientId,
      bot?.name,
      title,
      live.tool,
      live.onRunner,
      waiting,
      replying,
    ]);
    if (cache.current?.signature === signature) return cache.current.run;
    const run: PhoneRun = {
      id: live.clientId,
      kind,
      botName: bot?.name ?? "",
      title: title ?? null,
      startedAt: live.startedAt,
      tool: live.tool,
      onRunner: live.onRunner,
      waiting,
      ...(replying ? { replying: true } : {}),
    };
    cache.current = { signature, run };
    return run;
  };
  return useSyncExternalStore(engine.subscribe, read, read);
}

export function NowRunningList({ view }: { view: ReturnType<typeof useNowView> }) {
  const runtime = useRuntime();
  const { selectedId, peer, status } = useLinkState();
  const selectedName = useMobileSelector(
    (state) => state.devices.find((device) => device.id === state.selectedId)?.name,
  );
  const engine = useOfflineEngine();
  const local = usePhoneRun();
  const t = useSharedText();
  const date = nowDateTime(useLanguage());
  const stop = useAction(selectedId, peer);
  const runs = view.value?.running ?? [];
  const host = t(view.value?.host === "resident" ? "nowView.resident" : "nowView.pairedComputer");
  const row = (
    run: Pick<
      NowRunning,
      "id" | "kind" | "title" | "botName" | "startedAt" | "step" | "tool" | "replying"
    >,
    device: string,
    onStop: () => void,
    disabled = false,
  ) => (
    <NowRow
      key={run.id}
      title={run.botName || t("workspace.botUnknown")}
      details={[
        [t(`nowView.kind.${run.kind}`), run.title].filter(Boolean).join(" · "),
        device,
        [t("nowView.started", { time: date.format(new Date(run.startedAt)) }), nowRunDetail(run, t)]
          .filter(Boolean)
          .join(" · "),
      ]}
      action={<Button title={t("nowView.stop")} disabled={disabled} onPress={onStop} />}
    />
  );
  return (
    <>
      <SectionTitle title={t("nowView.running")} />
      <ErrorLine text={stop.error && t("nowView.stopFailed")} />
      {local &&
        !local.waiting &&
        row(
          local,
          [t("nowView.phone"), local.onRunner && t("nowView.runner")].filter(Boolean).join(" · "),
          () => engine.abort(local.id),
        )}
      {runs.map((run) => {
        const device = run.runner
          ? run.runner.name
            ? t("nowView.runnerNamed", { name: run.runner.name })
            : t("nowView.runner")
          : [host, selectedName].filter(Boolean).join(" · ");
        return row(
          run,
          device,
          () =>
            void stop
              .run((signal) => {
                if (!peer || runtime.getSnapshot().peer !== peer) throw new Error("offline");
                return runtime.call("chat.abort", { runId: run.id }, signal);
              })
              .then(view.refresh),
          stop.busy || !!view.error,
        );
      })}
      {(view.value || status === "offline") && !runs.length && (!local || local.waiting) && (
        <NowNote text={t(view.value ? "nowView.empty.running" : "nowView.empty.phoneRunning")} />
      )}
      {view.value?.more.running && <NowNote text={t("nowView.more")} />}
    </>
  );
}

export function NowUpcomingList({ items, more }: { items?: NowUpcoming[]; more?: boolean }) {
  const t = useSharedText();
  const date = nowDateTime(useLanguage());
  const engine = useOfflineEngine();
  const offline = useSyncExternalStore(engine.subscribe, () => engine.getSnapshot().unreachable);
  const fallback = useSyncExternalStore(engine.subscribe, () => engine.getSnapshot().fallback);
  const ready = useSyncExternalStore(engine.subscribe, () => engine.getSnapshot().ready);
  const queue = useSyncExternalStore(engine.subscribe, () => engine.getSnapshot().queue);
  const phoneItems: NowUpcoming[] = [];
  if (offline && fallback && !items) {
    const next = new Map<string, NowUpcoming>();
    const times = upcoming(fallback, Date.now()).sort(
      (a, b) => Date.parse(a.due) - Date.parse(b.due),
    );
    for (const { routine, due } of times)
      if (ready.includes(routine.botId) && !next.has(routine.id))
        next.set(routine.id, { id: routine.id, kind: "routine", title: routine.name, at: due });
    phoneItems.push(...next.values());
  }
  for (const item of queue)
    if (item.source === "group" && (item.state === "waiting" || item.state === "starting"))
      phoneItems.push({
        id: item.clientId,
        kind: "group",
        title: item.task,
        at: item.startAt ?? null,
      });
  const available = items !== undefined || (offline && fallback !== undefined);
  const shown = [...phoneItems.slice(0, NOW_VIEW_LIMIT), ...(items ?? [])];
  return (
    <>
      <SectionTitle title={t("nowView.upcoming")} />
      {shown.map((item) => (
        <NowRow
          key={item.id}
          title={item.title ?? t(`nowView.next.${item.kind}`)}
          details={[
            item.title ? t(`nowView.next.${item.kind}`) : undefined,
            item.at ? date.format(new Date(item.at)) : undefined,
          ]}
        />
      ))}
      {available && shown.length === 0 && <NowNote text={t("nowView.empty.upcoming")} />}
      {(more || phoneItems.length > NOW_VIEW_LIMIT) && <NowNote text={t("nowView.more")} />}
    </>
  );
}
