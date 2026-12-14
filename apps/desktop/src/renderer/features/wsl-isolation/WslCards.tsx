import type { WslStatus } from "@pibot/protocol";
import { AppSelect, useNavigation, useSettings, useT } from "@pibot/renderer-kit";
import { ActionCard, Button, Chip, CloseButton, Icon, OneLineText } from "@pibot/ui";
import { useEffect, useState } from "react";
import { useWslIsolation } from "./use-wsl-isolation.tsx";
import styles from "./wsl-isolation.module.css";

type Choice = NonNullable<WslStatus["selection"]>;
type Isolation = NonNullable<ReturnType<typeof useWslIsolation>>;
const managedValue = "managed";
const managed: Choice = { kind: "managed" };
const WSL_INSTALL_HELP_URL = "https://learn.microsoft.com/windows/wsl/install";
const WSL_TROUBLESHOOT_URL = "https://learn.microsoft.com/windows/wsl/troubleshooting";

function canEnable(status: WslStatus) {
  return (
    !status.reboot &&
    (status.reason === "wsl_feature_disabled" || status.reason === "wsl_kernel_missing")
  );
}

function isUnsupported(status: WslStatus) {
  return (
    !status.available &&
    (status.reason === "wsl_virtualization_unavailable" ||
      status.reason === "wsl_platform_unsupported")
  );
}

function canAttemptEnable(status: WslStatus) {
  return !status.available && !status.reboot && !isUnsupported(status);
}

