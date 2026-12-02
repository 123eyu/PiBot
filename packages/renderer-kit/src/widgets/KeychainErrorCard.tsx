import { Button, IconTile } from "@pibot/ui";
import { useState } from "react";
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
}: {
  onRetry?(): void;
  busy?: boolean;
  retryLabel?: string;
  platform?: string;
}) {
  const t = useT();
  const { peer } = useRpc();
  const [asking, setAsking] = useState(false);
  const os = keychainPlatform(platform);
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
  return (
    <div className={styles.card} role="alert">
      <IconTile icon="key" tone="red" size="md" className={styles.icon} />
      <div className={styles.body}>
        <strong className={styles.title}>{t(`keychain.error.title.${os}`)}</strong>
        <p className={styles.text}>{t(`keychain.error.body.${os}`)}</p>
        {onRetry && (
          <div className={styles.actions}>
            <Button
              variant="secondary"
              loading={busy || asking}
              disabled={busy || asking}
              onClick={retry}
            >
              {retryLabel ?? t("common.retry")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
