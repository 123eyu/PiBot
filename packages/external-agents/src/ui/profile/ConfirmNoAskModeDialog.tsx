import { hostPlatform, Overlay, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useState } from "react";
import styles from "../agents/agents.module.css";

/**
 * Owner 2026-12-02: a mode in which the agent acts without asking stays available, but only after
 * the user has read what it means. Nothing changes until "Switch"; cancel keeps the current mode.
 */
export function ConfirmNoAskModeDialog({
  botName,
  modeName,
  danger,
  onClose,
  onConfirm,
}: {
  botName: string;
  modeName: string;
  danger: boolean;
  onClose(): void;
  onConfirm(): Promise<boolean>;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const windows = (hostPlatform() ?? "darwin") === "win32";
  const confirm = async () => {
    setBusy(true);
    const ok = await onConfirm();
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Overlay
      title={
        danger
          ? t("externalAgents.unisolated.dangerTitle", { name: botName })
          : t("externalAgents.noAskMode.title", { mode: modeName })
      }
      icon="warning"
      tone={danger ? "red" : "amber"}
      busy={busy}
      close={onClose}
      footer={
        <div className={styles.footer}>
          <span />
          <Button data-dialog-initial-focus variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button loading={busy} onClick={() => void confirm()}>
            {t(
              danger
                ? "externalAgents.unisolated.dangerConfirm"
                : "externalAgents.noAskMode.confirm",
            )}
          </Button>
        </div>
      }
    >
      <div className={styles.stack}>
        <p className={styles.note}>
          {t("externalAgents.noAskMode.body", { name: botName, mode: modeName })}
        </p>
        <p className={styles.band} data-tone={danger ? "danger" : "warn"}>
          <Icon name="warning" size={16} />
          {danger
            ? t("externalAgents.unisolated.dangerBody", { name: botName })
            : t(windows ? "externalAgents.noAskMode.windows" : "externalAgents.noAskMode.sandbox")}
        </p>
        <p className={styles.note}>{t("externalAgents.noAskMode.undo")}</p>
      </div>
    </Overlay>
  );
}
