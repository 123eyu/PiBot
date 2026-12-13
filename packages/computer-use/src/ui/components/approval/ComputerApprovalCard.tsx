import {
  approvalCountdown,
  approvalDeadline,
  approvalExplanation,
  approvalText,
} from "@pibot/client-core";
import type {
  Approval,
  ComputerApprovalRequest,
  ComputerGrantChoiceDuration,
} from "@pibot/computer-use-contract/full";
import {
  ApprovalExplanation,
  approvalStyles,
  BotAvatar,
  useRpc,
  useSettings,
  useWorkspace,
} from "@pibot/renderer-kit";
import { Button, Icon, SegmentedControl } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import styles from "../computer.module.css";
import { computerErrorKey, isDesktopApp } from "../presentation.ts";
import { SystemPermissionRows } from "../settings/SystemPermissions.tsx";

type Request = ComputerApprovalRequest;

function MonitorIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </svg>
  );
}

/** The always-list and the card list only hold desktop apps; the Bot browser is a website matter. */
function initialSelection(request: Request) {
  return new Set(
    request.apps
      .filter(
        (app) =>
          isDesktopApp(app.id) &&
          !app.blocked &&
          (app.suggested ||
            request.alwaysAppIds.some((id) => id.toLowerCase() === app.id.toLowerCase())),
      )
      .map((app) => app.id),
  );
}

function LockIcon() {
  return (
    <svg
      aria-hidden="true"
      className={styles.lockIcon}
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

function CountdownRing({ remaining, total }: { remaining: number; total: number }) {
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 0;
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <svg aria-hidden="true" className={styles.countdownRing} viewBox="0 0 18 18">
      <circle cx="9" cy="9" r={r} className={styles.ringTrack} />
      <circle
        cx="9"
        cy="9"
        r={r}
        className={styles.ringFill}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - ratio)}
        transform="rotate(-90 9 9)"
      />
    </svg>
  );
}

/**
 * "Wants to use your computer" card. Resolves through `computer.grant.resolve`, not
 * `approvals.resolve`, so the extended choices (apps, duration, foreground, coordinates)
 * reach brain in one call; the backend's event/read remains the only proof of the outcome.
 */