function openHelp(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

function SetupProblem({ isolation }: { isolation: Isolation }) {
  const t = useT();
  const status = isolation.status;
  if (!isolation.busy && !isolation.failed && !status?.problem && !status?.failedChecks.length)
    return null;
  return (
    <>
      {isolation.busy && <p role="status">{t("permissions.wsl.working")}</p>}
      {isolation.failed && <p role="alert">{t("permissions.wsl.requestFailed")}</p>}
      {status?.problem && <p role="alert">{t(`permissions.wsl.reason.${status.problem}`)}</p>}
      {!!status?.failedChecks.length && (
        <>
          <b>{t("permissions.wsl.failedChecks")}</b>
          <ul className={styles.checks}>
            {status.failedChecks.map((check) => (
              <li key={check}>{t(`permissions.wsl.checks.${check}`)}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function EnableCard({ isolation, dismiss }: { isolation: Isolation; dismiss?: boolean }) {
  const t = useT();
  return (
    <ActionCard
      title={t("permissions.wsl.enableTitle")}
      description={t("permissions.wsl.enableNote")}
      icon={<Icon name="terminal" size={17} />}
      tone="decision"
      primary={{
        label: t("permissions.wsl.enable"),
        disabled: isolation.busy,
        onClick: () => void isolation.run({ action: "enable", confirm: true }),
      }}
      alternate={
        dismiss
          ? {
              label: t("permissions.wsl.nativeContinue"),
              disabled: isolation.busy,
              onClick: () => void isolation.run({ action: "dismiss", confirm: true }),
            }
          : undefined
      }
    >
      <div className={styles.cardBody}>
        <p>{t("permissions.wsl.inactive")}</p>
        <p>{t("permissions.wsl.fewerConfirmations")}</p>
        <SetupProblem isolation={isolation} />
      </div>
    </ActionCard>
  );
}

function ConsentCard({
  isolation,
  choice,
  cancel,
  first,
  done,
}: {
  isolation: Isolation;
  choice: Choice;
  cancel(): void;
  first?: boolean;
  done?(): void;
}) {
  const { language, t } = useSettings();
  const download = isolation.status?.download;
  const isManaged = choice.kind === "managed";
  const info = isManaged
    ? download
      ? t("permissions.wsl.download", {
          ...download,
          size: new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(
            download.bytes / 1_000_000,
          ),
        })
      : t("permissions.wsl.reason.wsl_arch_unsupported")
    : t("permissions.wsl.existingNote");
  return (
    <ActionCard
      title={
        first
          ? t("permissions.wsl.firstTitle")
          : choice.kind === "managed"
            ? t("permissions.wsl.managedTitle")
            : t("permissions.wsl.existingTitle", { name: choice.name })
      }
      description={info}
      icon={<Icon name="shield" size={17} />}
      tone="decision"
      alternate={{
        label: t(first ? "permissions.wsl.nativeContinue" : "common.cancel"),
        disabled: isolation.busy,
        onClick: cancel,
      }}
      primary={{
        label: t(first ? "permissions.wsl.consent" : "permissions.wsl.confirmChoice"),
        disabled: isolation.busy || (isManaged && !download),
        onClick: () =>
          void isolation.run({ action: "select", confirm: true, choice }).then((value) => {
            if (value?.active && !value.problem) done?.();
          }),
      }}
    >
      <div className={styles.cardBody}>
        <p>{t("permissions.wsl.summary")}</p>
        <p>{t("permissions.wsl.fewerConfirmations")}</p>
        <p>{t(first ? "permissions.wsl.turnOffWhere" : "permissions.wsl.verifyNote")}</p>
        <SetupProblem isolation={isolation} />
      </div>
    </ActionCard>
  );
}

export function WslChatNotice() {
  const t = useT();
  const { openSettings } = useNavigation();
  const isolation = useWslIsolation();
  const status = isolation?.status;
  const statusKey = status
    ? `${status.available}:${status.reboot}:${status.reason ?? ""}:${status.problem ?? ""}`
    : "";
  const [dismissedKey, setDismissedKey] = useState<string>();
  if (!isolation || !status || status.active) return null;

  // Keep the full first-use consent flow when a command is actively waiting for the user's answer.
  if (status.offer) {
    if (canEnable(status) && !status.dismissed) {
      return (
        <section className={styles.notice} data-wsl-chat>
          <EnableCard isolation={isolation} dismiss />
        </section>
      );
    }
    if (status.available && status.download) {
      return (
        <section className={styles.notice} data-wsl-chat>
          <ConsentCard
            isolation={isolation}
            choice={managed}
            first
            cancel={() => void isolation.run({ action: "dismiss", confirm: true })}
          />
        </section>
      );
    }
  }

  if (dismissedKey === statusKey && !isolation.busy) return null;

  const title = status.reboot ? t("permissions.wsl.restart") : t("permissions.wsl.inactive");
  const reasonText = status.reboot
    ? t("permissions.wsl.restartNote")
    : status.reason
      ? t(`permissions.wsl.reason.${status.reason}`)
      : undefined;
  const problemText = isolation.busy
    ? t("permissions.wsl.working")
    : isolation.failed
      ? t("permissions.wsl.requestFailed")
      : status.problem
        ? t(`permissions.wsl.reason.${status.problem}`)
        : undefined;
  const primary = canEnable(status)
    ? {
        label: t("permissions.wsl.enable"),
        onClick: () => void isolation.run({ action: "enable", confirm: true }),
      }
    : status.available && !status.reboot
      ? {
          label: t("permissions.wsl.setup"),
          onClick: () => openSettings("permissions"),
        }
      : {
          label: t("permissions.wsl.settings"),
          onClick: () => openSettings("permissions"),
        };
  const tooltip = [title, reasonText, problemText].filter(Boolean).join(" · ");

  return (
    <section className={styles.notice} data-wsl-chat>
      <div className={styles.compactBanner} role="status" title={tooltip}>
        <span className={styles.compactIcon} aria-hidden="true">
          <Icon name={status.reboot ? "refresh" : "warning"} size={15} />
        </span>
        <div className={styles.compactCopy}>
          <span className={styles.compactTitle}>{title}</span>
          {problemText ? (
            <span className={isolation.busy ? styles.compactReason : styles.compactProblem}>
              {problemText}
            </span>
          ) : (
            reasonText && <span className={styles.compactReason}>{reasonText}</span>
          )}
        </div>
        <div className={styles.compactActions}>
          {status.offer && (
            <Button
              variant="ghost"
              className={styles.compactButton}
              disabled={isolation.busy}
              onClick={() => void isolation.run({ action: "dismiss", confirm: true })}
            >
              <OneLineText>{t("permissions.wsl.nativeContinue")}</OneLineText>
            </Button>
          )}
          <Button
            variant="secondary"
            className={styles.compactButton}
            disabled={isolation.busy}
            onClick={primary.onClick}
          >
            <OneLineText>{primary.label}</OneLineText>
          </Button>
          {!isolation.busy && !status.offer && (
            <CloseButton
              label={t("permissions.wsl.dismissNotice")}
              onClick={() => setDismissedKey(statusKey)}
            />
          )}
        </div>
      </div>
    </section>
  );
}

export function WslSettingsCard() {
  const t = useT();
  const isolation = useWslIsolation();
  const reload = isolation?.reload;
  const [candidate, choose] = useState<Choice>();
  useEffect(() => reload?.(true), [reload]);
  if (!isolation) return null;
  const status = isolation.status;
  if (!status)
    return (
      <ActionCard
        variant="panel"
        title={t("permissions.wsl.title")}
        description={t(
          isolation.failed ? "permissions.wsl.loadFailed" : "permissions.wsl.checking",
        )}
        primary={
          isolation.failed
            ? {
                label: t("permissions.wsl.checkAgain"),
                onClick: () => isolation.reload(true),
              }
            : undefined
        }
      />
    );
  const unsupported = isUnsupported(status);
  const enableable = canAttemptEnable(status);
  const showCurrentDistribution = status.available || !!status.selection;
  const choiceLabel = (choice: Choice | undefined) =>
    !choice
      ? t("permissions.wsl.none")
      : choice.kind === "managed"
        ? t("permissions.wsl.managed")
        : choice.name;

  const headerEnd = status.active ? (
    <Chip tone="ok">{t("permissions.wsl.active")}</Chip>
  ) : status.reboot ? (
    <Chip tone="warn">{t("permissions.wsl.restartChip")}</Chip>
  ) : unsupported ? (
    <Chip tone="warn">{t("permissions.wsl.unsupported")}</Chip>
  ) : undefined;

  const primaryAction = enableable
    ? {
        label: t("permissions.wsl.enable"),
        disabled: isolation.busy,
        onClick: () => void isolation.run({ action: "enable", confirm: true }),
      }
    : status.available && !status.reboot && !status.selection && status.download && !candidate
      ? {
          label: t("permissions.wsl.consent"),
          disabled: isolation.busy,
          onClick: () => choose(managed),
        }
      : {
          label: t("permissions.wsl.checkAgain"),
          disabled: isolation.busy,
          onClick: () => isolation.reload(true),
        };

  const alternateAction = status.selection
    ? {
        label: t("permissions.wsl.disable"),
        disabled: isolation.busy,
        onClick: () =>
          void isolation.run({ action: "disable", confirm: true }).then((value) => {
            if (value && !value.problem) choose(undefined);
          }),
      }
    : enableable ||
        (status.available && !status.reboot && !status.selection && status.download && !candidate)
      ? {
          label: t("permissions.wsl.checkAgain"),
          disabled: isolation.busy,
          onClick: () => isolation.reload(true),
        }
      : undefined;

  const helpUrl = canEnable(status) ? WSL_INSTALL_HELP_URL : WSL_TROUBLESHOOT_URL;

  return (
    <section className={styles.settings} data-wsl-settings>
      <ActionCard
        variant="panel"
        title={t("permissions.wsl.title")}
        icon={<Icon name="shield" size={18} />}
        headerEnd={headerEnd}
        description={t(
          status.active
            ? "permissions.wsl.summary"
            : status.reboot
              ? "permissions.wsl.restart"
              : "permissions.wsl.inactive",
        )}
        primary={primaryAction}
        alternate={alternateAction}
      >
        <div className={styles.cardBody}>
          {status.reboot && <p>{t("permissions.wsl.restartNote")}</p>}
          {!status.reboot && status.reason && (
            <p>
              {status.reason === "wsl_unavailable"
                ? t("permissions.wsl.unavailableObserved")
                : t(`permissions.wsl.reason.${status.reason}`)}
            </p>
          )}
          {!status.reboot && !status.available && !status.reason && (
            <p>{t("permissions.wsl.unavailableObserved")}</p>
          )}
          {status.reason === "wsl_virtualization_unavailable" && (
            <p className={styles.secondaryNote}>{t("permissions.wsl.virtualizationHelp")}</p>
          )}
          {enableable && <p className={styles.secondaryNote}>{t("permissions.wsl.enableNote")}</p>}
          {(unsupported || enableable) && (
            <div className={styles.helpRow}>
              <Button variant="ghost" className={styles.helpLink} onClick={() => openHelp(helpUrl)}>
                {t("permissions.wsl.helpLink")}
              </Button>
            </div>
          )}
          {status.active && <p className={styles.secondaryNote}>{t("permissions.wsl.native")}</p>}
          {showCurrentDistribution && (
            <dl className={styles.current}>
              <dt>{t("permissions.wsl.current")}</dt>
              <dd>
                <OneLineText>{choiceLabel(status.selection)}</OneLineText>
              </dd>
            </dl>
          )}
          {status.available && !status.reboot && (
            <AppSelect
              label={t("permissions.wsl.choose")}
              placeholder={t("permissions.wsl.choosePlaceholder")}
              value={
                candidate?.kind === "managed"
                  ? managedValue
                  : candidate
                    ? `existing:${candidate.name}`
                    : ""
              }
              disabled={isolation.busy}
              options={[
                {
                  value: managedValue,
                  label: t("permissions.wsl.managed"),
                  disabled: !status.download,
                },
                ...status.distributions.map((distro) => ({
                  value: `existing:${distro.name}`,
                  label:
                    distro.version === 1
                      ? t("permissions.wsl.wsl1", { name: distro.name })
                      : distro.name,
                  disabled: distro.version === 1,
                })),
              ]}
              change={(value) => {
                if (value === managedValue) choose(managed);
                else {
                  const distro = status.distributions.find(
                    (entry) => entry.version === 2 && value === `existing:${entry.name}`,
                  );
                  if (distro) choose({ kind: "existing", name: distro.name });
                }
              }}
            />
          )}
          {!candidate && <SetupProblem isolation={isolation} />}
          {status.problem === "wsl_checks_failed" &&
            status.download &&
            candidate?.kind !== "managed" && (
              <Button variant="ghost" disabled={isolation.busy} onClick={() => choose(managed)}>
                {t("permissions.wsl.useManaged")}
              </Button>
            )}
        </div>
      </ActionCard>
      {candidate && status.available && !status.reboot && (
        <ConsentCard
          isolation={isolation}
          choice={candidate}
          cancel={() => choose(undefined)}
          done={() => choose(undefined)}
        />
      )}
    </section>
  );
}
