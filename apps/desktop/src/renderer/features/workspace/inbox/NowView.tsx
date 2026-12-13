import { nowDateTime, nowRunDetail, pollNowView } from "@pibot/client-core";
import type { MethodResults } from "@pibot/protocol";
import { type Peer, useAction, useRpc, useSettings } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { InboxCard } from "./InboxCard.tsx";
import styles from "./inbox.module.css";

function NowSection({
  title,
  empty,
  more,
  children,
}: {
  title: string;
  empty?: string;
  more?: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.nowSection} aria-label={title}>
      <h2>{title}</h2>
      {empty && <p className={styles.nowDetail}>{empty}</p>}
      {children}
      {more && <p className={styles.nowDetail}>{more}</p>}
    </section>
  );
}

type NowViewResult = MethodResults["inbox.now"];

export function NowView({ close }: { close(): void }) {
  const { peer, state } = useRpc();
  const { t, language } = useSettings();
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
      (value) => setSnapshot({ peer, value }),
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
  }, [peer]);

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
  return (
    <>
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
      {view && (
        <>
          <NowSection
            title={t("nowView.running")}
            empty={!view.running.length ? t("nowView.empty.running") : undefined}
            more={view.more.running ? t("nowView.more") : undefined}
          >
            {view.running.map((run) => {
              const device = !run.runner
                ? host
                : run.runner.name
                  ? t("nowView.runnerNamed", { name: run.runner.name })
                  : t("nowView.runner");
              const detail = nowRunDetail(run, t);
              return (
                <div key={run.id} className={styles.nowRow}>
                  <div>
                    <strong>{run.botName}</strong>
                    <p className={styles.nowDetail}>
                      {[t(`nowView.kind.${run.kind}`), run.title, device]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <p className={styles.nowDetail}>
                      {t("nowView.started", { time: date.format(new Date(run.startedAt)) })}
                      {detail && ` · ${detail}`}
                    </p>
                  </div>
                  <Button
                    variant="pill"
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
                    {t("nowView.stop")}
                  </Button>
                </div>
              );
            })}
          </NowSection>
          <NowSection
            title={t("nowView.waiting")}
            empty={!view.waiting.length ? t("nowView.empty.waiting") : undefined}
            more={view.more.waiting ? t("nowView.more") : undefined}
          >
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
          </NowSection>
          <NowSection
            title={t("nowView.upcoming")}
            empty={!view.upcoming.length ? t("nowView.empty.upcoming") : undefined}
            more={view.more.upcoming ? t("nowView.more") : undefined}
          >
            {view.upcoming.map((item) => (
              <div key={item.id} className={styles.nowRow}>
                <div>
                  <strong>{item.title ?? t(`nowView.next.${item.kind}`)}</strong>
                  <p className={styles.nowDetail}>
                    {item.title && t(`nowView.next.${item.kind}`)}
                    {item.title && item.at && " · "}
                    {item.at && date.format(new Date(item.at))}
                  </p>
                </div>
              </div>
            ))}
          </NowSection>
        </>
      )}
    </>
  );
}
