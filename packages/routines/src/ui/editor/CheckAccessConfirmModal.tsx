import type { RoutineCheckAccessNeeds } from "@pibot/protocol";
import { useSettings } from "@pibot/renderer-kit";
import { Button, IconTile } from "@pibot/ui";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import styles from "../shell/routines.module.css";

export type CheckAccessCard = Extract<RoutineCheckAccessNeeds, { status: "confirm" }>;

export interface CheckAccessConfirmModalProps {
  needs: CheckAccessCard;
  busy?: boolean;
  error?: string;
  onConfirm(): void;
  onCancel(): void;
}

/**
 * The check's access card: a local-network address, or a site set to "ask every time", is read
 * by a background routine only after the person says so here. Focus starts on "Not now" so an
 * accidental Enter never allows it.
 */
export function CheckAccessConfirmModal({
  needs,
  busy = false,
  error,
  onConfirm,
  onCancel,
}: CheckAccessConfirmModalProps) {
  const { t } = useSettings();
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  // A modal <dialog> joins the top layer, above the routine editor (itself a modal dialog).
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    cancelRef.current?.focus({ preventScroll: true });
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onCancel]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={styles.confirmDialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("routines.checkAccess.cancel")}
        className={styles.modalBackdropDismiss}
        disabled={busy}
        onClick={() => {
          if (!busy) onCancel();
        }}
      />
      <div className={styles.confirmModal}>
        <div className={styles.confirmModalHeader}>
          <IconTile icon={needs.local ? "network" : "globe"} tone="amber" size="md" />
          <h3 id={titleId}>{t("routines.checkAccess.title")}</h3>
        </div>
        <div className={styles.confirmModalBody}>
          {needs.local && (
            <p className={styles.confirmModalLead}>
              {t("routines.checkAccess.leadLocal", { host: needs.host })}
            </p>
          )}
          {needs.background && (
            <p className={styles.confirmModalLead}>
              {t("routines.checkAccess.leadBackground", { host: needs.host })}
            </p>
          )}
          <dl className={styles.confirmList}>
            <div>
              <dt>{t("routines.checkAccess.row.reads")}</dt>
              <dd>{t("routines.checkAccess.row.readsValue", { origin: needs.origin })}</dd>
            </div>
            <div>
              <dt>{t("routines.checkAccess.row.data")}</dt>
              <dd>{t("routines.checkAccess.row.dataValue")}</dd>
            </div>
            <div>
              <dt>{t("routines.checkAccess.row.scope")}</dt>
              <dd>{t("routines.checkAccess.row.scopeValue", { origin: needs.origin })}</dd>
            </div>
            <div>
              <dt>{t("routines.checkAccess.row.undo")}</dt>
              <dd>{t("routines.checkAccess.row.undoValue")}</dd>
            </div>
          </dl>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <div className={styles.confirmModalActions}>
            <Button ref={cancelRef} variant="secondary" disabled={busy} onClick={onCancel}>
              {t("routines.checkAccess.cancel")}
            </Button>
            <Button loading={busy} disabled={busy} onClick={onConfirm}>
              {t("routines.checkAccess.allow")}
            </Button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