export function ComputerApprovalCard({
  approval,
  request,
  refresh,
  inbox = false,
}: {
  approval: Approval;
  request: Request;
  refresh(): Promise<void>;
  inbox?: boolean;
}) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const bot = useWorkspace().bots.find((item) => item.id === approval.botId);
  const [selected, setSelected] = useState(() => initialSelection(request));
  const [duration, setDuration] = useState<ComputerGrantChoiceDuration>("task");
  const [foregroundAsk, setForegroundAsk] = useState(true);
  // Always off by default, even when this request is specifically about coordinates.
  const [coordinates, setCoordinates] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof computerErrorKey>>();
  const [now, setNow] = useState(Date.now);
  const active = useRef(true);
  const locked = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const { remaining, pauses, paused, expired } = approvalDeadline(approval, now);
  const totalWindowMs = Math.max(
    60_000,
    (Date.parse(approval.expiresAt) || Date.now()) - (Date.parse(approval.createdAt) || Date.now()),
  );
  useEffect(() => {
    if (approval.status !== "pending") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [approval.status]);
  useEffect(() => {
    if (remaining === 0 && approval.status === "pending")
      void refresh().catch(() => {
        if (active.current) setError("computerUse.error.failed");
      });
  }, [remaining, approval.status, refresh]);
  const apps = request.apps.filter((app) => isDesktopApp(app.id));
  const acceptsImages = request.modelAcceptsImages === true;
  const isRoutineCard = approval.source === "routine" || approval.source === "trial";
  const external = approval.explanation?.some((step) => step.code === "external_request_approval");
  const canPreauthorize =
    approval.source === "routine" &&
    !!approval.canPreauthorize &&
    approval.risk !== "danger" &&
    !(acceptsImages && coordinates);
  const canChooseAlways = !paused && !external && (!isRoutineCard || canPreauthorize);
  const effectiveDuration: ComputerGrantChoiceDuration =
    duration === "always" && !canChooseAlways ? "task" : duration;
  const nonPreauthReason =
    isRoutineCard && !canPreauthorize
      ? acceptsImages && coordinates
        ? ("unrestricted_computer" as const)
        : approval.nonPreauthorizableReason
      : undefined;
  const inAlways = (id: string) =>
    request.alwaysAppIds.some((always) => always.toLowerCase() === id.toLowerCase());
  // Chat "always" adds checked apps to the Bot's always-list; routine "always" preauthorizes only this routine.
  const resolve = async (decision: "allow" | "deny") => {
    if (!peer || locked.current || expired) return;
    if (decision === "allow" && selected.size === 0) return;
    locked.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await peer.call(
        "computer.grant.resolve",
        decision === "allow"
          ? {
              approvalId: approval.id,
              decision,
              apps: [...selected],
              duration: effectiveDuration,
              foregroundAsk,
              allowCoordinates: acceptsImages && coordinates,
            }
          : { approvalId: approval.id, decision },
      );
      await refresh();
    } catch (e) {
      if (active.current) setError(computerErrorKey(e));
      try {
        await refresh();
      } catch {
        // The error above is already shown; a failed reread cannot change the decision.
      }
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  };
  const disabled = !peer || busy || expired;
  const reasonKey = `computerUse.card.reason.${request.reason}` as const;
  const durationOptions: { value: ComputerGrantChoiceDuration; label: string }[] = [
    { value: "task", label: t("computerUse.duration.task") },
    { value: "today", label: t("computerUse.duration.today") },
    ...(canChooseAlways
      ? [{ value: "always" as const, label: t("computerUse.duration.always") }]
      : []),
  ];
  const screenNotice = acceptsImages
    ? request.providerName
      ? t("computerUse.card.noticeProvider", { provider: request.providerName })
      : t("computerUse.card.noticeLocal")
    : t("computerUse.card.noticeNoImages");
  return (
    <section
      tabIndex={-1}
      id={`approval-${approval.id}`}
      className={`${approvalStyles.approval} ${inbox ? approvalStyles.inbox : styles.card}`}
      data-tone="pink"
      aria-label={t("computerUse.card.label")}
    >
      <header className={styles.grantHeader}>
        {bot ? (
          <BotAvatar bot={bot} size={26} label={bot.name} />
        ) : (
          <span aria-hidden="true">
            <MonitorIcon />
          </span>
        )}
        <div className={styles.grantHeading}>
          <strong>{approvalText(approval, language).title}</strong>
          <p className={styles.grantSub}>
            {request.reason === "first" || (!acceptsImages && request.reason === "coordinates")
              ? t("computerUse.card.subtitle")
              : t(reasonKey)}
          </p>
        </div>
      </header>
      <ApprovalExplanation {...approvalExplanation(approval, t)} />
      <SystemPermissionRows compact />
      <div className={styles.appPills}>
        {apps.map((app) => {
          const isLocked = app.blocked;
          const always = inAlways(app.id);
          if (isLocked) {
            return (
              <span key={app.id} className={styles.appPill} data-locked>
                <LockIcon />
                <span className={styles.appPillName}>{app.name}</span>
                <span className={styles.pillHint} data-tone="danger">
                  {t("computerUse.card.blocked")}
                </span>
              </span>
            );
          }
          return (
            <label key={app.id} className={styles.appPill}>
              <input
                type="checkbox"
                checked={selected.has(app.id)}
                disabled={disabled}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setSelected((old) => {
                    const next = new Set(old);
                    if (checked) next.add(app.id);
                    else next.delete(app.id);
                    return next;
                  });
                }}
              />
              <span className={styles.appPillName}>{app.name}</span>
              {always ? (
                <span className={styles.pillHint} data-tone="muted">
                  {t("computerUse.card.inAlways")}
                </span>
              ) : (
                app.suggested && (
                  <span className={styles.pillHint}>{t("computerUse.card.suggested")}</span>
                )
              )}
            </label>
          );
        })}
      </div>
      <div className={styles.durationRow}>
        <span>{t("computerUse.card.duration")}</span>
        <SegmentedControl<ComputerGrantChoiceDuration>
          label={t("computerUse.card.duration")}
          value={effectiveDuration}
          disabled={disabled}
          options={durationOptions}
          onValueChange={setDuration}
        />
      </div>
      <ul className={styles.cardNotices}>
        <li>
          <Icon name="image" size={13} />
          <span>{screenNotice}</span>
        </li>
        <li>
          <Icon name="shield" size={13} />
          <span>{t("computerUse.card.noticePassword")}</span>
        </li>
      </ul>
      {moreOpen && (
        <div className={styles.morePanel}>
          <label className={styles.optionRow}>
            <input
              type="checkbox"
              checked={foregroundAsk}
              disabled={disabled}
              onChange={(event) => setForegroundAsk(event.currentTarget.checked)}
            />
            <span className={styles.optionText}>{t("computerUse.card.foregroundAsk")}</span>
          </label>
          {acceptsImages && (
            <label className={styles.optionRow}>
              <input
                type="checkbox"
                checked={coordinates}
                disabled={disabled}
                onChange={(event) => setCoordinates(event.currentTarget.checked)}
              />
              <span className={styles.optionText}>
                <span>{t("computerUse.card.coordinates")}</span>
                <small>{t("computerUse.card.coordinatesNote")}</small>
                {request.coordinatesRequested && (
                  <small>{t("computerUse.card.coordinatesRequested")}</small>
                )}
              </span>
            </label>
          )}
          {!paused && !external && !isRoutineCard && (
            <p className={styles.moreNote}>{t("computerUse.card.alwaysNote")}</p>
          )}
          {!paused && canPreauthorize && (
            <p className={styles.moreNote}>{t("routines.computerPreauth.allowApps")}</p>
          )}
          {nonPreauthReason && (
            <p className={styles.moreNote}>{t(`routines.nonRememberable.${nonPreauthReason}`)}</p>
          )}
        </div>
      )}
      <footer className={styles.grantFooter}>
        <div className={styles.grantStatus}>
          {selected.size === 0 && remaining > 0 && (
            <p role="status" className={approvalStyles.note}>
              {t("computerUse.card.noneSelected")}
            </p>
          )}
          {error && (
            <p role="alert" className={approvalStyles.risk}>
              {t(error)}
            </p>
          )}
        </div>
        <div className={styles.grantFooterBar}>
          <div className={styles.grantMeta}>
            {remaining > 0 ? (
              <span className={styles.countdownInline} role="timer">
                <CountdownRing remaining={remaining} total={totalWindowMs} />
                {t(pauses ? "approval.chatCountdown" : "approval.countdown", {
                  time: approvalCountdown(remaining),
                })}
              </span>
            ) : (
              <span role="status" className={styles.countdownInline}>
                {t(paused ? "approval.paused" : "approval.awaitingExpiry")}
              </span>
            )}
            <button
              type="button"
              className={styles.moreToggle}
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
            >
              {t(moreOpen ? "computerUse.card.hideDetails" : "computerUse.card.moreDetails")}
              <Icon
                name="chevron"
                size={12}
                className={moreOpen ? styles.chevronOpen : styles.chevronClosed}
              />
            </button>
          </div>
          <div className={approvalStyles.actions}>
            {(error || expired) && (
              <Button variant="ghost" onClick={() => void refresh()}>
                {t("common.retry")}
              </Button>
            )}
            <Button variant="secondary" disabled={disabled} onClick={() => void resolve("deny")}>
              {t("approval.deny")}
            </Button>
            <Button
              className={inbox ? undefined : styles.primary}
              loading={busy}
              disabled={!peer || expired || selected.size === 0}
              onClick={() => void resolve("allow")}
            >
              {t("approval.allow")}
            </Button>
          </div>
        </div>
      </footer>
    </section>
  );
}
