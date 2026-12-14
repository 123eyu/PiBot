import { Overlay, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useLayoutEffect, useRef, useState } from "react";
import styles from "./agents.module.css";
import { errorKey } from "./shared.tsx";

export function ConfirmUnisolatedDialog({
  name,
  needsDanger,
  initialDanger = false,
  onClose,
  onConfirm,
}: {
  name: string;
  needsDanger?: boolean;
  initialDanger?: boolean;
  onClose(): void;
  onConfirm(dangerConfirmed?: true): Promise<void> | void;
}) {
  const t = useT();
  const [danger, setDanger] = useState(initialDanger);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const stay = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (danger) stay.current?.focus();
  }, [danger]);
  const confirm = async () => {
    if (needsDanger && !danger) {
      setDanger(true);
      return;
    }
    setBusy(true);
    setFailure(undefined);
    try {
      await onConfirm(danger ? true : undefined);
    } catch (error) {
      if (error instanceof Error && error.message === "agent_unisolated_danger") setDanger(true);
      else setFailure(t(errorKey(error)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay
      title={t(
        danger ? "externalAgents.unisolated.dangerTitle" : "externalAgents.unisolated.title",
        { name },
      )}
      icon="warning"
      tone={danger ? "red" : "amber"}
      busy={busy}
      close={onClose}
      footer={
        <div className={styles.footer}>
          <span />
          <Button
            data-dialog-initial-focus
            variant="secondary"
            disabled={busy}
            onClick={onClose}
            ref={stay}
          >
            {t("externalAgents.unisolated.stay")}
          </Button>
          <Button loading={busy} onClick={() => void confirm()}>
            {t(
              danger
                ? "externalAgents.unisolated.dangerConfirm"
                : "externalAgents.unisolated.confirm",
            )}
          </Button>
        </div>
      }
    >
      <div className={styles.stack}>
        <p className={styles.band} data-tone={danger ? "danger" : "warn"}>
          <Icon name="warning" size={16} />
          {t(danger ? "externalAgents.unisolated.dangerBody" : "externalAgents.unisolated.access", {
            name,
          })}
        </p>
        {!danger && (
          <>
            <p className={styles.note}>{t("externalAgents.unisolated.controls")}</p>
            <p className={styles.note}>{t("externalAgents.unisolated.undo")}</p>
          </>
        )}
        {failure && (
          <p role="alert" className={styles.error}>
            {failure}
          </p>
        )}
      </div>
    </Overlay>
  );
}
