import type {
  ComputerResetPermissionError,
  ComputerResetPermissionsResult,
} from "@pibot/computer-use-contract/full";
import { canRestartApp, restartApp, useRpc, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "../computer.module.css";

type Pane = "accessibility" | "screen";

export function usePermissionReset({
  pane,
  onResetComplete,
}: {
  pane?: Pane;
  onResetComplete?: () => void;
}) {
  const { peer } = useRpc();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ComputerResetPermissionsResult>();
  const [callFailed, setCallFailed] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const ask = useCallback(() => {
    setCallFailed(false);
    setResult(undefined);
    setConfirming(true);
  }, []);

  const cancel = useCallback(() => {
    if (busy) return;
    setConfirming(false);
  }, [busy]);

  const run = useCallback(async () => {
    if (!peer || busy) return;
    setBusy(true);
    setCallFailed(false);
    setRestartFailed(false);
    try {
      const next = await peer.call("computer.resetPermissions", pane ? { pane } : {});
      if (!active.current) return;
      setResult(next);
      setConfirming(false);
      onResetComplete?.();
    } catch {
      if (!active.current) return;
      setResult(undefined);
      setCallFailed(true);
      setConfirming(false);
    } finally {
      if (active.current) setBusy(false);
    }
  }, [peer, busy, pane, onResetComplete]);

  const reopen = useCallback(() => {
    if (restarting || !canRestartApp()) return;
    setRestarting(true);
    setRestartFailed(false);
    void restartApp()
      .catch(() => {
        if (active.current) setRestartFailed(true);
      })
      .finally(() => {
        if (active.current) setRestarting(false);
      });
  }, [restarting]);

  return {
    connected: !!peer,
    confirming,
    busy,
    result,
    callFailed,
    restarting,
    restartFailed,
    ask,
    cancel,
    run,
    reopen,
  };
}

function errorKey(code: ComputerResetPermissionError | undefined) {
  switch (code) {
    case "dev_bundle_unsupported":
      return "computerUse.permission.resetError.dev_bundle_unsupported" as const;
    case "bundle_id_unavailable":
      return "computerUse.permission.resetError.bundle_id_unavailable" as const;
    case "timed_out":
      return "computerUse.permission.resetError.timed_out" as const;
    case "tccutil_failed":
      return "computerUse.permission.resetError.tccutil_failed" as const;
    case "unsupported_platform":
      return "computerUse.permission.resetError.unsupported_platform" as const;
    default:
      return "computerUse.permission.resetError.generic" as const;
  }
}

export function PermissionResetPanel({
  platform,
  reset,
  variant,
  showTrigger = true,
  onOpenSettings,
}: {
  platform: string;
  reset: ReturnType<typeof usePermissionReset>;
  variant: "settings" | "onboarding" | "compact" | "handoff";
  showTrigger?: boolean;
  onOpenSettings?: () => void;
}) {
  const t = useT();
  const compact = variant === "compact";
  const boxClass = compact ? `${styles.resetBox} ${styles.resetBoxCompact}` : styles.resetBox;

  if (platform !== "darwin") {
    return (
      <p className={compact ? styles.cardNote : styles.resetNote}>
        {t("computerUse.permission.resetNotNeeded")}
      </p>
    );
  }

  const buttonVariant = variant === "onboarding" ? "pill" : "secondary";
  const showRestart = canRestartApp() && !!reset.result?.needsRestart;

  if (reset.confirming) {
    return (
      <section
        className={boxClass}
        data-tone="warn"
        aria-label={t("computerUse.permission.resetConfirmTitle")}
      >
        <strong>{t("computerUse.permission.resetConfirmTitle")}</strong>
        <p>{t("computerUse.permission.resetConfirmBody")}</p>
        <div className={styles.resetActions}>
          <Button
            variant={buttonVariant}
            loading={reset.busy}
            disabled={!reset.connected}
            onClick={() => void reset.run()}
          >
            {reset.busy
              ? t("computerUse.permission.resetting")
              : t("computerUse.permission.resetConfirm")}
          </Button>
          <Button variant="ghost" disabled={reset.busy} onClick={reset.cancel}>
            {t("common.cancel")}
          </Button>
        </div>
      </section>
    );
  }

  if (reset.result?.ok) {
    return (
      <div className={boxClass} data-tone="ok" role="status">
        <p>
          {t(
            reset.result.settingsOpened
              ? "computerUse.permission.resetDone"
              : "computerUse.permission.resetDoneManualSettings",
          )}
        </p>
        {(showRestart || (!reset.result.settingsOpened && onOpenSettings)) && (
          <div className={styles.resetActions}>
            {showRestart && (
              <Button variant={buttonVariant} loading={reset.restarting} onClick={reset.reopen}>
                <Icon name="refresh" size={14} />
                {t("computerUse.permission.resetRestart")}
              </Button>
            )}
            {!reset.result.settingsOpened && onOpenSettings && (
              <Button variant="ghost" onClick={onOpenSettings}>
                {t("computerHandoff.openSettings")}
              </Button>
            )}
          </div>
        )}
        {reset.restartFailed && (
          <p className={styles.resetSubError} role="alert">
            {t("computerUse.permission.resetRestartFailed")}
          </p>
        )}
      </div>
    );
  }

  if (reset.callFailed || (reset.result && !reset.result.ok)) {
    const partial = reset.result && reset.result.reset.length > 0;
    const resetLabels = partial
      ? reset.result.reset
          .map((kind) => t(`computerUse.permission.${kind}`))
          .join(t("computerUse.listSeparator"))
      : "";
    return (
      <div className={boxClass} data-tone="danger" role="alert">
        <p>
          {partial
            ? t("computerUse.permission.resetPartial", { reset: resetLabels })
            : t(errorKey(reset.result?.errorCode))}
        </p>
        <div className={styles.resetActions}>
          <Button variant={buttonVariant} disabled={!reset.connected} onClick={reset.ask}>
            {t("common.retry")}
          </Button>
          {showRestart && (
            <Button variant="ghost" loading={reset.restarting} onClick={reset.reopen}>
              <Icon name="refresh" size={14} />
              {t("computerUse.permission.resetRestart")}
            </Button>
          )}
          {onOpenSettings && (
            <Button variant="ghost" onClick={onOpenSettings}>
              {t("computerHandoff.openSettings")}
            </Button>
          )}
        </div>
        {reset.restartFailed && (
          <p className={styles.resetSubError} role="alert">
            {t("computerUse.permission.resetRestartFailed")}
          </p>
        )}
      </div>
    );
  }

  if (!showTrigger) return null;

  return (
    <div className={compact ? styles.resetTriggerCompact : styles.resetTrigger}>
      <Button variant={buttonVariant} disabled={!reset.connected || reset.busy} onClick={reset.ask}>
        <Icon name="refresh" size={14} />
        {t("computerUse.permission.reset")}
      </Button>
    </div>
  );
}
