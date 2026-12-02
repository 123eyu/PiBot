import { Button, IconTile } from "@pibot/ui";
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
  const os = keychainPlatform(platform);
  return (
    <div className={styles.card} role="alert">
      <IconTile icon="key" tone="red" size="md" className={styles.icon} />
      <div className={styles.body}>
        <strong className={styles.title}>{t(`keychain.error.title.${os}`)}</strong>
        <p className={styles.text}>{t(`keychain.error.body.${os}`)}</p>
        {onRetry && (
          <div className={styles.actions}>
            <Button variant="secondary" loading={busy} disabled={busy} onClick={onRetry}>
              {retryLabel ?? t("common.retry")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
