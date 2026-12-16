import type { Routine, RoutineDraft, RoutinePatch } from "@pibot/protocol";
import {
  type Peer,
  useNavigation,
  useRpc,
  useSettings,
  useSettingsDialog,
} from "@pibot/renderer-kit";
import { Button, CloseButton, IconTile, Switch } from "@pibot/ui";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useRemote, useRoutineAction, useRoutineRefresh } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import { RoutineConfirmation } from "./RoutineConfirmation.tsx";
import { RoutineDetailView, type SaveIndicator } from "./RoutineDetailView.tsx";
import { RoutineEditor, type RoutineSubmitOptions, routineDraft } from "./RoutineEditor.tsx";
import { useRoutineBot } from "./use-routine-bot.ts";

export function RoutineDialog({
  id,
  botId,
  initial,
  initialConfirmDelete,
  close,
  changed,
}: {
  id?: string;
  botId?: string;
  initial?: import("../shell/navigation.ts").RoutinePrefill;
  initialConfirmDelete?: boolean;
  close(): void;
  changed(): void;
}) {
  const { peer } = useRpc();
  const { t } = useSettings();
  const { openSettings } = useNavigation();
  const title = useId();
  const modal = useSettingsDialog(close);
  const [dirty, setDirty] = useState(false);
  const [confirm, setConfirm] = useState<"leave" | "delete" | undefined>(
    initialConfirmDelete && id ? "delete" : undefined,
  );
  const [saveStatus, setSaveStatus] = useState<SaveIndicator>("idle");
  const deleteButton = useRef<HTMLButtonElement>(null);
  const deleteCard = useRef<HTMLDivElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const previousConfirm = useRef(confirm);
  useLayoutEffect(() => {
    if (confirm === "delete" && previousConfirm.current !== "delete") {
      deleteCard.current?.scrollIntoView({ block: "nearest" });
      cancelDelete.current?.focus({ preventScroll: true });
    } else if (!confirm && previousConfirm.current) {
      const opener =
        previousConfirm.current === "delete" ? deleteButton.current : closeButton.current;
      const target = opener && !opener.disabled ? opener : closeButton.current;
      target?.focus({ preventScroll: true });
      if (target === opener) target?.scrollIntoView({ block: "nearest" });
    }
    previousConfirm.current = confirm;
  }, [confirm]);
  const action = useRoutineAction();
  const load = useCallback(
    async (peer: Peer) => {
      if (!id) return null;
      const routine = await peer.call("routines.get", { id });
      if (routine.id !== id || (botId && routine.botId !== botId))
        throw new Error("Routine ownership mismatch");
      return routine;
    },
    [id, botId],
  );
  const remote = useRemote(load);
  const loadCheckStatus = useCallback(
    async (peer: Peer) => {
      if (!id) return null;
      return peer.call("routines.checkStatus", { id });
    },
    [id],
  );
  const checkStatus = useRemote(loadCheckStatus);
  useRoutineRefresh(checkStatus.refresh, botId, id ? { routineId: id } : undefined);
  const [saved, setSaved] = useState<Routine | null | undefined>(() => (id ? undefined : null));
  const [expectedVersion, setExpectedVersion] = useState<number>();
  const syncLocalVersion = useRef(false);
  // Runs only when a read arrives: rerunning after a local save would put the older read's version
  // back over the one just saved, and the window would then report an edit made elsewhere.
  useEffect(() => {
    const read = remote.value;
    if (read === undefined) return;
    setSaved((original) => original ?? read);
    if (!read) return;
    const adopt = syncLocalVersion.current;
    syncLocalVersion.current = false;
    setExpectedVersion((known) => (known === undefined || adopt ? read.version : known));
  }, [remote.value]);
  const conflict =
    !!saved &&
    !!remote.value &&
    expectedVersion !== undefined &&
    // Versions only grow; a lower one is the read from before this window's own save.
    remote.value.version > expectedVersion;
  const executionBot = useRoutineBot(remote.value?.botId ?? saved?.botId ?? botId);
  const deleted = !!(remote.value?.deletedAt || saved?.deletedAt);
  const disabled =
    action.disabled || remote.loading || remote.value === undefined || conflict || deleted;
  const requestClose = () => {
    if (confirm) {
      setConfirm(undefined);
      return;
    }
    if (!saved && dirty) setConfirm("leave");
    else modal.close();
  };
  const submit = async (draft: RoutineDraft, options: RoutineSubmitOptions = {}) => {
    if (!peer || disabled) return;
    const completed = await action.run(async () => {
      let target: Routine;
      if (saved) {
        const includePreauth = draft.botId !== saved.botId || !!saved.authorizationError;
        const patch: RoutinePatch = includePreauth
          ? draft
          : (({ preauth: _preauth, ...rest }) => rest)(draft);
        target = await peer.call("routines.update", {
          id: saved.id,
          expectedVersion: expectedVersion ?? saved.version,
          patch,
        });
      } else {
        target = await peer.call("routines.create", draft);
        setSaved(target);
        setExpectedVersion(target.version);
        changed();
        if (options.pendingAutoApprove?.enabled) {
          await peer.call("routines.autoApprove.set", {
            id: target.id,
            enabled: true,
            confirmed: options.pendingAutoApprove.confirmed,
            windowsWarningAcknowledged: options.pendingAutoApprove.windowsWarningAcknowledged,
          });
          setExpectedVersion((v) => (v ?? target.version) + 1);
        }
      }
      if (options.runFirst) {
        await peer.call("routines.runNow", { id: target.id });
      }
      return target;
    });
    if (completed) {
      setDirty(false);
      changed();
      modal.close();
    }
  };
  const toggleEnabled = (enabled: boolean) => {
    if (!peer || !id || !remote.value || (enabled && executionBot.blocked)) return;
    void action
      .run(() => peer.call("routines.setEnabled", { id, enabled }))
      .then((r) => {
        if (r) {
          changed();
          syncLocalVersion.current = true;
          setSaved(r);
          setExpectedVersion(r.version);
          remote.refresh();
        }
      });
  };
  const triggerRunNow = () => {
    if (!peer || !id || executionBot.blocked) return;
    void action
      .run(() => peer.call("routines.runNow", { id }))
      .then((r) => {
        if (r) changed();
      });
  };
  const triggerCheckNow = () => {
    if (!peer || !id) return;
    void action
      .run(() => peer.call("routines.checkNow", { id, wakeOnChange: true }))
      .then((r) => {
        if (r) {
          changed();
          checkStatus.refresh();
        }
      });
  };
  const remove = () => {
    if (!peer || !id || disabled || confirm !== "delete") return;
    void action
      .run(() => peer.call("routines.delete", { id }))
      .then((result) => {
        if (result) {
          changed();
          modal.close();
        }
      });
  };
  const activeRoutine = remote.value ?? saved ?? null;
  const isExisting = Boolean(id && activeRoutine);
  const headerTitle = id ? activeRoutine?.name || t("routines.edit") : t("routines.new");

  return (
    <dialog
      ref={modal.dialog}
      aria-labelledby={title}
      tabIndex={-1}
      className={styles.dialog}
      onKeyDown={modal.trapFocus}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        requestClose();
      }}
    >
      <header className={styles.header}>
        <IconTile icon="clock" tone="orange" />
        <h2 id={title}>{headerTitle}</h2>
        {isExisting && activeRoutine && !deleted && (
          <div className={styles.headerSwitchWrap}>
            <span className={styles.headerSwitchLabel}>
              {t(activeRoutine.enabled ? "routines.detail.statusOn" : "routines.detail.statusOff")}
            </span>
            <Switch
              label={`${t("routines.enabled")} · ${activeRoutine.name}`}
              checked={activeRoutine.enabled}
              disabled={disabled || (!activeRoutine.enabled && executionBot.blocked)}
              onCheckedChange={toggleEnabled}
            />
          </div>
        )}
        <CloseButton ref={closeButton} label={t("workspace.close")} onClick={requestClose} />
      </header>

      <div className={`${styles.body} ${styles.stack}`}>
        {saved?.authorizationError && (
          <p role="alert" className={styles.warn}>
            {t("routines.reauthorizationRequired")}
          </p>
        )}
        {confirm === "leave" && (
          <RoutineConfirmation
            message={t("routines.leave")}
            confirmLabel={t("routines.discard")}
            confirm={modal.close}
            cancel={() => setConfirm(undefined)}
          />
        )}
        {remote.loading && !saved && <p role="status">{t("common.loading")}</p>}
        {remote.error && confirm !== "delete" && (
          <p role="alert" className={styles.error}>
            {t(remote.error)} <Button onClick={remote.refresh}>{t("common.retry")}</Button>
          </p>
        )}
        {conflict && confirm !== "delete" && (
          <p role="alert" className={styles.warn}>
            {t("routines.versionConflict")}
          </p>
        )}
        {deleted && confirm !== "delete" && <p className={styles.note}>{t("routines.deleted")}</p>}

        {isExisting && activeRoutine && !deleted ? (
          <RoutineDetailView
            routine={activeRoutine}
            checkSummary={checkStatus.value}
            expectedVersion={expectedVersion ?? activeRoutine.version}
            // Not while it re-reads after a save: the next edit may already be under way.
            disabled={action.disabled || conflict || deleted || !!confirm}
            onSaved={(updated) => {
              syncLocalVersion.current = true;
              setSaved(updated);
              setExpectedVersion(updated.version);
              changed();
              remote.refresh();
            }}
            onRunNow={triggerRunNow}
            onCheckNow={triggerCheckNow}
            onSaveStatusChange={setSaveStatus}
            onAutoApproveUpdated={() => {
              syncLocalVersion.current = true;
              changed();
              remote.refresh();
            }}
            onPreauthUpdated={() => changed()}
            onCheckRan={() => {
              changed();
              remote.refresh();
              checkStatus.refresh();
            }}
          />
        ) : (
          saved !== undefined &&
          (!deleted || dirty) && (
            <RoutineEditor
              key={id ?? "new"}
              saved={saved ?? undefined}
              checkSummary={checkStatus.value}
              initial={saved ? routineDraft(saved) : initial}
              botId={botId}
              disabled={disabled || !!confirm}
              onSubmit={submit}
              onDirtyChange={setDirty}
              onAutoApproveUpdated={() => {
                syncLocalVersion.current = true;
                changed();
                remote.refresh();
              }}
              onPreauthUpdated={() => changed()}
              onCheckRan={() => {
                changed();
                checkStatus.refresh();
              }}
            />
          )
        )}

        {action.error && confirm !== "delete" && (
          <p role="alert" className={styles.error}>
            {t(action.error)}
            {action.error === "errors.no_model" && (
              <Button variant="ghost" onClick={() => openSettings("models")}>
                {t("chat.configureModel")}
              </Button>
            )}
          </p>
        )}
        {executionBot.unsupported && (
          <p role="alert" className={styles.warn}>
            {t("media.routineReferencesUnsupported")}
          </p>
        )}
        {remote.value?.pausedReason === "away_7d" && (
          <div className={styles.banner} data-tone="warn">
            <span className={styles.grow}>{t("routines.paused.away_7d")}</span>
            <Button
              variant="secondary"
              disabled={disabled || !!confirm || executionBot.blocked}
              onClick={() => {
                if (peer && id && !executionBot.blocked)
                  void action
                    .run(() => peer.call("routines.resumeAway", { ids: [id] }))
                    .then((r) => {
                      if (r) {
                        changed();
                        syncLocalVersion.current = true;
                        setSaved(undefined);
                        remote.refresh();
                      }
                    });
              }}
            >
              {t("routines.resumeOne")}
            </Button>
          </div>
        )}

        {confirm === "delete" && activeRoutine && (
          <div
            ref={deleteCard}
            role="alertdialog"
            aria-label={t("routines.detail.deleteTask")}
            className={styles.deleteConfirmCard}
          >
            <div className={styles.deleteConfirmHead}>
              <IconTile icon="clock" tone="orange" size="sm" />
              <strong>{t("routines.detail.deleteTitle", { name: activeRoutine.name })}</strong>
            </div>
            <p className={styles.deleteConfirmBody}>
              {t("routines.detail.deleteBody", {
                bot: executionBot.value?.name ?? activeRoutine.botId,
              })}
            </p>
            {activeRoutine.enabled && (
              <p className={styles.deleteConfirmHint}>
                {t("routines.detail.deletePauseHint")}{" "}
                <button
                  type="button"
                  className={styles.inlineLink}
                  onClick={() => {
                    setConfirm(undefined);
                    toggleEnabled(false);
                  }}
                >
                  {t("routines.detail.deletePauseAction")}
                </button>
              </p>
            )}
            <div className={styles.deleteConfirmActions}>
              <Button ref={cancelDelete} variant="ghost" onClick={() => setConfirm(undefined)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                className={styles.dangerPrimaryBtn}
                disabled={disabled}
                onClick={remove}
              >
                {t("routines.detail.deleteTask")}
              </Button>
            </div>
          </div>
        )}
      </div>

      {isExisting && activeRoutine && !deleted && (
        <footer className={styles.detailFooter}>
          <span className={styles.detailAutoSave} data-state={saveStatus}>
            {t(
              saveStatus === "saving"
                ? "routines.detail.saving"
                : saveStatus === "saved"
                  ? "routines.detail.saved"
                  : "routines.detail.autoSave",
            )}
          </span>
          <button
            ref={deleteButton}
            type="button"
            className={styles.detailDeleteBtn}
            disabled={disabled || !!confirm}
            onClick={() => setConfirm("delete")}
          >
            {t("routines.detail.deleteTask")}
          </button>
        </footer>
      )}
    </dialog>
  );
}
