import { approvalText, routineCheckAccessFixable, routineCheckErrorText } from "@pibot/client-core";
import type { InboxItem } from "@pibot/protocol";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { CheckAccessAllowButton, useRoutineAction, useRoutineNavigation } from "@pibot/routines/ui";
import { Button } from "@pibot/ui";
import { useState } from "react";
import { ApprovalCard } from "../../chat/tools/ApprovalCard.tsx";
import styles from "./inbox.module.css";

export type RoutineInboxItem = Extract<
  InboxItem,
  {
    kind:
      | "routine_approval"
      | "routine_missed"
      | "routines_paused_away"
      | "routine_trigger_error"
      | "routine_check_error";
  }
>;
export function RoutineInboxCard({
  item,
  refresh,
  record,
}: {
  item: RoutineInboxItem;
  refresh(): Promise<void>;
  record(item: InboxItem): void;
}) {
  const { peer } = useRpc(),
    { t, language } = useSettings(),
    { openRoutines } = useRoutineNavigation();
  const action = useRoutineAction();
  const [future, setFuture] = useState<"" | "catchup" | "skip" | "ask">("");
  const [restored, setRestored] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [checkNotice, setCheckNotice] = useState<{
    tone: "ok" | "error";
    text: string;
    handled?: boolean;
  }>();
  const missed = item.kind === "routine_missed" ? item.run : undefined;
  const tooOld =
    !!missed &&
    (missed.errorCode === "missed_too_old" ||
      Date.now() - Date.parse(missed.scheduledFor) > 86400000);
  const title =
    item.kind === "routine_approval"
      ? approvalText(item.approval, language).title
      : item.kind === "routine_missed"
        ? t("routines.missedCard")
        : item.kind === "routines_paused_away"
          ? t("routines.awayCard", { count: item.count })
          : item.kind === "routine_check_error"
            ? t("routines.checkFirst.failureNotice", {
                name: item.routine.name,
                count: item.checkSummary.consecutiveFailures,
                reason: routineCheckErrorText(
                  item.checkSummary.lastErrorCode,
                  item.checkSummary.lastErrorMessage,
                  t,
                ),
              })
            : t("routines.triggerErrorCard", { name: item.routine.name });
  async function resolveMissed(mode: "catchup" | "skip") {
    if (!peer || !missed) return;
    const result = await action.run(async () => {
      const resolved = await peer.call("routines.missed.resolve", {
        runId: missed.id,
        action: mode,
        ...(future ? { missedPolicy: future } : {}),
      });
      if (
        resolved.id !== missed.id ||
        resolved.routineId !== missed.routineId ||
        resolved.status === "missed"
      )
        throw new Error("Missed run receipt changed");
      return resolved;
    });
    if (result) {
      record({ ...item, kind: "routine_missed", run: result });
      setAcknowledged(true);
      await refresh();
    }
  }
  return (
    <article className={styles.card} aria-label={title}>
      <header className={styles.cardHeader}>
        <strong>{title}</strong>
      </header>
      {item.kind === "routine_approval" ? (
        <div className={styles.approvalBody}>
          <ApprovalCard
            inbox
            conversationId={item.conversationId}
            approval={item.approval}
            refresh={refresh}
            decide={async (id, decision, remember, preauthorize) => {
              if (!peer) throw new Error("Disconnected");
              // Routine approvals never persist secret consent.
              await peer.call("approvals.resolve", {
                id,
                decision,
                remember: item.approval.rememberOnly === "secrets" ? false : remember,
                preauthorize,
              });
            }}
          />
        </div>
      ) : missed ? (
        <div className={styles.memoryBody}>
          <time dateTime={missed.scheduledFor}>
            {new Date(missed.scheduledFor).toLocaleString(language)}
          </time>
          {!acknowledged &&
          (missed.status === "missed" ||
            (missed.status === "skipped_missed" && missed.errorCode === "missed_too_old")) ? (
            <>
              {tooOld && <p>{t("routines.missedTooOld")}</p>}
              <label>
                {t("routines.futureMissed")}{" "}
                <select
                  value={future}
                  disabled={action.disabled}
                  onChange={(event) => setFuture(event.currentTarget.value as typeof future)}
                >
                  <option value="">{t("routines.futureUnchanged")}</option>
                  <option value="catchup">{t("routines.futureCatchup")}</option>
                  <option value="skip">{t("routines.futureSkip")}</option>
                  <option value="ask">{t("routines.futureAsk")}</option>
                </select>
              </label>
              <div className={styles.links}>
                <Button disabled={action.disabled} onClick={() => void resolveMissed("skip")}>
                  {t("routines.skipOnce")}
                </Button>
                {missed.status === "missed" && !tooOld && (
                  <Button disabled={action.disabled} onClick={() => void resolveMissed("catchup")}>
                    {t("routines.catchupNow")}
                  </Button>
                )}
              </div>
            </>
          ) : (
            <p role="status">{t(`routines.status.${missed.status}`)}</p>
          )}
        </div>
      ) : item.kind === "routines_paused_away" ? (
        <div className={styles.memoryBody}>
          <p role="status">{t(restored ? "routines.awayRestored" : "routines.away")}</p>
          {!restored && (
            <Button
              disabled={action.disabled}
              onClick={() => {
                if (peer)
                  void action.run(async (signal) => {
                    await peer.call("routines.resumeAway", {});
                    const summary = await peer.call("routines.summary", undefined);
                    signal.throwIfAborted();
                    if (!summary.counts.awayPaused) setRestored(true);
                    await refresh();
                  });
              }}
            >
              {t("routines.resumeAwayAll")}
            </Button>
          )}
        </div>
      ) : item.kind === "routine_check_error" ? (
        <>
          <p className={styles.cardText}>{t("routines.checkFirst.failureNote")}</p>
          {checkNotice && (
            <p
              role={checkNotice.tone === "error" ? "alert" : "status"}
              className={checkNotice.tone === "error" ? styles.error : styles.result}
            >
              {checkNotice.text}
            </p>
          )}
          <div className={styles.links}>
            {!checkNotice?.handled && (
              <>
                {routineCheckAccessFixable(item.checkSummary.lastErrorCode) && (
                  <CheckAccessAllowButton routine={item.routine} onDone={() => void refresh()} />
                )}
                <Button
                  disabled={action.disabled}
                  onClick={() => {
                    if (!peer) return;
                    void action.run(async () => {
                      const result = await peer.call("routines.checkNow", {
                        id: item.routine.id,
                        wakeOnChange: true,
                      });
                      if (result.outcome === "failed") {
                        setCheckNotice({
                          tone: "error",
                          text: t("routines.checkFirst.retriedFailed", {
                            reason: routineCheckErrorText(result.errorCode, result.errorMessage, t),
                          }),
                        });
                      } else {
                        setCheckNotice({
                          tone: "ok",
                          handled: true,
                          text: t("routines.checkFirst.retriedOk", {
                            outcome: t(`routines.checkFirst.outcome.${result.outcome}`),
                          }),
                        });
                      }
                      await refresh();
                    });
                  }}
                >
                  {t("routines.checkFirst.retry")}
                </Button>
                <Button
                  variant="secondary"
                  disabled={action.disabled}
                  onClick={() => {
                    if (!peer) return;
                    void action.run(async () => {
                      await peer.call("routines.setEnabled", {
                        id: item.routine.id,
                        enabled: false,
                      });
                      setCheckNotice({
                        tone: "ok",
                        handled: true,
                        text: t("routines.checkFirst.pausedDone"),
                      });
                      await refresh();
                    });
                  }}
                >
                  {t("routines.checkFirst.pause")}
                </Button>
              </>
            )}
            <Button
              variant="secondary"
              disabled={action.busy}
              onClick={() => openRoutines(item.routine.id)}
            >
              {t("routines.checkFirst.edit")}
            </Button>
            {!checkNotice?.handled && (
              <Button
                variant="ghost"
                disabled={action.disabled}
                onClick={() => {
                  if (!peer) return;
                  void action.run(async () => {
                    await peer.call("routines.dismissCheckFailure", { id: item.routine.id });
                    setCheckNotice({
                      tone: "ok",
                      handled: true,
                      text: t("routines.checkFirst.dismissedDone"),
                    });
                    await refresh();
                  });
                }}
              >
                {t("routines.checkFirst.dismiss")}
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className={styles.result}>{t("routines.triggerErrorNote")}</p>
      )}
      {item.kind !== "routine_check_error" && (
        <div className={styles.links}>
          <Button
            disabled={action.busy}
            onClick={() =>
              openRoutines(
                item.kind === "routine_trigger_error"
                  ? item.routine.id
                  : (missed?.routineId ?? undefined),
              )
            }
          >
            {t("routines.reviewTask")}
          </Button>
        </div>
      )}
      {action.error && (
        <p role="alert" className={styles.error}>
          {t(action.error)}
        </p>
      )}
    </article>
  );
}
