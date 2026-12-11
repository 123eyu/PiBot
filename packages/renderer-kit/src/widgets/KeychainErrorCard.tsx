import { Button, IconTile } from "@pibot/ui";
import { useState } from "react";
import { canRestartApp, restartApp } from "../host/platform.ts";
import { useRpc } from "../rpc/context.ts";
import { useT } from "../settings/context.ts";
import { keychainPlatform } from "./keychain-error.ts";
import styles from "./keychain-error-card.module.css";

/**
 * Plain-language alert shown whenever OS secret storage (Keychain / Credential Manager / keyring)
 * denies access or times out, paired with a one-click retry action.
 */
export function KeychainErrorCard({
  onRetry,
  busy = false,
  retryLabel,
  platform,
  timeout = false,
}: {
  onRetry?(): void;
  busy?: boolean;
  retryLabel?: string;
  platform?: string;
  timeout?: boolean;
}) {
  const t = useT();
  const { peer } = useRpc();
  const [asking, setAsking] = useState(false);
  const os = keychainPlatform(platform);
  const titleKey = timeout
    ? (`keychain.error.timeout.title.${os}` as const)
    : (`keychain.error.title.${os}` as const);
  const bodyKey = timeout
    ? (`keychain.error.timeout.body.${os}` as const)
    : (`keychain.error.body.${os}` as const);
  // The brain backs off for thirty seconds after a failure; a retry the user asked for must reach
  // the system prompt now, or the button looks dead.
  const retry = () => {
    if (!onRetry) return;
    setAsking(true);
    void (peer?.call("app.retryKeychain", undefined) ?? Promise.resolve(null))
      // An older brain without the method still runs the retry, as before.
      .catch(() => null)
      .then(() => {
        setAsking(false);
        onRetry();
      });
  };
  // A timeout usually means a prompt is still open: answering it is enough, no restart needed.
  const restartable = !timeout && canRestartApp();
  const [restarting, setRestarting] = useState(false);
  const restart = () => {
    setRestarting(true);
    void restartApp().catch(() => setRestarting(false));
  };
  return (
    <div className={styles.card} role="alert">
      <IconTile icon="key" tone="red" size="md" className={styles.icon} />
      <div className={styles.body}>
        <strong className={styles.title}>{t(titleKey)}</strong>
        <p className={styles.text}>{t(bodyKey)}</p>
        {(onRetry || restartable) && (
          <div className={styles.actions}>
            {restartable && (
              // After a denied prompt the background process keeps the refusal until it restarts;
              // a restart is what makes macOS ask again, so it is the main action there.
              <Button
                variant={os === "darwin" ? "primary" : "secondary"}
                loading={restarting}
                disabled={restarting}
                onClick={restart}
              >
                {t("welcome.computer.restart")}
              </Button>
            )}
            {onRetry && (
              <Button
                variant="secondary"
                loading={busy || asking}
                disabled={busy || asking}
                onClick={retry}
              >
                {retryLabel ?? t("common.retry")}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
