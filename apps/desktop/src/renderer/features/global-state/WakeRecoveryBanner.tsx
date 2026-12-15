import { interruptedRun } from "@pibot/protocol";
import { useNavigation, useRpc, useT, useWorkspace } from "@pibot/renderer-kit";
import { useRoutineNavigation } from "@pibot/routines/ui";
import { ActionCard, Icon } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./global-state.module.css";

const WAKE_SETTLE_MS = 2_500;
const ROUTINE_WINDOW_BEFORE_MS = 5_000;
const ABORTED_WINDOW_BEFORE_MS = 60_000;
const MAX_BOTS_TO_SCAN = 6;

interface InterruptedTarget {
  botId: string;
  conversationId: string;
  messageId?: string;
}

interface WakeSummary {
  resumedAt: number;
  routinesCount: number;
  interruptedCount: number;
  interruptedTarget?: InterruptedTarget;
}

export function WakeRecoveryBanner() {
  const t = useT();
  const { peer } = useRpc();
  const { bots, entries, summaries } = useWorkspace();
  const { navigate, openAudit, closeSettings } = useNavigation();
  const { openRoutines } = useRoutineNavigation();
  const [summary, setSummary] = useState<WakeSummary | null>(null);

  const workspaceRef = useRef({ bots, entries, summaries });
  workspaceRef.current = { bots, entries, summaries };

  const inspectAfterWake = useCallback(
    async (resumedAt: number, signal: AbortSignal) => {
      if (!peer) return;
      const from = new Date(resumedAt - ROUTINE_WINDOW_BEFORE_MS).toISOString();
      const {
        bots: currentBots,
        entries: currentEntries,
        summaries: currentSummaries,
      } = workspaceRef.current;

      const activeBots = currentBots.filter((bot) => !bot.archivedAt);
      const recentBotIds = currentEntries
        .filter((entry) => entry.conversationKey.startsWith("dm:"))
        .map((entry) => entry.conversationKey.slice(3));
      const candidateBotIds = [
        ...new Set([
          ...recentBotIds,
          ...activeBots.filter((bot) => bot.isMain).map((bot) => bot.id),
          ...activeBots.map((bot) => bot.id),
        ]),
      ]
        .filter((id) => activeBots.some((bot) => bot.id === id))
        .slice(0, MAX_BOTS_TO_SCAN);

      const [routineRuns, continuations, botRuns] = await Promise.all([
        peer.call("routines.history", { from, limit: 50 }, { signal }).catch(() => []),
        peer.call("continuations.list", { limit: 50 }, { signal }).catch(() => ({
          items: [],
          nextAfter: null,
        })),
        Promise.all(
          candidateBotIds.map((botId) =>
            peer.call("chat.runs", { botId, limit: 10 }, { signal }).catch(() => []),
          ),
        ),
      ]);

      if (signal.aborted) return;

      const caughtUpRoutines = routineRuns.filter((run) => {
        if (run.reason === "catchup") return true;
        if (
          run.status === "missed" ||
          run.status === "skipped_missed" ||
          run.status === "skipped_overlap"
        )
          return false;
        const startedAt = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
        return Number.isFinite(startedAt) && startedAt >= resumedAt - ROUTINE_WINDOW_BEFORE_MS;
      });

      const interruptedConversations = new Set<string>();
      let interruptedTarget: InterruptedTarget | undefined;

      for (const runs of botRuns) {
        for (const run of runs) {
          const finishedAt = run.finishedAt ? Date.parse(run.finishedAt) : Number.NaN;
          const recentlyAborted =
            run.status === "aborted" &&
            Number.isFinite(finishedAt) &&
            finishedAt >= resumedAt - ABORTED_WINDOW_BEFORE_MS;
          if (!interruptedRun(run) && !recentlyAborted) continue;
          interruptedConversations.add(run.conversationId);
          interruptedTarget ??= {
            botId: run.botId,
            conversationId: run.conversationId,
            messageId: run.messageId,
          };
        }
      }

      for (const item of continuations.items) {
        if (item.count <= 0) continue;
        interruptedConversations.add(item.conversationId);
        if (!interruptedTarget) {
          const matched = Object.entries(currentSummaries).find(
            ([key, row]) =>
              key.startsWith("dm:") &&
              (row.conversationId === item.conversationId || row.topicId === item.conversationId),
          );
          if (matched) {
            interruptedTarget = {
              botId: matched[0].slice(3),
              conversationId: item.conversationId,
            };
          }
        }
      }

      const routinesCount = caughtUpRoutines.length;
      const interruptedCount = interruptedConversations.size;
      if (routinesCount === 0 && interruptedCount === 0) return;

      setSummary({
        resumedAt,
        routinesCount,
        interruptedCount,
        interruptedTarget,
      });
    },
    [peer],
  );

  useEffect(() => {
    const subscribe = window.pibot?.onSystemResume;
    if (!peer || !subscribe) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeController: AbortController | undefined;

    const unsubscribe = subscribe(({ resumedAt }) => {
      if (timer !== undefined) clearTimeout(timer);
      activeController?.abort();
      timer = setTimeout(() => {
        timer = undefined;
        const controller = new AbortController();
        activeController = controller;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        void inspectAfterWake(resumedAt, signal);
      }, WAKE_SETTLE_MS);
    });

    return () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
      activeController?.abort();
    };
  }, [peer, inspectAfterWake]);

  if (!summary) return null;

  const parts: string[] = [];
  if (summary.routinesCount > 0) {
    parts.push(t("globalNotice.wake.routines", { count: summary.routinesCount }));
  }
  if (summary.interruptedCount > 0) {
    parts.push(t("globalNotice.wake.interrupted", { count: summary.interruptedCount }));
  }
  const title = parts.length
    ? t("globalNotice.wake.summary", { details: parts.join(" · ") })
    : t("globalNotice.wake.title");

  const dismiss = () => setSummary(null);
  const viewRoutines = () => {
    dismiss();
    closeSettings();
    openRoutines();
  };
  const viewInterrupted = () => {
    const target = summary.interruptedTarget;
    dismiss();
    closeSettings();
    if (target) {
      navigate({
        name: "chat",
        botId: target.botId,
        topicId: target.conversationId,
        ...(target.messageId ? { focus: { messageId: target.messageId } } : {}),
      });
    } else {
      openAudit();
    }
  };

  const primary =
    summary.interruptedCount > 0
      ? { label: t("globalNotice.wake.viewInterrupted"), onClick: viewInterrupted }
      : { label: t("globalNotice.wake.viewRoutines"), onClick: viewRoutines };
  const alternate =
    summary.interruptedCount > 0 && summary.routinesCount > 0
      ? { label: t("globalNotice.wake.viewRoutines"), onClick: viewRoutines }
      : undefined;

  return (
    <div
      className={styles.notice}
      role="status"
      data-global-notice="wake-recovery"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        dismiss();
      }}
    >
      <ActionCard
        variant="compact"
        title={title}
        icon={<Icon name="sun" size={16} />}
        tone={summary.interruptedCount > 0 ? "decision" : "confirmation"}
        primary={primary}
        alternate={alternate}
        dismiss={{ label: t("globalNotice.dismiss"), onClick: dismiss }}
      />
    </div>
  );
}
