import { isIndefinitePause } from "@pibot/protocol";
import { LayoutHint, type Peer, useRpc, useRpcEvent, useSettings } from "@pibot/renderer-kit";
import { Button, Icon, IconTile, pageTone, StatusDot } from "@pibot/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRoutineBots } from "../editor/use-routine-bot.ts";
import { routineTime } from "../format-time.ts";
import { type RoutinePrefill, useRoutineNavigation } from "../shell/navigation.ts";
import { useRoutinesPorts } from "../shell/ports.tsx";
import { useRemote, useRoutineAction, useRoutineRefresh } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import { Timeline } from "../timeline/Timeline.tsx";
import { systemTimezone } from "../triggers/cron.ts";
import { MissedRunsBanner } from "./MissedRunsBanner.tsx";
import { usePages } from "./paging.ts";
import { RoutineItem } from "./RoutineItem.tsx";
import { useRoutineRows } from "./rows.ts";

export function RoutinesPage() {
  const { peer } = useRpc();
  const exitBehavior = useRoutinesPorts().useExitBehavior();
  const { t, language } = useSettings();
  const { openRoutines, routineRevision } = useRoutineNavigation();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    heading.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
      else
        document
          .querySelector<HTMLElement>("[data-routines-trigger]")
          ?.focus({ preventScroll: true });
    };
  }, []);
  const [awayOnly, setAwayOnly] = useState(false);
  const load = useCallback(
    (peer: Peer, before?: string) => peer.call("routines.list", { before, limit: 50 }),
    [],
  );
  const page = usePages(load);
  const visible = page.rows.filter((routine) => !awayOnly || routine.pausedReason === "away_7d");
  const states = useRoutineRows(visible);
  const bots = useRoutineBots(visible.map((routine) => routine.botId));
  const loadSummary = useCallback((peer: Peer) => peer.call("routines.summary", undefined), []);
  const summary = useRemote(loadSummary);
  const loadSettings = useCallback(
    (peer: Peer) => peer.call("routines.settings.get", undefined),
    [],
  );
  const routineSettings = useRemote(loadSettings);
  const refresh = useCallback(() => {
    page.refresh();
    summary.refresh();
    routineSettings.refresh();
  }, [page.refresh, summary.refresh, routineSettings.refresh]);
  useRoutineRefresh(refresh);
  const lastRevision = useRef(routineRevision);
  useEffect(() => {
    if (lastRevision.current === routineRevision) return;
    lastRevision.current = routineRevision;
    refresh();
  }, [routineRevision, refresh]);
  const action = useRoutineAction();
  useRpcEvent("power.state", summary.refresh);
  useEffect(() => {
    const timer = setInterval(summary.refresh, 30_000);
    return () => clearInterval(timer);
  }, [summary.refresh]);

  const templates: readonly {
    id: string;
    icon: "sun" | "globe" | "folder";
    tone: "amber" | "teal" | "blue";
    title: string;
    desc: string;
    prefill: RoutinePrefill;
  }[] = [
    {
      id: "digest",
      icon: "sun",
      tone: "amber",
      title: t("routines.templates.digest.title"),
      desc: t("routines.templates.digest.desc"),
      prefill: {
        name: t("routines.templates.digest.title").slice(0, 40),
        instructions: t("routines.templates.digest.prompt"),
        triggers: [{ kind: "cron", expr: "30 8 * * *", timezone: systemTimezone() }],
      },
    },
    {
      id: "watch",
      icon: "globe",
      tone: "teal",
      title: t("routines.templates.watch.title"),
      desc: t("routines.templates.watch.desc"),
      prefill: {
        name: t("routines.templates.watch.title").slice(0, 40),
        instructions: t("routines.templates.watch.prompt"),
        triggers: [],
        check: { kind: "web", url: "", intervalMin: 60 },
      },
    },
    {
      id: "folder",
      icon: "folder",
      tone: "blue",
      title: t("routines.templates.folder.title"),
      desc: t("routines.templates.folder.desc"),
      prefill: {
        name: t("routines.templates.folder.title").slice(0, 40),
        instructions: t("routines.templates.folder.prompt"),
        triggers: [
          {
            kind: "folder",
            path: "",
            events: "new",
            pattern: "*",
            recursive: false,
            cooldownMin: 5,
          },
        ],
      },
    },
  ];

  const bgState = summary.value?.background.state;
  const switches = summary.value?.counts.switches;
  const serviceProblem = bgState === "failed" || bgState === "stopped";
  const hasRoutines = page.rows.length > 0;

  return (
    <main className={styles.page} style={pageTone("orange")}>
      <header className={styles.pageHeader}>
        <div className={styles.pageHeaderInner}>
          <div className={styles.pageHeadingRow}>
            <IconTile icon="clock" tone="orange" size="lg" />
            <div className={styles.pageTitle}>
              <h1 ref={heading} tabIndex={-1}>
                {t("routines.title")}
              </h1>
              <p className={styles.note}>{t("routines.detail.subtitle")}</p>
            </div>
          </div>
          <div className={styles.pageHeaderActions}>
            <Button variant="primary" disabled={!peer} onClick={() => openRoutines("new")}>
              <Icon name="plus" size={14} />
              {t("routines.new")}
            </Button>
            {summary.error && (
              <Button variant="secondary" onClick={summary.refresh}>
                {t("common.retry")}
              </Button>
            )}
          </div>
        </div>
      </header>
      <div className={styles.pageScroll}>
        <div className={`${styles.pageContent} ${styles.stack}`}>
          {summary.value && hasRoutines && (
            <>
              <div
                className={styles.statusStrip}
                data-problem={serviceProblem || undefined}
                role="status"
              >
                <StatusDot state={serviceProblem ? "failed" : "done"} />
                <span className={styles.statusStripText}>
                  {switches
                    ? t("routines.detail.statusSwitches", {
                        state: t(`computer.state.${summary.value.background.state}`),
                        on: switches.on,
                        off: switches.off,
                      })
                    : t("routines.detail.statusLine", {
                        state: t(`computer.state.${summary.value.background.state}`),
                        count: summary.value.counts.enabled,
                      })}
                </span>
                <span className={styles.statusStripTz}>{systemTimezone()}</span>
              </div>

              <MissedRunsBanner
                routines={visible}
                states={states.value?.rows}
                settings={routineSettings.value}
                onPolicyChanged={refresh}
              />

              {summary.value.pausedUntil && (
                <div className={styles.banner} data-tone="warn">
                  <IconTile icon="pause" tone="amber" size="sm" />
                  <span className={styles.grow}>
                    {isIndefinitePause(summary.value.pausedUntil)
                      ? t("routines.pausedIndefinitely")
                      : t("routines.pausedUntil", {
                          time: routineTime(summary.value.pausedUntil, language),
                        })}
                  </span>
                  <Button
                    className={styles.toneButton}
                    disabled={action.disabled}
                    onClick={() => {
                      if (peer)
                        void action
                          .run(() => peer.call("routines.resumeAll", undefined))
                          .then((r) => {
                            if (r) refresh();
                          });
                    }}
                  >
                    {t("routines.resumeAll")}
                  </Button>
                </div>
              )}
              {summary.value.counts.awayPaused > 0 && (
                <div className={styles.banner} data-tone="warn">
                  <IconTile icon="moon" tone="amber" size="sm" />
                  <span className={styles.grow}>
                    {t("routines.away", { count: summary.value.counts.awayPaused })}
                  </span>
                  <Button
                    variant="pill"
                    aria-pressed={awayOnly}
                    onClick={() => setAwayOnly((v) => !v)}
                  >
                    {t("routines.reviewAway")}
                  </Button>
                  <Button
                    className={styles.toneButton}
                    disabled={action.disabled}
                    onClick={() => {
                      if (peer)
                        void action
                          .run(() => peer.call("routines.resumeAway", {}))
                          .then((r) => {
                            if (r) refresh();
                          });
                    }}
                  >
                    {t("routines.resume")}
                  </Button>
                </div>
              )}
            </>
          )}

          {hasRoutines && <Timeline />}

          {!!visible.length && <LayoutHint kind="routineSwitch" />}
          {!!visible.length && (
            <div className={styles.list}>
              {visible.map((routine) => (
                <RoutineItem
                  key={routine.id}
                  routine={routine}
                  bot={bots.get(routine.botId)}
                  state={states.value?.rows.get(routine.id)}
                  pausedUntil={states.value?.pausedUntil}
                  asOf={states.value?.at}
                  open={() => openRoutines(routine.id)}
                  duplicate={() =>
                    openRoutines("new", routine.botId, {
                      name: t("routines.copyName", { name: routine.name }).slice(0, 40),
                      instructions: routine.instructions,
                      triggers: routine.triggers.map((trigger) => trigger.config),
                      notify: routine.notify,
                      check: routine.check ?? undefined,
                    })
                  }
                  remove={() =>
                    openRoutines(routine.id, undefined, undefined, { confirmDelete: true })
                  }
                />
              ))}
            </div>
          )}

          {states.loading && !!visible.length && <p role="status">{t("common.loading")}</p>}
          {states.error && (
            <p role="alert" className={styles.error}>
              {t(states.error)} <Button onClick={states.refresh}>{t("common.retry")}</Button>
            </p>
          )}
          {page.loading && <p role="status">{t("common.loading")}</p>}

          {!page.loading && !page.error && !hasRoutines && (
            <div className={styles.empty}>
              <IconTile icon="clock" tone="orange" size="lg" className={styles.emptyMark} />
              <strong className={styles.emptyTitle}>{t("routines.emptyTitle")}</strong>
              <p className={styles.note}>{t("routines.detail.subtitle")}</p>
              <div className={styles.templateGrid}>
                {templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className={styles.templateCard}
                    disabled={!peer}
                    onClick={() => openRoutines("new", undefined, tpl.prefill)}
                  >
                    <IconTile icon={tpl.icon} tone={tpl.tone} size="sm" />
                    <strong>{tpl.title}</strong>
                    <span>{tpl.desc}</span>
                  </button>
                ))}
              </div>
              <p className={styles.note}>{t("routines.templates.hint")}</p>
            </div>
          )}

          {(page.error || action.error) && (
            <p role="alert" className={styles.error}>
              {t(page.error ?? action.error ?? "routines.failed")}{" "}
              <Button onClick={refresh}>{t("common.retry")}</Button>
            </p>
          )}
          {page.more && (
            <Button variant="secondary" disabled={page.loading} onClick={() => void page.next()}>
              {t("routines.more")}
            </Button>
          )}
          {hasRoutines && (
            <p className={styles.footerCentered}>
              {t(
                exitBehavior === "continue"
                  ? "routines.footerContinue"
                  : exitBehavior === "stop"
                    ? "routines.footerStop"
                    : "routines.footer",
              )}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
