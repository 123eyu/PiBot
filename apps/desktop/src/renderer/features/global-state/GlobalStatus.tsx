import type { MethodResults } from "@pibot/protocol";
import { hostPlatform, useNavigation, useRpc, useT } from "@pibot/renderer-kit";
import { ActionCard, Button, Icon, OneLineText } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useOptionalUpdates } from "../app-menu/updates.tsx";
import { ContinuationPrompt } from "../runtime/ContinuationPrompt.tsx";
import { WslChatNotice } from "../wsl-isolation/WslCards.tsx";
import styles from "./global-state.module.css";
import { useOfflineSends } from "./offline-sends.tsx";
import { WakeRecoveryBanner } from "./WakeRecoveryBanner.tsx";

export function GlobalStatus({
  conversationId,
  keychainError,
  onRetry,
  outside,
}: {
  conversationId?: string;
  keychainError?: boolean;
  onRetry?(): void;
  outside?: boolean;
}) {
  const t = useT();
  const { peer, state: brain } = useRpc();
  const updates = useOptionalUpdates();
  const offline = useOfflineSends();
  const { openSettings } = useNavigation();
  const [restored, setRestored] = useState(false);
  const [signature, setSignature] = useState<{
    keychain?: boolean;
    permissions?: MethodResults["computer.permissions"];
  }>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const [dismissed, setDismissed] = useState<string>();
  const needsSignature = updates?.state?.signatureNotice === true && hostPlatform() === "darwin";
  const previousOnline = useRef<boolean | undefined>(undefined);
  const online = offline?.online;
  useEffect(() => {
    const changed = previousOnline.current === false && online === true;
    previousOnline.current = online;
    if (!changed) return;
    setRestored(true);
    const timer = window.setTimeout(() => setRestored(false), 1500);
    return () => window.clearTimeout(timer);
  }, [online]);

  const readSignature = useCallback(() => {
    if (!peer || !needsSignature) return;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(10000)]);
    void peer.call("app.secretStorageStatus", undefined, { signal }).then(
      ({ available }) => {
        if (!owner.signal.aborted) setSignature((old) => ({ ...old, keychain: available }));
      },
      () => {
        if (!owner.signal.aborted) setSignature((old) => ({ ...old, keychain: false }));
      },
    );
    void peer.call("computer.permissions", undefined, { signal }).then(
      (permissions) => {
        if (!owner.signal.aborted) setSignature((old) => ({ ...old, permissions }));
      },
      () => {
        if (!owner.signal.aborted) setSignature((old) => ({ ...old, permissions: undefined }));
      },
    );
    return () => owner.abort();
  }, [needsSignature, peer]);
  useEffect(() => {
    if (outside || !needsSignature) return;
    let cancel = readSignature();
    const refresh = () => {
      cancel?.();
      cancel = readSignature();
    };
    window.addEventListener("focus", refresh);
    return () => {
      cancel?.();
      window.removeEventListener("focus", refresh);
    };
  }, [needsSignature, outside, readSignature]);

  const permission = (kind: "accessibility" | "screen") =>
    signature.permissions?.items.find((item) => item.kind === kind);
  const accessibility = permission("accessibility")?.status;
  const screen = permission("screen")?.status;
  const allReady =
    signature.keychain === true && accessibility === "granted" && screen === "granted";
  const runUpdate = updates?.run;
  useEffect(() => {
    if (!needsSignature || !allReady || outside) return;
    const timer = setTimeout(() => runUpdate?.("dismissSignatureNotice"), 800);
    return () => clearTimeout(timer);
  }, [needsSignature, allReady, outside, runUpdate]);

  const act = (run: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setFailure(false);
    void run()
      .catch(() => setFailure(true))
      .finally(() => setBusy(false));
  };
  const retryKeychain = () =>
    act(async () => {
      if (!peer) return;
      await peer.call("app.retryKeychain", undefined, { timeoutMs: 5000 });
      if (needsSignature) readSignature();
      onRetry?.();
    });
  const issue =
    brain !== "ready"
      ? brain
      : keychainError
        ? "keychain"
        : needsSignature
          ? "signature"
          : online === false
            ? "offline"
            : restored
              ? "backOnline"
              : undefined;
  const [previousIssue, setPreviousIssue] = useState(issue);
  if (previousIssue !== issue) {
    setPreviousIssue(issue);
    setDismissed(undefined);
    setFailure(false);
  }
  if ((outside === true) !== (brain !== "ready")) return null;
  const isFailed = issue === "failed";
  const title = isFailed
    ? t("globalNotice.failed")
    : issue === "starting" || issue === "restarting"
      ? t("globalNotice.restarting")
      : issue === "keychain"
        ? t("globalNotice.keychain")
        : issue === "signature"
          ? t("appMenu.update.signatureNoticeTitle")
          : issue === "offline"
            ? t("globalNotice.offline")
            : t("globalNotice.backOnline");
  const description = isFailed
    ? t("globalNotice.failedNote")
    : issue === "offline"
      ? t("globalNotice.offlineNote")
      : issue === "keychain"
        ? t(
            `keychain.error.short.${hostPlatform() === "darwin" ? "darwin" : hostPlatform() === "win32" ? "win32" : hostPlatform() === "linux" ? "linux" : "other"}`,
          )
        : undefined;
  return (
    <>
      {issue && issue !== dismissed && (
        <div
          className={styles.notice}
          role="status"
          data-global-notice={issue}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || isFailed) return;
            event.preventDefault();
            setDismissed(issue);
            if (issue === "signature") runUpdate?.("dismissSignatureNotice");
          }}
        >
          <ActionCard
            variant="compact"
            title={title}
            description={description}
            icon={<Icon name={isFailed ? "warning" : "info"} size={16} />}
            tone={isFailed ? "danger" : issue === "backOnline" ? "confirmation" : "decision"}
            primary={
              issue === "keychain"
                ? { label: t("common.retry"), disabled: busy, onClick: retryKeychain }
                : undefined
            }
            dismiss={
              issue === "signature" || issue === "offline"
                ? {
                    label: t("globalNotice.dismiss"),
                    onClick: () => {
                      setDismissed(issue);
                      if (issue === "signature") runUpdate?.("dismissSignatureNotice");
                    },
                  }
                : undefined
            }
          >
            {issue === "signature" && (
              <ul className={styles.checks}>
                <li>
                  <span>{t("globalNotice.keychain")}</span>
                  {signature.keychain === true ? (
                    <span>{t("globalNotice.checked")}</span>
                  ) : signature.keychain === false ? (
                    <Button variant="secondary" disabled={busy} onClick={retryKeychain}>
                      {t("common.retry")}
                    </Button>
                  ) : (
                    <span>{t("common.loading")}</span>
                  )}
                </li>
                {(["accessibility", "screen"] as const).map((kind) => {
                  const item = permission(kind);
                  return (
                    <li key={kind}>
                      <span>{t(`computerUse.permission.${kind}`)}</span>
                      {item?.status === "granted" ? (
                        <span>{t("globalNotice.checked")}</span>
                      ) : item && peer ? (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            act(() =>
                              peer.call(
                                "computer.openSystemSettings",
                                { pane: kind },
                                { timeoutMs: 5000 },
                              ),
                            )
                          }
                        >
                          {t("computerUse.permission.open")}
                        </Button>
                      ) : (
                        <Button variant="ghost" onClick={() => openSettings("computer")}>
                          {t("appMenu.update.signatureNoticeComputerSettings")}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {isFailed && (
              <div className={styles.actions}>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => act(() => window.pibot.background.restart())}
                >
                  {t("common.retry")}
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => act(() => window.pibot.exportLogs())}
                >
                  {t("settings.exportLogs")}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    const url = new URL("https://github.com/pibotspace/PiBot/issues/new");
                    url.searchParams.set("title", t("globalNotice.failed"));
                    url.searchParams.set("body", t("globalNotice.failedNote"));
                    window.open(url.href, "_blank", "noopener,noreferrer");
                  }}
                >
                  {t("globalNotice.feedback")}
                </Button>
              </div>
            )}
            {failure && <p>{t("workspace.failed")}</p>}
          </ActionCard>
        </div>
      )}
      {!outside && brain === "ready" && <WakeRecoveryBanner />}
      {!outside && brain === "ready" && <WslChatNotice />}
      {offline?.problem && (
        <p className={styles.notice} role="status">
          {t(
            offline.problem === "draft"
              ? "globalNotice.queueFailed"
              : "globalNotice.queueUnavailable",
          )}
        </p>
      )}
      {offline?.items.length ? (
        <ul className={styles.queued} aria-label={t("globalNotice.pendingSends")}>
          {offline.items.map((item) => (
            <li key={item.id} data-offline-send={item.status}>
              <div>
                <OneLineText>{`${item.label} · ${t(`globalNotice.send.${item.status}`)}`}</OneLineText>
                <OneLineText>{item.preview}</OneLineText>
              </div>
              {item.status !== "sending" && (
                <Button variant="ghost" onClick={() => offline.dismiss(item.id)}>
                  {t(item.status === "waiting" ? "common.cancel" : "globalNotice.dismiss")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {!outside && <ContinuationPrompt conversationId={conversationId} />}
    </>
  );
}
