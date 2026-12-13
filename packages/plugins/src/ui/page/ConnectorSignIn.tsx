// Generic in-drawer sign-in state and Now-card view for trusted built-in plugins declaring
// `auth: "plugin"` and `signIn: { kind: "qr" }`. QR data URLs stay strictly in desktop memory:
// polling runs with an AbortSignal + hard deadline and stops immediately when the panel closes.
import {
  type PluginSignInDeclaration,
  type PluginSignInStatus,
  RpcError,
  RpcErrorCodes,
} from "@pibot/plugins-contract/full";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, Chip, Icon, OneLineText } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { NowCard } from "./connections/DrawerParts.tsx";
import drawerStyles from "./connections/drawer.module.css";
import styles from "./connectors.module.css";

const MAX_POLL_WINDOW_MS = 10 * 60_000;
const PROGRESS_POLL_MS = 500;
const QR_START_TIMEOUT_MS = 60_000;
const INSTALL_AND_START_TIMEOUT_MS = 240_000;

function signInError(error: unknown): string {
  return (error instanceof RpcError && error.code === RpcErrorCodes.timeout) ||
    (error instanceof DOMException && error.name === "TimeoutError")
    ? "REQUEST_TIMEOUT"
    : "SIGN_IN_UNAVAILABLE";
}

function checkedStatus(next: PluginSignInStatus): PluginSignInStatus {
  if ((next.state === "pending_qr" || next.state === "scanned") && !next.qrDataUrl)
    return { state: "error", errorCode: "QR_UNAVAILABLE", runtimeInstalled: next.runtimeInstalled };
  return next;
}

const KNOWN_ERROR_KEYS = {
  douyin_download_failed: "connectors.signIn.error.douyin_download_failed",
  douyin_checksum_mismatch: "connectors.signIn.error.douyin_checksum_mismatch",
  douyin_archive_invalid: "connectors.signIn.error.douyin_archive_invalid",
  douyin_install_changed: "connectors.signIn.error.douyin_install_changed",
  douyin_platform_unsupported: "connectors.signIn.error.douyin_platform_unsupported",
  douyin_linux_pending: "connectors.signIn.error.douyin_platform_unsupported",
  douyin_device_sdk_unsupported: "connectors.signIn.error.douyin_platform_unsupported",
  douyin_data_unavailable: "connectors.signIn.error.douyin_data_unavailable",
  AUTH_DEVICE_UNAVAILABLE: "connectors.signIn.error.AUTH_DEVICE_UNAVAILABLE",
  AUTH_REQUIRED: "connectors.signIn.signedOut",
  AUTH_EXPIRED: "connectors.signIn.reauthRequired",
  AUTH_DEVICE_CHANGED: "connectors.signIn.reauthRequired",
  AUTH_NO_PENDING: "connectors.signIn.expired",
  AUTH_REFRESH_FAILED: "connectors.signIn.error.AUTH_REFRESH_FAILED",
  AUTH_DENIED: "connectors.signIn.error.AUTH_DENIED",
  AUTH_PENDING_CONFLICT: "connectors.signIn.error.AUTH_PENDING_CONFLICT",
  REQUEST_TIMEOUT: "connectors.signIn.error.REQUEST_TIMEOUT",
  REQUEST_FAILED: "connectors.signIn.error.REQUEST_FAILED",
  RESPONSE_READ_FAILED: "connectors.signIn.error.REQUEST_FAILED",
  HTTP_ERROR: "connectors.signIn.error.REQUEST_FAILED",
  API_ERROR: "connectors.signIn.error.REQUEST_FAILED",
  OUTPUT_TOO_LARGE: "connectors.signIn.error.INVALID_RESPONSE",
  REQUEST_CANCELED: "connectors.signIn.error.REQUEST_CANCELED",
  INVALID_RESPONSE: "connectors.signIn.error.INVALID_RESPONSE",
  QR_UNAVAILABLE: "connectors.signIn.error.QR_UNAVAILABLE",
  SIGN_IN_UNAVAILABLE: "connectors.signIn.error.SIGN_IN_UNAVAILABLE",
  runtime_spawn_failed: "connectors.signIn.error.runtime_spawn_failed",
} as const;

