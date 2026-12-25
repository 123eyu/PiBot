import {
  routineCheckAccessFixable,
  routineCheckErrorText,
  routineCheckStatsLine,
  routineCheckTotalsLine,
  routineCheckWeeklySavingsLine,
} from "@pibot/client-core";
import { isIndefinitePause, type Routine } from "@pibot/protocol";
import {
  BotAvatar,
  goneModelText,
  useMissingModel,
  useRpc,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, Chip, Icon, StatusDot, Switch, type Tone } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { CheckAccessAllowButton } from "../editor/CheckAccessAllowButton.tsx";
import { CheckNoiseStrip } from "../editor/CheckNoiseStrip.tsx";
import type { RoutineBot } from "../editor/use-routine-bot.ts";
import { routineTime } from "../format-time.ts";
import { useRoutineAction } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import { routineScheduleSummary, routineSummary } from "../shell/summary.ts";
import { runFailureKey } from "../timeline/RunHistory.tsx";
import { hasRetiredTrigger, watchesEvents } from "../triggers/app-trigger-text.ts";
import { systemTimezone } from "../triggers/cron.ts";
import type { RoutineRowState } from "./rows.ts";

export function RoutineItem({
  routine,
  bot,
  state,
  pausedUntil,
  asOf,
  open,
  duplicate,
  remove,
}: {
  routine: Routine;
  /** Loaded once per Bot by the list (useRoutineBots). */
  bot: RoutineBot | undefined;
  state?: RoutineRowState;
  pausedUntil?: string | null;
  asOf?: string;
  open(): void;
  duplicate(): void;
  remove(): void;
}) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const action = useRoutineAction();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const referencesUnsupported = bot?.category === "image" && !bot.imageScheduleAvailable;
  const enablingBlocked = !bot || referencesUnsupported || !!routine.authorizationError;
  const recent = state?.lastResult ?? state?.onceOutcome;
  const goneModel = useMissingModel(
    recent?.errorCode === "no_model" || recent?.errorCode === "model_not_configured",
    [routine.botId],
  );
  const checkSummary = state?.checkSummary;
  const checkSavings = checkSummary ? routineCheckWeeklySavingsLine(checkSummary, t) : null;
  const checkTotals = checkSummary ? routineCheckTotalsLine(checkSummary, t) : null;
  const status = state?.active?.status;
  const paused = pausedUntil && new Date(pausedUntil) > new Date(asOf ?? Date.now());
  const consumed =
    routine.triggers.length === 1 &&
    routine.triggers[0]?.config.kind === "once" &&
    !!routine.triggers[0].state.consumedAt;
  const inactiveLabel = routine.authorizationError
    ? t("routines.reauthorizationRequired")
    : !routine.enabled
      ? t("routines.disabled")
      : routine.pausedReason
        ? t(`routines.paused.${routine.pausedReason}`)
        : paused
          ? isIndefinitePause(pausedUntil)
            ? t("routines.pausedIndefinitely")
            : t("routines.pausedUntil", { time: routineTime(pausedUntil, language) })
          : consumed
            ? state?.onceOutcome
              ? t(`routines.status.${state.onceOutcome.status}`)
              : t("routines.once.consumed")
            : t("routines.idle");
  const stateLabel = !state
    ? t("routines.statusUnknown")
    : status
      ? t(`routines.status.${status}`)
      : inactiveLabel;
  const schedulingStopped =
    !!routine.authorizationError || !routine.enabled || !!routine.pausedReason || !!paused;
  const nextLabel = !state
    ? null
    : schedulingStopped || consumed
      ? null
      : state.nextAt
        ? routineTime(state.nextAt, language)
        : routine.triggers.length > 0 &&
            routine.triggers.every((trigger) => trigger.config.kind === "webhook")
          ? t("routines.webhook.onCall")
          : routine.triggers.some((trigger) => watchesEvents(trigger.config))
            ? t("routines.onChange")
            : null;
  const timezone = systemTimezone();
  const singleTrigger =
    !routine.check && routine.triggers.length === 1 ? routine.triggers[0]?.config : undefined;
  const localScheduleAt =
    (singleTrigger?.kind === "cron" || singleTrigger?.kind === "once") &&
    singleTrigger.timezone !== timezone
      ? singleTrigger.kind === "once"
        ? singleTrigger.at
        : (state?.nextAt ?? state?.referenceScheduleAt)
      : undefined;

  const isFailed = Boolean(
    checkSummary?.failureNoticeActive ||
      recent?.status === "failed" ||
      recent?.status === "timeout",
  );
  const tone: Tone =
    status === "running"
      ? "blue"
      : status === "waiting" || routine.authorizationError
        ? "amber"
        : schedulingStopped || consumed
          ? "neutral"
          : isFailed
            ? "red"
            : "orange";

  const showChip = Boolean(status || schedulingStopped || consumed);
  const rawSchedule = routineScheduleSummary(routine, language, t);
  const localTzSuffix = ` · ${timezone}`;
  const scheduleText = rawSchedule.endsWith(localTzSuffix)
    ? rawSchedule.slice(0, -localTzSuffix.length)
    : rawSchedule;

  const failureReason = checkSummary?.failureNoticeActive
    ? routineCheckErrorText(checkSummary.lastErrorCode, checkSummary.lastErrorMessage, t)
    : recent?.errorCode
      ? goneModel
        ? goneModelText(t, {
            provider: goneModel.bot.modelProvider,
            model: goneModel.model,
            bot: goneModel.bot.name,
          })
        : t(runFailureKey(recent.errorCode))
      : null;

  const lastRunSegment = !isFailed
    ? checkSummary
      ? (checkSavings ?? routineCheckStatsLine(checkSummary, t) ?? checkTotals)
      : recent
        ? [
            routineTime(recent.finishedAt ?? recent.scheduledFor, language),
            t(`routines.status.${recent.status}`),
            recent.reason === "catchup" ? t("routines.reason.catchup") : null,
            recent.summary ? routineSummary(recent.summary) : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : !nextLabel && state
          ? `${t("routines.last")} · ${t("routines.none")}`
          : null
    : null;

  const runNow = () => {
    if (!peer || enablingBlocked || routine.deletedAt) return;
    if (routine.check) {
      void action.run(() => peer.call("routines.checkNow", { id: routine.id, wakeOnChange: true }));
    } else {
      void action.run(() => peer.call("routines.runNow", { id: routine.id }));
    }
  };

  const canQuickRun = !enablingBlocked && !routine.deletedAt && !schedulingStopped && !consumed;

  return (
    <div
      className={styles.item}
      data-tone={tone}
      data-failed={isFailed || undefined}
      data-disabled={!routine.enabled || undefined}
    >
      <div className={styles.itemMain}>
        <BotAvatar
          bot={bot}
          unknown={!bot}
          size={36}
          state={
            status === "running"
              ? "working"
              : status === "waiting"
                ? "waiting"
                : status === "scheduled"
                  ? "thinking"
                  : "idle"
          }
          label={`${bot?.name ?? routine.botId} · ${stateLabel}`}
        />
        <button type="button" className={styles.open} onClick={open}>
          <span className={styles.itemHead}>
            <strong className={styles.itemTitle}>{routine.name}</strong>
            {showChip && (
              <Chip
                tone={tone === "red" ? "danger" : tone === "orange" ? "neutral" : tone}
                className={styles.stateChip}
              >
                {status && (
                  <StatusDot
                    state={
                      status === "running"
                        ? "running"
                        : status === "scheduled"
                          ? "queued"
                          : "waiting"
                    }
                  />
                )}
                {stateLabel}
              </Chip>
            )}
          </span>
          <span className={styles.itemMeta}>
            <span>{scheduleText}</span>
            {localScheduleAt && (
              <>
                <span aria-hidden>·</span>
                <span>
                  {t("routines.detail.localSchedule", {
                    time: routineTime(localScheduleAt, language, timezone),
                  })}
                </span>
              </>
            )}
            {nextLabel && !isFailed && (
              <>
                <span aria-hidden>·</span>
                <span>
                  {t("routines.next")} {nextLabel}
                </span>
              </>
            )}
            {lastRunSegment && (
              <>
                <span aria-hidden>·</span>
                <span className={styles.itemMetaTail}>{lastRunSegment}</span>
              </>
            )}
            {isFailed && (
              <>
                <span aria-hidden>·</span>
                <span className={styles.itemFailText}>
                  {failureReason
                    ? `${t("routines.detail.failedBannerTitle")}${language === "zh" ? "：" : ": "}${failureReason}`
                    : t("routines.detail.failedBannerTitle")}
                </span>
                <span aria-hidden>·</span>
                <span className={styles.itemSeeReason}>{t("routines.seeReason")}</span>
              </>
            )}
          </span>
          {routine.authorizationError && (
            <span className={styles.warn}>
              {t("routines.reauthorizationRequired")} · {t("routines.reauthorizationHint")}
            </span>
          )}
          {referencesUnsupported && (
            <span className={styles.warn}>{t("media.routineReferencesUnsupported")}</span>
          )}
          {(routine.preauth.some((record) => record.invalidReason === "workspace") ||
            state?.workspaceUnavailable === "workspace") && (
            <span className={styles.warn}>
              {/* Naming the folder is what lets the person fix it; the task itself opens the editor. */}
              {state?.workspaceMissing?.length
                ? t("routines.workspaceUnavailableFolders", {
                    folders: state.workspaceMissing.join(language === "zh" ? "、" : ", "),
                  })
                : t("routines.workspaceUnavailable")}
            </span>
          )}
          {/* The run skips a deleted reference folder, so this is a note, not a failure. */}
          {!!state?.workspaceReferenceMissing?.length && (
            <span className={styles.warn}>
              {t("routines.workspaceReferenceMissing", {
                folders: state.workspaceReferenceMissing.join(language === "zh" ? "、" : ", "),
              })}
            </span>
          )}
          {/* Re-picking the folder cannot fix an offline target, so it gets its own words. */}
          {(routine.preauth.some((record) => record.invalidReason === "runner") ||
            state?.workspaceUnavailable === "runner") && (
            <span className={styles.warn}>{t("routines.runnerUnavailable")}</span>
          )}
          {hasRetiredTrigger(routine.triggers.map((trigger) => trigger.config)) && (
            <span className={styles.warn}>{t("routines.githubRetired")}</span>
          )}
          {!!state?.attentionCount && (
            <span className={styles.warn}>
              {t("routines.attention", { count: state.attentionCount })}
            </span>
          )}
        </button>

        <div className={styles.itemControls}>
          {isFailed && !enablingBlocked && !routine.deletedAt ? (
            <Button
              variant="secondary"
              className={styles.itemActionBtn}
              disabled={action.disabled}
              onClick={runNow}
            >
              {t("routines.detail.tryAgain")}
            </Button>
          ) : (
            canQuickRun && (
              <Button
                variant="secondary"
                className={`${styles.itemActionBtn} ${styles.itemQuickRun}`}
                disabled={action.disabled}
                onClick={runNow}
              >
                {t(routine.check ? "routines.detail.checkNow" : "routines.runNow")}
              </Button>
            )
          )}
          <Switch
            label={`${t("routines.enabled")} · ${routine.name}`}
            checked={routine.enabled}
            disabled={
              action.disabled ||
              !!routine.deletedAt ||
              (!routine.enabled && (enablingBlocked || !!consumed))
            }
            onCheckedChange={(enabled) => {
              if (peer && (!enabled || !enablingBlocked))
                void action.run(() =>
                  peer.call("routines.setEnabled", { id: routine.id, enabled }),
                );
            }}
          />
          <div className={styles.itemMenuWrap} ref={menuRef}>
            <button
              type="button"
              className={styles.itemMenuTrigger}
              aria-label={t("routines.moreActions")}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((openNow) => !openNow)}
            >
              <Icon name="more" size={16} />
            </button>
            {menuOpen && (
              <div className={styles.itemMenuPopover} role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className={styles.itemMenuOption}
                  onClick={() => {
                    setMenuOpen(false);
                    open();
                  }}
                >
                  {t("routines.detail.editSettings")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.itemMenuOption}
                  onClick={() => {
                    setMenuOpen(false);
                    duplicate();
                  }}
                >
                  {t("routines.duplicate")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={`${styles.itemMenuOption} ${styles.itemMenuDanger}`}
                  onClick={() => {
                    setMenuOpen(false);
                    remove();
                  }}
                >
                  {t("common.delete")}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {checkSummary?.failureNoticeActive &&
        routineCheckAccessFixable(checkSummary.lastErrorCode) && (
          <div role="alert" className={styles.checkFailureStrip}>
            <p className={styles.checkFailureText}>
              {t("routines.checkFirst.failureNoticeInline", {
                count: checkSummary.consecutiveFailures,
                reason: routineCheckErrorText(
                  checkSummary.lastErrorCode,
                  checkSummary.lastErrorMessage,
                  t,
                ),
              })}
            </p>
            <div className={styles.checkFailureActions}>
              <CheckAccessAllowButton routine={routine} />
              <Button variant="ghost" disabled={action.busy} onClick={open}>
                {t("routines.checkFirst.edit")}
              </Button>
            </div>
          </div>
        )}
      {checkSummary?.noiseSuggestion && (
        <CheckNoiseStrip
          routineId={routine.id}
          suggestion={checkSummary.noiseSuggestion}
          disabled={action.disabled || !!routine.deletedAt}
        />
      )}
      {action.error && (
        <p role="alert" className={styles.error}>
          {t(action.error)}
        </p>
      )}
    </div>
  );
}
