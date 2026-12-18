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

function progressMessage(
  progress: WslStatus["progress"],
  t: ReturnType<typeof useT>,
  fallbackKey:
    | "permissions.wsl.working"
    | "permissions.wsl.nativeWorking" = "permissions.wsl.working",
) {
  if (!progress) return t(fallbackKey);
  if (progress.phase === "downloading") {
    const percent = progress.percent ?? 0;
    return progress.mirror
      ? t("permissions.wsl.progress.downloadingMirror", { mirror: progress.mirror, percent })
      : t("permissions.wsl.progress.downloading", { percent });
  }
  return t(`permissions.wsl.progress.${progress.phase}`);
}

function SetupProblem({ isolation }: { isolation: Isolation }) {
  const t = useT();
  const status = isolation.status;
  if (!isolation.busy && !isolation.failed && !status?.problem && !status?.failedChecks.length)
    return null;
  return (
    <>
      {isolation.busy && (
        <div className={styles.helpRow}>
          <p role="status">{progressMessage(status?.progress, t)}</p>
          {status?.busy && (
            <Button variant="ghost" onClick={() => void isolation.cancel()}>
              {t("permissions.wsl.cancelJob")}
            </Button>
          )}
        </div>
      )}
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
  const native = status?.nativeSandbox;
  const statusKey = status
    ? `${status.available}:${status.reboot}:${status.reason ?? ""}:${status.problem ?? ""}:${native?.active ?? false}:${native?.dismissed ?? false}:${native?.problem ?? ""}`
    : "";
  const [dismissedKey, setDismissedKey] = useState<string>();
  if (!isolation || !status || status.active || native?.active) return null;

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
    ? progressMessage(status.progress, t)
    : isolation.failed
      ? t("permissions.wsl.requestFailed")
      : status.problem
        ? t(`permissions.wsl.reason.${status.problem}`)
        : undefined;
  const canOfferNative =
    !status.available &&
    !canEnable(status) &&
    !status.reboot &&
    native?.supported === true &&
    !native.active &&
    !native.dismissed &&
    native.problem !== "win_sandbox_no_admin" &&
    native.problem !== "win_sandbox_seclogon_disabled";
  const primary = canEnable(status)
    ? {
        label: t("permissions.wsl.enable"),
        onClick: () => void isolation.run({ action: "enable", confirm: true }),
      }
    : canOfferNative
      ? {
          label: t(
            native?.needsReinstall
              ? "permissions.wsl.nativeReinstall"
              : "permissions.wsl.nativeEnable",
          ),
          onClick: () => void isolation.run({ action: "installNative", confirm: true }),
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
  const status = isolation?.status;
  useEffect(() => reload?.(true), [reload]);
  useEffect(() => {
    if (status?.active && !status.busy && !status.problem) choose(undefined);
  }, [status?.active, status?.busy, status?.problem]);
  if (!isolation) return null;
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
  const native = status.nativeSandbox;
  const showCurrentDistribution = status.available || !!status.selection;
  const helpUrl = canEnable(status) ? WSL_INSTALL_HELP_URL : WSL_TROUBLESHOOT_URL;

  // When WSL cannot be enabled on this Windows machine (for example, hardware or nested
  // virtualization is unavailable), surface either the Windows native sandbox fallback or the
  // plain-language no-sandbox state inside this existing Permissions card (no new nav entry).
  if (!status.active && !status.available && !status.reboot && !canEnable(status) && unsupported) {
    const nativeActive = native?.active === true;
    const nativeNeedsReinstall = !nativeActive && native?.needsReinstall === true;
    const nativeBlockedPermanently =
      !native?.supported ||
      native.problem === "win_sandbox_no_admin" ||
      native.problem === "win_sandbox_seclogon_disabled" ||
      native.reason === "win_sandbox_seclogon_disabled" ||
      native.reason === "win_sandbox_binary_missing" ||
      native.reason === "win_sandbox_runtime_missing";
    const nativeCanOffer = !nativeActive && !nativeBlockedPermanently && !native?.dismissed;
    const nativeIssue =
      native?.problem ??
      (native?.reason &&
      native.reason !== "win_sandbox_not_installed" &&
      native.reason !== "win_sandbox_platform_unsupported"
        ? native.reason
        : undefined);
    const nativeErrorKey = nativeIssue
      ? (`permissions.wsl.nativeReason.${nativeIssue}` as const)
      : undefined;

    if (nativeActive) {
      return (
        <section className={styles.settings} data-wsl-settings data-win-native-sandbox="active">
          <ActionCard
            variant="panel"
            title={t("permissions.wsl.title")}
            icon={<Icon name="shield" size={18} />}
            headerEnd={<Chip tone="ok">{t("permissions.wsl.nativeActive")}</Chip>}
            description={t("permissions.wsl.nativeSummary")}
            primary={{
              label: t("permissions.wsl.checkAgain"),
              disabled: isolation.busy || isolation.checking,
              onClick: () => isolation.reload(true),
            }}
            alternate={{
              label: t("permissions.wsl.nativeDisable"),
              disabled: isolation.busy,
              onClick: () => void isolation.run({ action: "uninstallNative", confirm: true }),
            }}
          >
            <div className={styles.cardBody}>
              <p className={styles.secondaryNote}>{t("permissions.wsl.nativeDisableNote")}</p>
              {isolation.busy && (
                <div className={styles.helpRow}>
                  <p role="status">
                    {progressMessage(status.progress, t, "permissions.wsl.nativeWorking")}
                  </p>
                  {status.busy && (
                    <Button variant="ghost" onClick={() => void isolation.cancel()}>
                      {t("permissions.wsl.cancelJob")}
                    </Button>
                  )}
                </div>
              )}
              {nativeErrorKey && (
                <p role="alert" className={styles.nativeProblem}>
                  {t(nativeErrorKey)}
                </p>
              )}
              <details className={styles.details}>
                <summary>{t("permissions.wsl.whyTitle")}</summary>
                <p>{t("permissions.wsl.reason.wsl_virtualization_unavailable")}</p>
                <p>{t("permissions.wsl.virtualizationHelp")}</p>
                <div className={styles.helpRow}>
                  <Button
                    variant="ghost"
                    className={styles.helpLink}
                    onClick={() => openHelp(helpUrl)}
                  >
                    {t("permissions.wsl.helpLink")}
                  </Button>
                </div>
              </details>
            </div>
          </ActionCard>
        </section>
      );
    }

    if (nativeNeedsReinstall || nativeCanOffer) {
      return (
        <section className={styles.settings} data-wsl-settings data-win-native-sandbox="offer">
          <ActionCard
            variant="panel"
            title={t("permissions.wsl.nativeOfferTitle")}
            icon={<Icon name="shield" size={18} />}
            description={t(
              nativeNeedsReinstall
                ? "permissions.wsl.nativeReinstallNote"
                : "permissions.wsl.nativeOfferBody",
            )}
            primary={{
              label: t(
                nativeNeedsReinstall
                  ? "permissions.wsl.nativeReinstall"
                  : "permissions.wsl.nativeEnable",
              ),
              disabled: isolation.busy,
              onClick: () => void isolation.run({ action: "installNative", confirm: true }),
            }}
            alternate={{
              label: t(
                nativeNeedsReinstall
                  ? "permissions.wsl.nativeDisable"
                  : "permissions.wsl.nativeSkip",
              ),
              disabled: isolation.busy,
              onClick: () =>
                void isolation.run({
                  action: nativeNeedsReinstall ? "uninstallNative" : "dismissNative",
                  confirm: true,
                }),
            }}
          >
            <div className={styles.cardBody}>
              {isolation.busy && (
                <div className={styles.helpRow}>
                  <p role="status">
                    {progressMessage(status.progress, t, "permissions.wsl.nativeWorking")}
                  </p>
                  {status.busy && (
                    <Button variant="ghost" onClick={() => void isolation.cancel()}>
                      {t("permissions.wsl.cancelJob")}
                    </Button>
                  )}
                </div>
              )}
              {isolation.failed && (
                <p role="alert" className={styles.nativeProblem}>
                  {t("permissions.wsl.requestFailed")}
                </p>
              )}
              {nativeErrorKey && (
                <p role="alert" className={styles.nativeProblem}>
                  {t(nativeErrorKey)}
                </p>
              )}
              <details className={styles.details}>
                <summary>{t("permissions.wsl.nativeOfferAdvancedTitle")}</summary>
                <p>{t("permissions.wsl.nativeOfferAdvancedBody")}</p>
              </details>
              <details className={styles.details}>
                <summary>{t("permissions.wsl.whyTitle")}</summary>
                <p>{t("permissions.wsl.reason.wsl_virtualization_unavailable")}</p>
                <p>{t("permissions.wsl.virtualizationHelp")}</p>
                <div className={styles.helpRow}>
                  <Button
                    variant="ghost"
                    className={styles.helpLink}
                    onClick={() => openHelp(helpUrl)}
                  >
                    {t("permissions.wsl.helpLink")}
                  </Button>
                </div>
              </details>
            </div>
          </ActionCard>
        </section>
      );
    }

    // Plain no-sandbox state: neither WSL nor Windows native sandbox is usable (no admin,
    // seclogon disabled, missing helper, or user skipped). Always give clear ways forward.
    return (
      <section className={styles.settings} data-wsl-settings data-win-native-sandbox="none">
        <ActionCard
          variant="panel"
          title={t("permissions.wsl.noSandboxTitle")}
          icon={<Icon name="shield" size={18} />}
          headerEnd={<Chip tone="warn">{t("permissions.wsl.noSandboxChip")}</Chip>}
          description={t("permissions.wsl.noSandboxLead")}
          primary={{
            label: t("permissions.wsl.checkAgain"),
            disabled: isolation.busy || isolation.checking,
            onClick: () => isolation.reload(true),
          }}
          alternate={
            native?.supported && !nativeBlockedPermanently
              ? {
                  label: t("permissions.wsl.tryNativeAgain"),
                  disabled: isolation.busy,
                  onClick: () => void isolation.run({ action: "installNative", confirm: true }),
                }
              : undefined
          }
        >
          <div className={styles.cardBody}>
            {isolation.busy && (
              <div className={styles.helpRow}>
                <p role="status">
                  {progressMessage(status.progress, t, "permissions.wsl.nativeWorking")}
                </p>
                {status.busy && (
                  <Button variant="ghost" onClick={() => void isolation.cancel()}>
                    {t("permissions.wsl.cancelJob")}
                  </Button>
                )}
              </div>
            )}
            {nativeErrorKey && (
              <p role="alert" className={styles.nativeProblem}>
                {t(nativeErrorKey)}
              </p>
            )}
            <div className={styles.ways}>
              <p className={styles.waysTitle}>{t("permissions.wsl.noSandboxWaysTitle")}</p>
              <ul className={styles.waysList}>
                <li>{t("permissions.wsl.noSandboxWayTrust")}</li>
                <li>{t("permissions.wsl.noSandboxWayPreflight")}</li>
                <li>{t("permissions.wsl.noSandboxWayRepeat")}</li>
              </ul>
            </div>
            <details className={styles.details}>
              <summary>{t("permissions.wsl.whyTitle")}</summary>
              <p>{t("permissions.wsl.reason.wsl_virtualization_unavailable")}</p>
              <p>{t("permissions.wsl.virtualizationHelp")}</p>
              <div className={styles.helpRow}>
                <Button
                  variant="ghost"
                  className={styles.helpLink}
                  onClick={() => openHelp(helpUrl)}
                >
                  {t("permissions.wsl.helpLink")}
                </Button>
              </div>
            </details>
          </div>
        </ActionCard>
      </section>
    );
  }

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
          disabled: isolation.busy || isolation.checking,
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
          disabled: isolation.busy || isolation.checking,
          onClick: () => isolation.reload(true),
        }
      : undefined;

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
          {!status.active && !status.reboot && (status.available || enableable) && (
            <p>{t("permissions.wsl.fewerConfirmations")}</p>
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
              label={t(status.selection ? "permissions.wsl.choose" : "permissions.wsl.chooseFirst")}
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