function formatClock(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return undefined;
  return new Date(parsed).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export interface PluginSignInController {
  status: PluginSignInStatus | undefined;
  loading: boolean;
  busy: boolean;
  requestingQr: boolean;
  justSignedIn: boolean;
  retry(): void;
  cancel(): void;
  signOut(removeRuntime: boolean): Promise<void>;
  markQrUnavailable(): void;
}

export function usePluginSignIn({
  connectorId,
  enabled,
  autoStart = false,
  known,
  changed,
  attempted,
}: {
  connectorId: string;
  enabled: boolean;
  known?: "signed_in" | "signed_out" | "reauth_required";
  autoStart?: boolean;
  changed(): void;
  attempted?(): void;
}): PluginSignInController {
  const { peer } = useRpc();
  const [status, setStatus] = useState<PluginSignInStatus | undefined>(() =>
    known ? { state: known, runtimeInstalled: true } : undefined,
  );
  const [loading, setLoading] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [requestingQr, setRequestingQr] = useState(false);
  const [justSignedIn, setJustSignedIn] = useState(false);
  const changedRef = useRef(changed);
  const attemptedRef = useRef(attempted);
  useEffect(() => {
    changedRef.current = changed;
    attemptedRef.current = attempted;
  }, [changed, attempted]);
  const mounted = useRef(true);
  const actionAbort = useRef<AbortController | undefined>(undefined);
  const pollAbort = useRef<AbortController | undefined>(undefined);
  const autoStarted = useRef(false);
  const initiallyInstalled = useRef(!!known);
  const wasWaitingQr = useRef(false);

  const stopPolling = useCallback(() => {
    pollAbort.current?.abort();
    pollAbort.current = undefined;
  }, []);

  const applyStatus = useCallback((next: PluginSignInStatus) => {
    if (!mounted.current) return;
    const checked = checkedStatus(next);
    if (checked.state === "signed_in" && wasWaitingQr.current) {
      setJustSignedIn(true);
      wasWaitingQr.current = false;
    } else if (checked.state === "pending_qr" || checked.state === "scanned") {
      wasWaitingQr.current = true;
    }
    setStatus(checked);
    if (next.state === "signed_in" || next.state === "signed_out" || next.state === "not_installed")
      changedRef.current();
  }, []);

  const loadStatus = useCallback(async () => {
    if (!enabled) return;
    if (!peer) {
      setLoading(false);
      setBusy(false);
      setRequestingQr(false);
      setStatus({ state: "error", errorCode: "SIGN_IN_UNAVAILABLE" });
      return;
    }
    const controller = new AbortController();
    actionAbort.current?.abort();
    actionAbort.current = controller;
    setBusy(false);
    setRequestingQr(false);
    setLoading(true);
    try {
      const result = await peer.call(
        "connectors.signIn.status",
        { id: connectorId },
        { signal: controller.signal, timeoutMs: 20_000 },
      );
      if (!controller.signal.aborted && mounted.current) setStatus(checkedStatus(result));
    } catch (error) {
      if (!controller.signal.aborted && mounted.current)
        setStatus((current) => ({
          state: "error",
          errorCode: signInError(error),
          runtimeInstalled: current?.runtimeInstalled,
        }));
    } finally {
      if (mounted.current && actionAbort.current === controller) {
        actionAbort.current = undefined;
        setLoading(false);
      }
    }
  }, [connectorId, enabled, peer]);

  const startSignIn = useCallback(
    async (force = false, runtimeInstalled = false) => {
      if (!enabled) return;
      if (!peer) {
        setStatus({ state: "error", errorCode: "SIGN_IN_UNAVAILABLE", runtimeInstalled });
        return;
      }
      stopPolling();
      const controller = new AbortController();
      actionAbort.current?.abort();
      actionAbort.current = controller;
      attemptedRef.current?.();
      setJustSignedIn(false);
      setBusy(true);
      setRequestingQr(true);
      setLoading(false);
      setStatus((current) =>
        runtimeInstalled
          ? (current ?? { state: "signed_out", runtimeInstalled: true })
          : { state: "installing", progress: { phase: "downloading" }, runtimeInstalled: false },
      );
      let checkingProgress = false;
      const progressTimer = runtimeInstalled
        ? undefined
        : setInterval(() => {
            if (controller.signal.aborted || !mounted.current || checkingProgress) return;
            checkingProgress = true;
            void peer
              .call(
                "connectors.signIn.status",
                { id: connectorId },
                { signal: controller.signal, timeoutMs: 5_000 },
              )
              .then((progressState) => {
                if (
                  !controller.signal.aborted &&
                  mounted.current &&
                  (progressState.state === "installing" || progressState.runtimeInstalled)
                )
                  setStatus(progressState);
              })
              // Progress polling is optional; the bounded start call owns final success or error.
              .catch(() => undefined)
              .finally(() => {
                checkingProgress = false;
              });
          }, PROGRESS_POLL_MS);
      try {
        const result = await peer.call(
          "connectors.signIn.start",
          { id: connectorId, ...(force ? { force: true } : {}) },
          {
            signal: controller.signal,
            timeoutMs: runtimeInstalled ? QR_START_TIMEOUT_MS : INSTALL_AND_START_TIMEOUT_MS,
          },
        );
        if (!controller.signal.aborted) applyStatus(result);
      } catch (error) {
        if (!controller.signal.aborted && mounted.current)
          setStatus((current) => ({
            state: "error",
            errorCode: signInError(error),
            runtimeInstalled: current?.runtimeInstalled,
          }));
      } finally {
        clearInterval(progressTimer);
        if (mounted.current && actionAbort.current === controller) {
          actionAbort.current = undefined;
          setBusy(false);
          setRequestingQr(false);
        }
        controller.abort();
      }
    },
    [applyStatus, connectorId, enabled, peer, stopPolling],
  );

  const signOut = useCallback(
    async (removeRuntime: boolean) => {
      if (!enabled) return;
      if (!peer) {
        setStatus((current) => ({
          state: "error",
          errorCode: "SIGN_IN_UNAVAILABLE",
          runtimeInstalled: current?.runtimeInstalled,
        }));
        return;
      }
      stopPolling();
      const controller = new AbortController();
      actionAbort.current?.abort();
      actionAbort.current = controller;
      setJustSignedIn(false);
      setBusy(true);
      try {
        const result = await peer.call(
          "connectors.signIn.signOut",
          { id: connectorId, removeRuntime },
          { signal: controller.signal, timeoutMs: 30_000 },
        );
        if (!controller.signal.aborted) applyStatus(result);
      } catch (error) {
        if (!controller.signal.aborted && mounted.current)
          setStatus((current) => ({
            state: "error",
            errorCode: signInError(error),
            runtimeInstalled: current?.runtimeInstalled,
          }));
      } finally {
        if (mounted.current && actionAbort.current === controller) {
          actionAbort.current = undefined;
          setBusy(false);
        }
      }
    },
    [applyStatus, connectorId, enabled, peer, stopPolling],
  );

  useEffect(() => {
    mounted.current = true;
    if (!enabled) {
      setLoading(false);
      return () => {
        mounted.current = false;
      };
    }
    if (autoStart && !autoStarted.current) {
      autoStarted.current = true;
      void startSignIn(false, initiallyInstalled.current);
    } else {
      void loadStatus();
    }
    return () => {
      mounted.current = false;
      actionAbort.current?.abort();
      stopPolling();
    };
  }, [autoStart, enabled, loadStatus, startSignIn, stopPolling]);

  const waitingQr =
    enabled && !busy && (status?.state === "pending_qr" || status?.state === "scanned");
  const pollIntervalSec = Math.max(status?.pollIntervalSec ?? 2, 2);
  const qrExpiresAt = status?.expiresAt;
  useEffect(() => {
    if (!peer || !waitingQr) return;
    const controller = new AbortController();
    pollAbort.current?.abort();
    pollAbort.current = controller;
    const parsedExpiry = qrExpiresAt ? Date.parse(qrExpiresAt) : Number.NaN;
    const deadline = Number.isNaN(parsedExpiry)
      ? Date.now() + MAX_POLL_WINDOW_MS
      : Math.min(parsedExpiry, Date.now() + MAX_POLL_WINDOW_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const scheduleNext = (seconds: number) => {
      if (controller.signal.aborted || !mounted.current) return;
      if (Date.now() >= deadline) {
        setStatus((current) => ({
          state: "expired",
          runtimeInstalled: current?.runtimeInstalled ?? true,
        }));
        return;
      }
      timer = setTimeout(
        async () => {
          if (controller.signal.aborted || !mounted.current) return;
          if (Date.now() >= deadline) {
            setStatus({ state: "expired", runtimeInstalled: true });
            return;
          }
          try {
            const next = checkedStatus(
              await peer.call(
                "connectors.signIn.poll",
                { id: connectorId },
                {
                  signal: controller.signal,
                  timeoutMs: Math.min(20_000, Math.max(1, deadline - Date.now())),
                },
              ),
            );
            if (controller.signal.aborted || !mounted.current) return;
            applyStatus(next);
            if (next.state === "pending_qr" || next.state === "scanned")
              scheduleNext(Math.max(next.pollIntervalSec ?? seconds, 2));
          } catch (error) {
            if (!controller.signal.aborted && mounted.current)
              setStatus(
                Date.now() >= deadline
                  ? { state: "expired", runtimeInstalled: true }
                  : { state: "error", errorCode: signInError(error), runtimeInstalled: true },
              );
          }
        },
        Math.min(seconds * 1000, Math.max(0, deadline - Date.now())),
      );
    };

    scheduleNext(pollIntervalSec);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (pollAbort.current === controller) pollAbort.current = undefined;
    };
  }, [applyStatus, connectorId, peer, pollIntervalSec, qrExpiresAt, waitingQr]);

  const retry = useCallback(
    () =>
      void startSignIn(
        status?.errorCode === "AUTH_PENDING_CONFLICT" ||
          status?.errorCode === "QR_UNAVAILABLE" ||
          status?.state === "pending_qr" ||
          status?.state === "scanned",
        status?.runtimeInstalled === true,
      ),
    [startSignIn, status?.errorCode, status?.runtimeInstalled, status?.state],
  );

  const cancel = useCallback(() => {
    actionAbort.current?.abort();
    actionAbort.current = undefined;
    setBusy(false);
    setRequestingQr(false);
    setLoading(false);
    setStatus((current) => ({
      state: "error",
      errorCode: "REQUEST_CANCELED",
      runtimeInstalled: current?.runtimeInstalled,
    }));
  }, []);

  const markQrUnavailable = useCallback(() => {
    stopPolling();
    setStatus({ state: "error", errorCode: "QR_UNAVAILABLE", runtimeInstalled: true });
  }, [stopPolling]);

  return {
    status,
    loading,
    busy,
    requestingQr,
    justSignedIn,
    retry,
    cancel,
    signOut,
    markQrUnavailable,
  };
}

/**
 * Renders the active sign-in action inside the panel's single "Now" card (download progress,
 * live QR code, reauth prompt, or plain-language error). When signed in, returns null unless
 * sign-in just completed (brief green confirmation), because account details live in Overview
 * and Sign Out / Delete Program live in Advanced behind bottom confirmation sheets.
 */
export function ConnectorSignInNowCard({
  controller,
  name,
  signIn,
  documentationUrl,
  disabled = false,
  onRequestRemoveRuntime,
  onViewTechDetails,
}: {
  controller: PluginSignInController;
  name: string;
  signIn: PluginSignInDeclaration;
  documentationUrl?: string;
  disabled?: boolean;
  onRequestRemoveRuntime?(): void;
  onViewTechDetails?(): void;
}) {
  const { t } = useSettings();
  const { status, loading, busy, requestingQr, justSignedIn, retry, cancel, markQrUnavailable } =
    controller;
  const usageNotesUrl = signIn.usageNotesUrl ?? status?.usageNotesUrl;
  const helpUrl = documentationUrl ?? signIn.usageNotesUrl;
  const errorKey =
    status?.errorCode && Object.hasOwn(KNOWN_ERROR_KEYS, status.errorCode)
      ? KNOWN_ERROR_KEYS[status.errorCode as keyof typeof KNOWN_ERROR_KEYS]
      : ("connectors.signIn.error.unknown" as const);
  const expiryClock = formatClock(status?.expiresAt);
  const percent = status?.state === "installing" ? status.progress?.percent : undefined;
  const measured =
    percent !== undefined && (percent > 0 || status?.progress?.phase !== "downloading")
      ? percent
      : undefined;

  if (loading && !status) {
    return <NowCard tone="info" icon="clock" role="status" title={t("common.loading")} />;
  }

  if (status?.state === "installing") {
    return (
      <NowCard
        tone="info"
        icon="download"
        role="status"
        title={t(`connectors.signIn.installing.${status.progress?.phase ?? "downloading"}`)}
        note={
          measured !== undefined
            ? t("connectors.signIn.installing.percent", { percent: String(measured) })
            : undefined
        }
        actions={
          <Button variant="secondary" onClick={requestingQr ? cancel : retry}>
            <OneLineText>
              {t(requestingQr ? "common.cancel" : "connectors.signIn.action.retry")}
            </OneLineText>
          </Button>
        }
      >
        <div
          className={styles.progressTrack}
          role="progressbar"
          {...(measured !== undefined ? { "aria-valuenow": measured } : {})}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          {measured !== undefined ? (
            <div
              className={styles.progressFill}
              style={{ width: `${Math.max(4, Math.min(100, measured))}%` }}
            />
          ) : (
            <div className={`${styles.progressFill} ${styles.progressIndeterminate}`} />
          )}
        </div>
      </NowCard>
    );
  }

  if (requestingQr) {
    return (
      <NowCard
        tone="info"
        icon="clock"
        role="status"
        title={t("connectors.signIn.requestingQr")}
        actions={
          <Button variant="secondary" onClick={cancel}>
            <OneLineText>{t("common.cancel")}</OneLineText>
          </Button>
        }
      />
    );
  }

  if ((status?.state === "pending_qr" || status?.state === "scanned") && status.qrDataUrl) {
    const scanned = status.state === "scanned";
    return (
      <NowCard
        tone={scanned ? "ok" : "warn"}
        icon={scanned ? "check" : "lock"}
        role="status"
        title={t("connectors.signIn.title")}
        note={t("connections.drawer.reloginNote")}
      >
        <div className={drawerStyles.qrCard}>
          <div className={styles.signInQrFrame}>
            <img
              className={styles.signInQrImg}
              src={status.qrDataUrl}
              alt={t("connectors.signIn.scanWithApp", { name })}
              onError={markQrUnavailable}
            />
          </div>
          <div className={drawerStyles.qrMeta}>
            <strong className={drawerStyles.qrMetaTitle}>
              {t("connectors.signIn.scanWithApp", { name })}
            </strong>
            <div className={drawerStyles.qrStatusRow}>
              <Chip
                tone={scanned ? "ok" : "neutral"}
                className={scanned ? drawerStyles.qrScannedPop : undefined}
              >
                {t(scanned ? "connectors.signIn.scanned" : "connectors.signIn.waitingScan")}
              </Chip>
              {expiryClock && (
                <span>{t("connectors.signIn.expiresAt", { time: expiryClock })}</span>
              )}
            </div>
            <button
              type="button"
              className={drawerStyles.inlineLinkButton}
              disabled={disabled || busy}
              onClick={retry}
            >
              {t("connectors.signIn.action.refreshQr")}
            </button>
            {usageNotesUrl && (
              <a
                className={styles.signInLink}
                href={usageNotesUrl}
                target="_blank"
                rel="noreferrer"
              >
                {t("connectors.signIn.usageNotes")}
                <Icon name="external" size={13} />
              </a>
            )}
          </div>
        </div>
      </NowCard>
    );
  }

  if (status?.state === "expired") {
    return (
      <NowCard
        tone="warn"
        icon="lock"
        role="status"
        title={t("connectors.signIn.expired")}
        actions={
          <Button variant="primary" loading={busy} disabled={disabled || busy} onClick={retry}>
            <OneLineText>{t("connectors.signIn.action.refreshQr")}</OneLineText>
          </Button>
        }
      />
    );
  }

  if (
    status?.state === "not_installed" ||
    status?.state === "signed_out" ||
    status?.state === "reauth_required"
  ) {
    const reauth = status.state === "reauth_required";
    return (
      <NowCard
        tone="warn"
        icon="lock"
        role="status"
        title={t(reauth ? "connections.drawer.reloginTitle" : "connectors.signIn.title")}
        note={t(
          status.state === "not_installed"
            ? "connectors.signIn.notInstalled"
            : reauth
              ? "connections.drawer.reloginNote"
              : "connectors.signIn.signedOut",
        )}
        actions={
          <Button variant="primary" loading={busy} disabled={disabled || busy} onClick={retry}>
            <OneLineText>
              {t(
                status.state === "not_installed"
                  ? "connectors.signIn.action.downloadAndSignIn"
                  : "connectors.signIn.action.start",
              )}
            </OneLineText>
          </Button>
        }
      />
    );
  }

  if (status?.state === "error") {
    const canDeleteRuntime =
      signIn.supportsRemoveRuntime &&
      onRequestRemoveRuntime &&
      (status.runtimeInstalled || status.errorCode === "douyin_install_changed");
    return (
      <NowCard
        tone="danger"
        icon="warning"
        role="alert"
        title={t("connections.drawer.errorTitle")}
        note={t(errorKey)}
        actions={
          <>
            <Button variant="primary" loading={busy} disabled={disabled || busy} onClick={retry}>
              <OneLineText>{t("connectors.signIn.action.retry")}</OneLineText>
            </Button>
            {canDeleteRuntime && (
              <Button
                variant="secondary"
                className={styles.dangerButton}
                disabled={disabled || busy}
                onClick={onRequestRemoveRuntime}
              >
                <OneLineText>{t("connectors.signIn.action.removeRuntime")}</OneLineText>
              </Button>
            )}
            {helpUrl && (
              <a className={styles.signInLink} href={helpUrl} target="_blank" rel="noreferrer">
                {t("connectors.signIn.action.openHelp")}
                <Icon name="external" size={13} />
              </a>
            )}
          </>
        }
        link={
          onViewTechDetails && (
            <button
              type="button"
              className={drawerStyles.inlineLinkButton}
              onClick={onViewTechDetails}
            >
              {t("connections.drawer.viewTechDetails")} ›
            </button>
          )
        }
      />
    );
  }

  if (status?.state === "signed_in" && justSignedIn) {
    return (
      <NowCard
        tone="ok"
        icon="check"
        glow
        role="status"
        title={
          status.accountDisplayName
            ? t("connectors.signIn.signedInAs", { account: status.accountDisplayName })
            : t("connectors.signIn.signedIn")
        }
      />
    );
  }

  return null;
}

/** Kept as a thin wrapper in case any external caller mounts ConnectorSignIn directly. */
export function ConnectorSignIn({
  connectorId,
  name,
  signIn,
  documentationUrl,
  autoStart = false,
  disabled = false,
  known,
  changed,
  attempted,
}: {
  connectorId: string;
  name: string;
  signIn: PluginSignInDeclaration;
  documentationUrl?: string;
  known?: "signed_in" | "signed_out" | "reauth_required";
  autoStart?: boolean;
  disabled?: boolean;
  changed(): void;
  attempted?(): void;
}) {
  const controller = usePluginSignIn({
    connectorId,
    enabled: true,
    autoStart,
    known,
    changed,
    attempted,
  });
  return (
    <ConnectorSignInNowCard
      controller={controller}
      name={name}
      signIn={signIn}
      documentationUrl={documentationUrl}
      disabled={disabled}
    />
  );
}
