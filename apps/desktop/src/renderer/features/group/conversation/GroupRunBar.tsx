import type { Bot, Group, MethodResults } from "@pibot/protocol";
import { LayoutHint, useLayoutHintFlight, useNavigation, useRpc, useT } from "@pibot/renderer-kit";
import { Icon } from "@pibot/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { chatHeaderOrigin } from "../../chat/composer/header-origin.ts";
import type { PublicRun } from "../data.ts";
import styles from "../group.module.css";

type Current = MethodResults["groups.plan.current"];
type Progress = MethodResults["groups.plan.progress"];
const POLL_MS = 4_000;

export function GroupRunBar({
  group,
  bots,
  runs,
  busy,
  toggle,
  rounds,
}: {
  group: Group;
  bots: readonly Bot[];
  runs: readonly PublicRun[];
  busy: boolean;
  toggle(): void;
  rounds: ReactNode;
}) {
  const t = useT();
  const { peer } = useRpc();
  const { navigate } = useNavigation();
  const [current, setCurrent] = useState<Current>(null);
  const [progress, setProgress] = useState<Progress>();
  const [revision, setRevision] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  // Rounds and pause used to sit at the right of the group header.
  useLayoutHintFlight("groupRunBar", bar, () => chatHeaderOrigin("end"));
  useEffect(() => {
    if (!peer) return;
    const reload = (groupId: string) => {
      if (groupId === group.id) setRevision((value) => value + 1);
    };
    const off = [
      peer.on("groups.changed", (event) => reload(event.groupId)),
      peer.on("group.task", (event) => reload(event.task.groupId)),
    ];
    return () => {
      for (const stop of off) stop();
    };
  }, [peer, group.id]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `revision` and pause state re-read the plan.
  useEffect(() => {
    if (!peer) return;
    const controller = new AbortController();
    const options = { signal: controller.signal, timeoutMs: 10_000 };
    void (async () => {
      try {
        const entry = await peer.call("groups.plan.current", { groupId: group.id }, options);
        if (controller.signal.aborted) return;
        setCurrent(entry);
        if (entry?.card.status !== "started") {
          setProgress(undefined);
          return;
        }
        const value = await peer.call(
          "groups.plan.progress",
          { groupId: group.id, workflowRunId: entry.card.id, includeBackgroundStatus: true },
          options,
        );
        if (!controller.signal.aborted) setProgress(value);
      } catch {
        // The bar is a shortcut; its controls remain available when plan progress cannot be read.
        if (!controller.signal.aborted) setProgress(undefined);
      }
    })();
    return () => controller.abort();
  }, [peer, group.id, group.paused, group.conversationId, revision]);
  const planLive = progress?.status === "running" || progress?.status === "waiting";
  useEffect(() => {
    if (!planLive) return;
    const timer = setInterval(() => setRevision((value) => value + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [planLive]);

  const name = (botId: string | undefined) =>
    bots.find((bot) => bot.id === botId)?.name ?? t("group.member");
  const names = (ids: readonly (string | undefined)[]) => {
    const unique = [...new Set(ids.map(name))];
    const sep = t("group.bar.separator");
    return unique.length > 3
      ? t("group.bar.andMore", { names: unique.slice(0, 3).join(sep), count: unique.length })
      : unique.join(sep);
  };
  const steps = current?.card.plan.steps ?? [];
  const owner = (stepId: string) =>
    current?.card.owners.find((item) => item.stepId === stepId)?.botId;
  const indexOf = (stepId: string) => steps.findIndex((step) => step.id === stepId) + 1;
  const titleOf = (stepId: string) => steps.find((step) => step.id === stepId)?.title ?? stepId;
  const total = progress?.total ?? steps.length;

  let lead: string | undefined;
  let detail = "";
  if (group.paused && runs.some((run) => run.automatic && run.status === "running")) {
    lead = t("group.bar.finishingRound");
  } else if (group.paused) {
    const held = progress?.steps.filter((step) => step.paused) ?? [];
    const first = held[0];
    lead = t(busy ? "group.bar.resumeSubmitting" : "group.bar.pausedLead");
    detail =
      held.length === 1 && first
        ? t("group.bar.pausedOne", {
            index: indexOf(first.stepId),
            title: titleOf(first.stepId),
          })
        : held.length > 1
          ? t("group.bar.pausedMany", {
              count: held.length,
              owners: names(held.map((step) => owner(step.stepId))),
            })
          : planLive
            ? t("group.bar.pausedPlan")
            : t("group.bar.pausedAuto");
  } else if (planLive && progress) {
    const running = progress.steps.filter((step) => step.status === "running");
    const first = running[0];
    // A plan waiting for the user's choice on its card is not running anything.
    lead = t(progress.choice ? "group.plan.choice.title" : "group.bar.runningLead");
    if (running.length && running.every((step) => step.waitingForBackground))
      detail = t("group.plan.step.background");
    else if (running.length === 1 && first)
      detail = t("group.bar.runningOne", {
        index: indexOf(first.stepId),
        total,
        owner: name(owner(first.stepId)),
        title: titleOf(first.stepId),
      });
    else if (running.length > 1) {
      const order = running.map((step) => indexOf(step.stepId)).sort((a, b) => a - b);
      detail = t("group.bar.runningMany", {
        from: order[0] ?? 1,
        to: order.at(-1) ?? 1,
        total,
        count: running.length,
        owners: names(running.map((step) => owner(step.stepId))),
      });
    } else detail = t("group.bar.runningIdle", { passed: progress.passed, total });
  } else {
    const automatic = runs.filter(
      (run) => run.automatic && (run.status === "running" || run.status === "queued"),
    );
    if (automatic.length) {
      const ids = [...new Set(automatic.map((run) => run.botId))];
      lead = t("group.bar.autoLead", { count: ids.length });
      detail = names(ids);
    }
  }

  const waitingChoice = !group.paused && planLive && !!progress?.choice;
  const planMessageId = planLive ? current?.messageId : undefined;
  const jumpToPlan = () => {
    if (!planMessageId) return;
    // Focus the plan's message so useMessageFocus pages in history if needed and centers the choice.
    navigate({ name: "chat", groupId: group.id, focus: { messageId: planMessageId } });
  };
  const indicator = group.paused ? (
    <Icon name="pause" size={14} className={styles.runBarIcon} />
  ) : (
    <span className={styles.runBarDot} aria-hidden="true" />
  );
  const label = (
    <span className={styles.runBarText}>
      <b>{lead}</b>
      {detail && ` · ${detail}`}
    </span>
  );
  return (
    <>
      <div
        ref={bar}
        className={styles.runBar}
        data-group-run-bar
        data-paused={group.paused || undefined}
        data-choice={waitingChoice || undefined}
        role="status"
      >
        {rounds}
        {planMessageId && lead ? (
          <button
            type="button"
            className={styles.runBarJump}
            title={t(waitingChoice ? "group.bar.jumpToChoice" : "group.bar.jumpToPlan")}
            onClick={jumpToPlan}
          >
            {indicator}
            {label}
            <Icon name="chevronRight" size={14} className={styles.runBarChevron} />
          </button>
        ) : (
          lead && (
            <>
              {indicator}
              {label}
            </>
          )
        )}
        <button
          type="button"
          className={group.paused ? styles.runBarContinue : styles.runBarPause}
          aria-label={t(group.paused ? "group.bar.continue" : "group.bar.finishRound")}
          title={t(group.paused ? "group.bar.continue" : "group.bar.finishRound")}
          disabled={busy}
          onClick={toggle}
        >
          <Icon name={group.paused ? "play" : "pause"} size={13} />
          <span>{t(group.paused ? "group.bar.continue" : "group.bar.finishRound")}</span>
        </button>
      </div>
      <LayoutHint kind="groupRunBar" />
    </>
  );
}
