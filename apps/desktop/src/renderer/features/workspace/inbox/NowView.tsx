import { nowDateTime, nowRunDetail, pollNowView } from "@pibot/client-core";
import type { MethodResults } from "@pibot/protocol";
import {
  type Peer,
  useAction,
  useNavigation,
  useRpc,
  useSettings,
  useWorkspace,
} from "@pibot/renderer-kit";
import { Button, Icon, IconTile, OneLineText, StatusDot } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { InboxCard } from "./InboxCard.tsx";
import styles from "./inbox.module.css";

type NowViewResult = MethodResults["inbox.now"];

function elapsedLabel(startedAt: string, t: ReturnType<typeof useSettings>["t"]) {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000));
  if (diffSec < 60) return t("nowView.elapsedSeconds", { seconds: diffSec });
  return t("nowView.elapsedMinutes", { minutes: Math.floor(diffSec / 60) });
}

export function NowView({
  close,
  openHandled,
  onRunningChange,
}: {
  close(): void;
  openHandled?(): void;
  onRunningChange?(rows: NowViewResult["running"]): void;
}) {
  const { peer, state } = useRpc();
  const { t, language } = useSettings();
  const { navigate } = useNavigation();
  const { bots, groups } = useWorkspace();
  const stop = useAction();
  const [snapshot, setSnapshot] = useState<{ peer: Peer; value?: NowViewResult; failed?: true }>();
  const [card, setCard] = useState<string>();
  const poll = useRef<ReturnType<typeof pollNowView> | undefined>(undefined);
  const refresh = () => poll.current?.refresh() ?? Promise.resolve();

  useEffect(() => {
    if (!peer) return;
    // Always load the initial snapshot even when the desktop window is occluded
    // (`document.hidden`), pausing only the recurring background poll while hidden.
    const poller = pollNowView(
      (signal) => peer.call("inbox.now", {}, { signal, timeoutMs: 8000 }),
      (value) => {
        setSnapshot({ peer, value });
        onRunningChange?.(value.running);
      },
      () =>
        setSnapshot((old) => ({
          peer,
          value: old?.peer === peer ? old.value : undefined,
          failed: true,
        })),
      { shouldPoll: () => !document.hidden },
    );
    poll.current = poller;
    const onVisibility = () => {
      if (document.hidden) poller.pause();
      else void poller.refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      poller.stop();
      poll.current = undefined;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [peer, onRunningChange]);

  const current = snapshot?.peer === peer ? snapshot : undefined;
  const view = current?.value;
  const failed = current?.failed || state === "failed";
  if (!failed && !view)
    return (
      <p className={styles.status} role="status">
        {t("common.loading")}
      </p>
    );

  const date = nowDateTime(language);
  const host = t(view?.host === "resident" ? "nowView.resident" : "nowView.computer");
  const queuedItems = view?.upcoming.filter((item) => item.kind === "group") ?? [];
  const nextScheduled = view?.upcoming.find((item) => item.kind !== "group");
  const hasActiveWork = Boolean(view && (view.running.length > 0 || queuedItems.length > 0));

  return (
    <div className={styles.nowWrap}>
      {failed && (
        <p className={styles.banner} role="alert">
          {t("nowView.unavailable")}{" "}
          <Button variant="pill" onClick={refresh}>
            {t("common.retry")}
          </Button>
        </p>
      )}
      {stop.error && (
        <p className={styles.banner} role="alert">
          {t(stop.error)}
        </p>
      )}

      {view && !hasActiveWork && (
        <div className={styles.empty} role="status" aria-label={t("nowView.running")}>
          <IconTile icon="bolt" tone="teal" size="lg" className={styles.emptyMark} />
          <strong>{t("nowView.empty.running")}</strong>
          <span className={styles.emptyNote}>{t("nowView.empty.runningHint")}</span>
          <div className={styles.emptyLinks}>
            {openHandled && (
              <button type="button" className={styles.inlineLink} onClick={openHandled}>
                {t("nowView.empty.recentHandled")} ›
              </button>
            )}
            {nextScheduled?.at && (
              <span className={styles.source}>
                <Icon name="clock" size={12} />{" "}
                {t("nowView.empty.nextRoutine", {
                  time: date.format(new Date(nextScheduled.at)),
                })}
              </span>
            )}
          </div>
        </div>
      )}

      {view && hasActiveWork && (
        <section className={styles.nowCardGroup} aria-label={t("nowView.running")}>
          {view.running.map((run) => {
            const device = !run.runner
              ? host
              : run.runner.name
                ? t("nowView.runnerNamed", { name: run.runner.name })
                : t("nowView.runner");
            const detail = nowRunDetail(run, t);
            const heading = [run.botName, run.title ?? t(`nowView.kind.${run.kind}`)]
              .filter(Boolean)
              .join(" · ");
            const subline = [detail, elapsedLabel(run.startedAt, t), device]
              .filter(Boolean)
              .join(" · ");
            const matchedGroup =
              run.kind === "group"
                ? groups.find((g) => g.name === run.title || g.name === run.botName)
                : undefined;
            const matchedBot = bots.find((b) => b.name === run.botName);
            const canOpen = Boolean(matchedGroup || matchedBot);
            return (
              <div key={run.id} className={styles.nowListRow}>
                <span className={styles.nowDotWrap} aria-hidden="true">
                  <StatusDot state="running" />
                </span>
                <div className={styles.nowRowText}>
                  <strong className={styles.nowRowTitle}>{heading}</strong>
                  <p className={styles.nowDetail}>{subline}</p>
                </div>
                <div className={styles.nowRowActions}>
                  <Button
                    variant="secondary"
                    disabled={stop.busy || failed || !peer}
                    onClick={() => {
                      if (!peer) return;
                      void stop
                        .run(
                          (signal) => peer.call("chat.abort", { runId: run.id }, { signal }),
                          () => "nowView.stopFailed",
                        )
                        .then(refresh);
                    }}
                  >
                    <OneLineText>{t("nowView.stop")}</OneLineText>
                  </Button>
                  {canOpen && (
                    <Button
                      variant="ghost"
                      className={styles.nowOpenChatBtn}
                      onClick={() => {
                        close();
                        if (matchedGroup) {
                          navigate({ name: "chat", groupId: matchedGroup.id });
                        } else if (matchedBot) {
                          navigate({ name: "chat", botId: matchedBot.id });
                        }
                      }}
                    >
                      <span className={styles.nowOpenChatLabel}>{t("nowView.open")}</span>
                      <Icon name="chevronRight" size={14} />
                    </Button>
                  )}
                </div>
              </div>
            );
          })}

          {queuedItems.map((item) => (
            <div key={item.id} className={styles.nowListRow}>
              <span className={styles.nowDotWrap} aria-hidden="true">
                <StatusDot state="queued" />
              </span>
              <div className={styles.nowRowText}>
                <strong className={styles.nowRowTitle}>
                  {item.title ?? t(`nowView.next.${item.kind}`)}
                </strong>
                <p className={styles.nowDetail}>
                  {t("nowView.queuedWaiting", {
                    title: item.title ?? t(`nowView.next.${item.kind}`),
                  })}
                  {item.at ? ` · ${date.format(new Date(item.at))}` : ""}
                </p>
              </div>
            </div>
          ))}
        </section>
      )}

      {view && view.waiting.length > 0 && (
        <section className={styles.nowSection} aria-label={t("nowView.waiting")}>
          <h2>{t("nowView.waiting")}</h2>
          {view.waiting.map((item) => {
            const source = item.origin?.groupName ?? item.origin?.botName;
            return (
              <div key={item.cursor}>
                <button
                  className={styles.nowOpen}
                  type="button"
                  aria-expanded={card === item.cursor}
                  onClick={() => setCard(card === item.cursor ? undefined : item.cursor)}
                >
                  <strong>{t(`nowView.waiting.${item.kind}`)}</strong>
                  {source && <span className={styles.nowDetail}>{source}</span>}
                </button>
                {card === item.cursor && (
                  <InboxCard
                    item={item}
                    close={close}
                    refresh={refresh}
                    record={() => void refresh()}
                  />
                )}
              </div>
            );
          })}
        </section>
      )}

      {view && hasActiveWork && (
        <p className={styles.nowFooterNote}>
          {t("nowView.footerNote")}{" "}
          {openHandled ? (
            <button type="button" className={styles.inlineLink} onClick={openHandled}>
              {t("nowView.footerHandled")}
            </button>
          ) : (
            t("nowView.footerHandled")
          )}
          {t("nowView.footerIdle")}
        </p>
      )}
    </div>
  );
}
