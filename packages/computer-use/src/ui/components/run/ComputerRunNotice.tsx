import { bringAskKey } from "@pibot/computer-use-contract/full";
import { hostPlatform, useNavigation, useRpc, useT } from "@pibot/renderer-kit";
import { Button, IconTile, StatusDot } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import styles from "../computer.module.css";
import { computerErrorKey } from "../presentation.ts";
import { useComputerStates } from "../state-store.ts";

function formatTimer(expiresAt: string | undefined, now: number): string | undefined {
  if (!expiresAt) return undefined;
  const deadline = Date.parse(expiresAt);
  if (!Number.isFinite(deadline)) return undefined;
  const sec = Math.max(0, Math.ceil((deadline - now) / 1000));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

/**
 * Run-level computer notices under a reply: the foreground request (also on the live island,
 * either place may answer it), waiting for the foreground, and "stopped, grant revoked".
 */
export function ComputerRunNotice({
  botId,
  runId,
  showActive = true,
  showStopped = true,
}: {
  botId: string;
  runId: string;
  /** Only the active step group of a split-message run shows live foreground / pause cards. */
  showActive?: boolean;
  /** A run has one stop: only the step group where it happened says so (maintainers 2026-11-14). */
  showStopped?: boolean;
}) {
  const t = useT();
  const { peer } = useRpc();
  const { navigate } = useNavigation();
  const state = useComputerStates().get(botId);
  const [busy, setBusy] = useState(false);
  /** The card whose box is ticked: the next card, maybe for another app, starts without a tick. */
  const [skipFor, setSkipFor] = useState<string>();
  const [error, setError] = useState<{ card: string; key: ReturnType<typeof computerErrorKey> }>();
  const [now, setNow] = useState(Date.now);
  const locked = useRef(false);
  const isAsking = !!(
    state &&
    state.runId === runId &&
    showActive &&
    state.foreground?.status === "asking"
  );
  useEffect(() => {
    if (!isAsking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isAsking]);
  if (!state || state.runId !== runId) return null;
  const foreground = state.foreground;
  if (showActive && foreground?.status === "asking") {
    const countdown = formatTimer(foreground.expiresAt, now);
    const skipApp = skipFor === foreground.requestId;
    const answer = async (allow: boolean) => {
      if (!peer || locked.current) return;
      locked.current = true;
      setBusy(true);
      setError(undefined);
      try {
        await peer.call("computer.foreground.resolve", {
          requestId: foreground.requestId,
          allow,
          ...(allow && skipApp ? { skipFutureAsk: true } : {}),
        });
      } catch (e) {
        setError({ card: foreground.requestId, key: computerErrorKey(e) });
      } finally {
        locked.current = false;
        setBusy(false);
      }
    };
    return (
      <section className={styles.foregroundAsk} aria-label={t("computerUse.foreground.label")}>
        <div className={styles.foregroundTop}>
          <IconTile icon="hand" tone="amber" size="sm" />
          <strong>{t("computerUse.foreground.title")}</strong>
          {countdown && (
            <span className={styles.foregroundTimer} role="timer">
              {countdown}
            </span>
          )}
        </div>
        <p className={styles.foregroundBody}>
          {t(
            foreground.visibilityReason
              ? bringAskKey(foreground.visibilityReason, hostPlatform())
              : "computerUse.foreground.ask",
            { app: foreground.app.name, action: foreground.action },
          )}
          {error?.card === foreground.requestId && <> · {t(error.key)}</>}
        </p>
        {!foreground.visibilityReason && (
          <label className={styles.foregroundSkipCheck}>
            <input
              type="checkbox"
              checked={skipApp}
              disabled={busy || !peer}
              onChange={(event) =>
                setSkipFor(event.currentTarget.checked ? foreground.requestId : undefined)
              }
            />
            <span>{t("computerUse.foreground.skipApp", { app: foreground.app.name })}</span>
          </label>
        )}
        <div className={styles.foregroundActions}>
          <Button variant="secondary" disabled={busy || !peer} onClick={() => void answer(false)}>
            {t("computerUse.foreground.skip")}
          </Button>
          <Button
            className={styles.primary}
            loading={busy}
            disabled={!peer}
            onClick={() => void answer(true)}
          >
            {t(
              foreground.visibilityReason
                ? "computerUse.foreground.bringAllow"
                : "computerUse.foreground.allow",
            )}
          </Button>
        </div>
      </section>
    );
  }
  if (showActive && foreground && foreground.status !== "running")
    return (
      <p className={styles.chatNote} role="status">
        <StatusDot state="waiting" />
        {t(`computerUse.foreground.${foreground.status}`, {
          app: foreground.app.name,
          position: foreground.queuePosition ?? 1,
        })}
      </p>
    );
  if (showActive && state.state === "paused")
    return (
      <p className={styles.chatNote} role="status">
        <StatusDot state="waiting" />
        {t(
          state.pausedBy === "activity"
            ? "computerUse.chat.pausedActivity"
            : state.grant
              ? "computerUse.state.paused"
              : "computerUse.state.taskHeld",
        )}
      </p>
    );
  if (state.state === "stopped" && showStopped)
    return (
      <p className={styles.chatNote} role="status">
        <StatusDot state="stopped" />
        <span>{t("computerUse.chat.stopped")}</span>
        <button
          type="button"
          className={styles.logLink}
          onClick={() => navigate({ name: "audit", auditBotId: botId })}
        >
          {t("computerUse.chat.viewLog")}
        </button>
      </p>
    );
  return null;
}
