import {
  PermissionResetPanel,
  usePermissionReset,
  useSystemPermissions,
} from "@pibot/computer-use/ui";
import type { ComputerPermissions } from "@pibot/computer-use-contract/full";
import { hostPlatform, useT } from "@pibot/renderer-kit";
import { Button, Icon, type IconName, IconTile, OneLineText, type Tone } from "@pibot/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./welcome.module.css";

type Item = ComputerPermissions["items"][number];

const LOOK: Record<string, [IconName, Tone]> = {
  accessibility: ["cursor", "violet"],
  screen: ["laptop", "teal"],
  automation: ["bolt", "orange"],
};

const isMissing = (item: Item) => item.status === "denied" || item.status === "not_determined";

export function SystemPermissionsStep({
  onReady,
  onItemsChange,
}: {
  onReady(ready: boolean): void;
  onItemsChange?(items: ComputerPermissions["items"]): void;
}) {
  const t = useT();
  const state = useSystemPermissions();
  const platform = state.data?.platform ?? hostPlatform() ?? "unknown";
  // Keep a stable filtered array so effects reporting items upward do not re-trigger every render.
  const items = useMemo(
    () =>
      (state.data?.items ?? []).filter(
        (item) => item.kind !== "input" && (platform === "darwin" || item.kind !== "automation"),
      ),
    [state.data?.items, platform],
  );
  const missingCore = items.filter((item) => item.kind !== "automation" && isMissing(item));
  const permissionIssue =
    missingCore.length > 0 || state.data?.unavailableReason === "permission_missing";
  const preferredPane: "accessibility" | "screen" =
    missingCore[0]?.kind === "screen" ? "screen" : "accessibility";
  const reset = usePermissionReset({
    pane: preferredPane,
    onResetComplete: state.reload,
  });
  const openPreferredSettings =
    platform === "darwin" ? () => void state.open(preferredPane) : undefined;

  const [fixOpen, setFixOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const [liveNotice, setLiveNotice] = useState("");
  const prevGranted = useRef<Set<string>>(new Set());
  const screenInitiallyMissing = useRef<boolean | undefined>(undefined);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const allReady =
    Boolean(state.data) &&
    !state.error &&
    (state.data?.platform === "darwin"
      ? ["accessibility", "screen"].every((kind) =>
          state.data?.items.some((item) => item.kind === kind && item.status === "granted"),
        ) && !state.data?.items.some((item) => item.kind === "automation" && isMissing(item))
      : Boolean(state.data?.available) &&
        (state.data?.items.every(
          (item) =>
            item.kind === "input" || item.status === "granted" || item.status === "not_required",
        ) ??
          false));

  useEffect(() => {
    onReady(allReady);
  }, [allReady, onReady]);

  useEffect(() => {
    onItemsChange?.(items);
  }, [items, onItemsChange]);

  useEffect(() => {
    const screen = items.find((item) => item.kind === "screen");
    if (screen && screenInitiallyMissing.current === undefined) {
      screenInitiallyMissing.current = isMissing(screen);
    }
    const newlyGranted = items.filter(
      (item) => item.status === "granted" && !prevGranted.current.has(item.kind),
    );
    if (prevGranted.current.size > 0 && newlyGranted.length > 0) {
      const names = newlyGranted.map((item) => t(`computerUse.permission.${item.kind}`)).join(", ");
      setLiveNotice(`${names} ${t("welcome.computer.granted")}`);
    }
    prevGranted.current = new Set(
      items.filter((item) => item.status === "granted").map((item) => item.kind),
    );
  }, [items, t]);

  const reopenApp = () => {
    if (restarting) return;
    setRestarting(true);
    setRestartFailed(false);
    void window.pibot
      .restartApp()
      .catch(() => {
        if (active.current) setRestartFailed(true);
      })
      .finally(() => {
        if (active.current) setRestarting(false);
      });
  };

  return (
    <div className={styles.permissions}>
      <span className={styles.srOnly} aria-live="polite">
        {liveNotice}
      </span>

      {state.data?.unavailableReason && (
        <div className={styles.statusBox} data-tone="warn" role="status">
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <p>
              {state.data.unavailableReason === "permission_missing" && platform !== "darwin"
                ? t("computerUse.unavailable.permission_missing_desktop")
                : t(`computerUse.unavailable.${state.data.unavailableReason}`)}
            </p>
          </div>
        </div>
      )}

      {items.length > 0 && (
        <div className={styles.permCard}>
          {items.map((item) => {
            const granted = item.status === "granted" || item.status === "not_required";
            const [icon, tone] = LOOK[item.kind] ?? ["shield", "violet"];
            return (
              <div key={item.kind} className={styles.permRow}>
                <IconTile icon={icon} tone={tone} size="md" className={styles.routeTile} />
                <span className={styles.permText}>
                  <strong>{t(`computerUse.permission.${item.kind}`)}</strong>
                  <span>{t(`computerUse.permission.${item.kind}Note`)}</span>
                  {platform === "darwin" && item.kind === "accessibility" && isMissing(item) && (
                    <span>{t("computerUse.permission.accessibilityRenamed")}</span>
                  )}
                </span>
                {granted ? (
                  <span className={styles.grantedPill}>
                    <Icon name="check" size={13} />
                    <OneLineText>{t("welcome.computer.granted")}</OneLineText>
                  </span>
                ) : platform === "darwin" ? (
                  <Button
                    variant="secondary"
                    className={styles.permOpenBtn}
                    disabled={state.opening}
                    onClick={() => void state.open(item.kind)}
                  >
                    <OneLineText>{t("computerUse.permission.open")}</OneLineText>
                  </Button>
                ) : (
                  <span className={styles.statusPill}>
                    <OneLineText>{t(`computerUse.permissionStatus.${item.status}`)}</OneLineText>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {state.data && !items.length && !state.data.unavailableReason && (
        <p className={styles.inlineNote}>
          {t(
            platform === "win32"
              ? "computerUse.permissions.noteWin32"
              : platform === "linux"
                ? "computerUse.permissions.noteLinux"
                : "computerUse.permissions.none",
          )}
        </p>
      )}

      {!state.data && !state.error && (
        <p role="status" className={styles.inlineNote}>
          {t("common.loading")}
        </p>
      )}

      {state.error && (
        <div role="alert" className={styles.statusBox} data-tone="warn">
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <p>{t(state.error)}</p>
          </div>
          <Button variant="secondary" onClick={state.reload}>
            <OneLineText>{t("common.retry")}</OneLineText>
          </Button>
        </div>
      )}

      {state.openError && (
        <div role="alert" className={styles.statusBox} data-tone="warn">
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <p>{t("computerUse.permission.openError")}</p>
          </div>
        </div>
      )}

      {platform === "darwin" && allReady && (
        <div className={styles.statusBox} data-tone="ok" role="status" aria-live="polite">
          <Icon name="check" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <strong>{t("welcome.computer.allReadyTitle")}</strong>
            <p>
              {t("welcome.computer.allReadyRestart")}{" "}
              <button
                type="button"
                className={styles.textButton}
                disabled={restarting}
                onClick={reopenApp}
              >
                {t("welcome.computer.reopenNow")}
              </button>{" "}
              {t("welcome.computer.reopenReturns")}
            </p>
          </div>
        </div>
      )}

      {platform === "darwin" && !allReady && (
        <div className={styles.permHintBox}>
          <Icon name="refresh" size={15} className={styles.permHintIcon} />
          <div className={styles.permHintText}>
            <p>
              {t("welcome.computer.autoCheckPrefix")}
              <strong>{t("welcome.computer.autoCheckBold")}</strong>
              {t("welcome.computer.autoCheckSuffix")}{" "}
              <button
                type="button"
                className={styles.textButton}
                aria-expanded={fixOpen}
                onClick={() => setFixOpen((v) => !v)}
              >
                {t("welcome.computer.howToFix")}
              </button>
            </p>
            {fixOpen && (
              <div className={styles.fixDrawer}>
                <p className={styles.inlineSubNote}>{t("computerUse.permission.staleHint")}</p>
                {permissionIssue && (
                  <PermissionResetPanel
                    platform={platform}
                    reset={reset}
                    variant="onboarding"
                    onOpenSettings={openPreferredSettings}
                  />
                )}
                <div className={styles.inlineActions}>
                  <Button variant="secondary" loading={restarting} onClick={reopenApp}>
                    <OneLineText>{t("welcome.computer.restart")}</OneLineText>
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {restartFailed && (
        <div role="alert" className={styles.statusBox} data-tone="danger">
          <Icon name="warning" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <p>{t("welcome.computer.restartFailed")}</p>
          </div>
        </div>
      )}
    </div>
  );
}
