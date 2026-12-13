// Generic in-drawer sign-in card for trusted built-in plugins declaring `auth: "plugin"`
// and `signIn: { kind: "qr" }`. QR data URLs stay strictly in desktop memory: polling runs
// with an AbortSignal + hard deadline and stops immediately when the drawer closes.
import {
  type PluginSignInDeclaration,
  type PluginSignInStatus,
  RpcError,
  RpcErrorCodes,
} from "@pibot/plugins-contract/full";
import { SettingsLine, SettingsSection, useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, Chip, Icon } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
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
  /**
   * The state Pi Bot last recorded. Shown at once, because the live check may first have to start
   * the plugin and its program (seconds); the live answer replaces it.
   */
  known?: "signed_in" | "signed_out" | "reauth_required";
  autoStart?: boolean;
  disabled?: boolean;
  changed(): void;
  /** A new sign-in attempt started: earlier failure lines around the card are out of date. */
  attempted?(): void;
}) {
  const { t } = useSettings();
  const { peer } = useRpc();
  const [status, setStatus] = useState<PluginSignInStatus | undefined>(() =>
    known ? { state: known, runtimeInstalled: true } : undefined,
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [requestingQr, setRequestingQr] = useState(false);
  const changedRef = useRef(changed);
  const attemptedRef = useRef(attempted);
  // Drawer refresh callbacks are recreated on parent renders. They must not restart the sign-in
  // effect, abort an in-flight request, or leave its busy flag owned by an abandoned controller.
  useEffect(() => {
    changedRef.current = changed;
    attemptedRef.current = attempted;
  }, [changed, attempted]);
  const mounted = useRef(true);
  const actionAbort = useRef<AbortController | undefined>(undefined);
  const pollAbort = useRef<AbortController | undefined>(undefined);
  const autoStarted = useRef(false);
  const initiallyInstalled = useRef(!!known);

  const stopPolling = useCallback(() => {
    pollAbort.current?.abort();
    pollAbort.current = undefined;
  }, []);

  const applyStatus = useCallback((next: PluginSignInStatus) => {
    if (!mounted.current) return;
    setStatus(checkedStatus(next));
    if (next.state === "signed_in" || next.state === "signed_out" || next.state === "not_installed")
      changedRef.current();
  }, []);

  const loadStatus = useCallback(async () => {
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
  }, [connectorId, peer]);

  const startSignIn = useCallback(
    async (force = false, runtimeInstalled = false) => {
      if (!peer) {
        setStatus({ state: "error", errorCode: "SIGN_IN_UNAVAILABLE", runtimeInstalled });
        return;
      }
      stopPolling();
      const controller = new AbortController();
      actionAbort.current?.abort();
      actionAbort.current = controller;
      attemptedRef.current?.();
      setBusy(true);
      setRequestingQr(true);
      setLoading(false);
      // No percent until the download reports bytes: the bar moves instead of sitting at 0%.
      setStatus((current) =>
        runtimeInstalled
          ? (current ?? { state: "signed_out", runtimeInstalled: true })
          : { state: "installing", progress: { phase: "downloading" }, runtimeInstalled: false },
      );
      // Poll live install progress while `start` downloads and verifies the pinned binary.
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
              // Progress is optional; the bounded start request owns the final success or failure.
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
        // Cancel any outstanding progress check so it cannot overwrite the final state.
        controller.abort();
      }
    },
    [applyStatus, connectorId, peer, stopPolling],
  );

  const runSignOut = useCallback(
    async (removeRuntime: boolean) => {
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
    [applyStatus, connectorId, peer, stopPolling],
  );

  useEffect(() => {
    mounted.current = true;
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
  }, [autoStart, loadStatus, startSignIn, stopPolling]);

  // Serial QR polling with bounded deadline; aborts immediately on drawer close or state change.
  const waitingQr = !busy && (status?.state === "pending_qr" || status?.state === "scanned");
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

  const usageNotesUrl = signIn.usageNotesUrl ?? status?.usageNotesUrl;
  const helpUrl = documentationUrl ?? signIn.usageNotesUrl;
  const retry = () =>
    void startSignIn(
      status?.errorCode === "AUTH_PENDING_CONFLICT" ||
        status?.errorCode === "QR_UNAVAILABLE" ||
        status?.state === "pending_qr" ||
        status?.state === "scanned",
      status?.runtimeInstalled === true,
    );
  const cancel = () => {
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
  };
  const errorKey =
    status?.errorCode && Object.hasOwn(KNOWN_ERROR_KEYS, status.errorCode)
      ? KNOWN_ERROR_KEYS[status.errorCode as keyof typeof KNOWN_ERROR_KEYS]
      : ("connectors.signIn.error.unknown" as const);
  const expiryClock = formatClock(status?.expiresAt);
  // A download that has not received a byte yet (or reports 0) is shown as in progress, not 0%.
  const percent = status?.state === "installing" ? status.progress?.percent : undefined;
  const measured =
    percent !== undefined && (percent > 0 || status?.progress?.phase !== "downloading")
      ? percent
      : undefined;

  return (
    <SettingsSection title={t("connectors.signIn.title")}>
      {loading && !status && <SettingsLine>{t("common.loading")}</SettingsLine>}

      {requestingQr && status?.state !== "installing" && (
        <div className={styles.signInBox} role="status" aria-live="polite">
          <strong>{t("connectors.signIn.requestingQr")}</strong>
          <div className={styles.signInActions}>
            <Button variant="secondary" onClick={cancel}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      )}

      {status?.state === "installing" && (
        <div className={styles.signInBox} role="status" aria-live="polite">
          <div className={styles.signInHead}>
            <strong>
              {t(`connectors.signIn.installing.${status.progress?.phase ?? "downloading"}`)}
            </strong>
            {measured !== undefined && (
              <span className={styles.note}>
                {t("connectors.signIn.installing.percent", { percent: String(measured) })}
              </span>
            )}
          </div>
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
          <div className={styles.signInActions}>
            <Button variant="secondary" onClick={requestingQr ? cancel : retry}>
              {t(requestingQr ? "common.cancel" : "connectors.signIn.action.retry")}
            </Button>
          </div>
        </div>
      )}

      {!requestingQr &&
        (status?.state === "pending_qr" || status?.state === "scanned") &&
        status.qrDataUrl && (
          <div className={styles.signInBox} role="status" aria-live="polite">
            <div className={styles.signInHead}>
              <strong>{t("connectors.signIn.scanWithApp", { name })}</strong>
              <Chip tone={status.state === "scanned" ? "blue" : "warn"}>
                {t(
                  status.state === "scanned"
                    ? "connectors.signIn.scanned"
                    : "connectors.signIn.waitingScan",
                )}
              </Chip>
            </div>
            <div className={styles.signInQrFrame}>
              <img
                className={styles.signInQrImg}
                src={status.qrDataUrl}
                alt={t("connectors.signIn.scanWithApp", { name })}
                onError={() => {
                  stopPolling();
                  setStatus({
                    state: "error",
                    errorCode: "QR_UNAVAILABLE",
                    runtimeInstalled: true,
                  });
                }}
              />
            </div>
            {expiryClock && (
              <p className={styles.note}>
                {t("connectors.signIn.expiresAt", { time: expiryClock })}
              </p>
            )}
            {usageNotesUrl && (
              <a
                className={styles.signInLink}
                href={usageNotesUrl}
                target="_blank"
                rel="noreferrer"
              >
                {t("connectors.signIn.usageNotes")}
                <Icon name="link" size={13} />
              </a>
            )}
            <div className={styles.signInActions}>
              <Button variant="secondary" disabled={disabled || busy} onClick={retry}>
                {t("connectors.signIn.action.refreshQr")}
              </Button>
            </div>
          </div>
        )}

      {!requestingQr && status?.state === "expired" && (
        <div className={styles.signInBox} role="status">
          <div className={styles.signInHead}>
            <Chip tone="warn">{t("connectors.signIn.expired")}</Chip>
          </div>
          <div className={styles.signInActions}>
            <Button variant="primary" loading={busy} disabled={disabled || busy} onClick={retry}>
              {t("connectors.signIn.action.refreshQr")}
            </Button>
          </div>
        </div>
      )}

      {!requestingQr && status?.state === "signed_in" && (
        <div className={styles.signInBox} role="status">
          <div className={styles.signInHead}>
            <Chip tone="ok">
              <Icon name="check" size={11} strokeWidth={3} />
              {status.accountDisplayName
                ? t("connectors.signIn.signedInAs", { account: status.accountDisplayName })
                : t("connectors.signIn.signedIn")}
            </Chip>
          </div>
          <div className={styles.signInActions}>
            <Button
              variant="secondary"
              disabled={disabled || busy}
              onClick={() => void runSignOut(false)}
            >
              {t("connectors.signIn.action.signOut")}
            </Button>
            {signIn.supportsRemoveRuntime && (
              <Button
                variant="secondary"
                className={styles.dangerButton}
                disabled={disabled || busy}
                onClick={() => void runSignOut(true)}
              >
                {t("connectors.signIn.action.removeRuntime")}
              </Button>
            )}
          </div>
        </div>
      )}

      {!requestingQr &&
        (status?.state === "not_installed" ||
          status?.state === "signed_out" ||
          status?.state === "reauth_required") && (
          <div className={styles.signInBox}>
            <p className={styles.note}>
              {t(
                status.state === "not_installed"
                  ? "connectors.signIn.notInstalled"
                  : status.state === "reauth_required"
                    ? "connectors.signIn.reauthRequired"
                    : "connectors.signIn.signedOut",
              )}
            </p>
            <div className={styles.signInActions}>
              <Button variant="primary" loading={busy} disabled={disabled || busy} onClick={retry}>
                {t(
                  status.state === "not_installed"
                    ? "connectors.signIn.action.downloadAndSignIn"
                    : "connectors.signIn.action.start",
                )}
              </Button>
              {signIn.supportsRemoveRuntime &&
                (status.runtimeInstalled || status.errorCode === "douyin_install_changed") && (
                  <Button
                    variant="secondary"
                    className={styles.dangerButton}
                    disabled={disabled || busy}
                    onClick={() => void runSignOut(true)}
                  >
                    {t("connectors.signIn.action.removeRuntime")}
                  </Button>
                )}
            </div>
          </div>
        )}

      {!requestingQr && status?.state === "error" && (
        <div className={`${styles.warn} ${styles.stack}`} role="alert">
          <p>{t(errorKey)}</p>
          <div className={styles.signInActions}>
            <Button variant="primary" loading={busy} disabled={disabled || busy} onClick={retry}>
              {t("connectors.signIn.action.retry")}
            </Button>
            {helpUrl && (
              <a className={styles.signInLink} href={helpUrl} target="_blank" rel="noreferrer">
                {t("connectors.signIn.action.openHelp")}
                <Icon name="link" size={13} />
              </a>
            )}
            {signIn.supportsRemoveRuntime &&
              (status.runtimeInstalled || status.errorCode === "douyin_install_changed") && (
                <Button
                  variant="secondary"
                  className={styles.dangerButton}
                  disabled={disabled || busy}
                  onClick={() => void runSignOut(true)}
                >
                  {t("connectors.signIn.action.removeRuntime")}
                </Button>
              )}
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
