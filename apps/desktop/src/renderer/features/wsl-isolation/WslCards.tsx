import type { WslStatus } from "@pibot/protocol";
import { AppSelect, useNavigation, useSettings, useT } from "@pibot/renderer-kit";
import { ActionCard, Button, Chip, Icon, OneLineText } from "@pibot/ui";
import { useEffect, useState } from "react";
import { useWslIsolation } from "./use-wsl-isolation.tsx";
import styles from "./wsl-isolation.module.css";

type Choice = NonNullable<WslStatus["selection"]>;
type Isolation = NonNullable<ReturnType<typeof useWslIsolation>>;
const managedValue = "managed";
const managed: Choice = { kind: "managed" };

function canEnable(status: WslStatus) {
  return (
    !status.reboot &&
    (status.reason === "wsl_feature_disabled" || status.reason === "wsl_kernel_missing")
  );
}

function SetupProblem({ isolation }: { isolation: Isolation }) {
  const t = useT();
  const status = isolation.status;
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
      <p>{t("permissions.wsl.inactive")}</p>
      <p>{t("permissions.wsl.fewerConfirmations")}</p>
      <SetupProblem isolation={isolation} />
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
      <p>{t("permissions.wsl.summary")}</p>
      <p>{t("permissions.wsl.fewerConfirmations")}</p>
      <p>{t(first ? "permissions.wsl.turnOffWhere" : "permissions.wsl.verifyNote")}</p>
      <SetupProblem isolation={isolation} />
    </ActionCard>
  );
}

function RestartCard() {
  const t = useT();
  return (
    <ActionCard
      title={t("permissions.wsl.restart")}
      description={t("permissions.wsl.restartNote")}
      variant="compact"
      icon={<Icon name="refresh" size={16} />}
      tone="decision"
    />
  );
}

export function WslChatNotice() {
  const t = useT();
  const { openSettings } = useNavigation();
  const isolation = useWslIsolation();
  const status = isolation?.status;
  if (!isolation || !status || status.active) return null;
  return (
    <section className={styles.notice} data-wsl-chat>
      {status.reboot ? (
        <RestartCard />
      ) : canEnable(status) && !status.dismissed ? (
        <EnableCard isolation={isolation} dismiss={status.offer} />
      ) : status.offer && status.available && status.download ? (
        <ConsentCard
          isolation={isolation}
          choice={managed}
          first
          cancel={() => void isolation.run({ action: "dismiss", confirm: true })}
        />
      ) : (
        <ActionCard
          variant="compact"
          title={t("permissions.wsl.inactive")}
          description={status.reason ? t(`permissions.wsl.reason.${status.reason}`) : undefined}
          tone="decision"
          icon={<Icon name="warning" size={16} />}
          primary={{
            label: t("permissions.wsl.settings"),
            onClick: () => openSettings("permissions"),
          }}
          alternate={
            status.offer
              ? {
                  label: t("permissions.wsl.nativeContinue"),
                  disabled: isolation.busy,
                  onClick: () => void isolation.run({ action: "dismiss", confirm: true }),
                }
              : undefined
          }
        >
          <p>{t("permissions.wsl.fewerConfirmations")}</p>
          <SetupProblem isolation={isolation} />
        </ActionCard>
      )}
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
  const choiceLabel = (choice: Choice | undefined) =>
    !choice
      ? t("permissions.wsl.none")
      : choice.kind === "managed"
        ? t("permissions.wsl.managed")
        : choice.name;
  return (
    <section className={styles.settings} data-wsl-settings>
      <ActionCard
        variant="panel"
        title={t("permissions.wsl.title")}
        icon={<Icon name="shield" size={18} />}
        headerEnd={status.active ? <Chip tone="ok">{t("permissions.wsl.active")}</Chip> : undefined}
        description={t(status.active ? "permissions.wsl.summary" : "permissions.wsl.inactive")}
        primary={{
          label: t("permissions.wsl.checkAgain"),
          disabled: isolation.busy,
          onClick: () => isolation.reload(true),
        }}
        alternate={
          status.selection
            ? {
                label: t("permissions.wsl.disable"),
                disabled: isolation.busy,
                onClick: () =>
                  void isolation.run({ action: "disable", confirm: true }).then((value) => {
                    if (value && !value.problem) choose(undefined);
                  }),
              }
            : undefined
        }
      >
        {status.reason && <p>{t(`permissions.wsl.reason.${status.reason}`)}</p>}
        {!status.active && <p>{t("permissions.wsl.fewerConfirmations")}</p>}
        {status.active && <p>{t("permissions.wsl.native")}</p>}
        <dl className={styles.current}>
          <dt>{t("permissions.wsl.current")}</dt>
          <dd>
            <OneLineText>{choiceLabel(status.selection)}</OneLineText>
          </dd>
        </dl>
        {status.available && !status.reboot && (
          <AppSelect
            label={t("permissions.wsl.choose")}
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
        {!candidate && !canEnable(status) && <SetupProblem isolation={isolation} />}
        {status.problem === "wsl_checks_failed" &&
          status.download &&
          candidate?.kind !== "managed" && (
            <Button variant="ghost" disabled={isolation.busy} onClick={() => choose(managed)}>
              {t("permissions.wsl.useManaged")}
            </Button>
          )}
      </ActionCard>
      {status.reboot && <RestartCard />}
      {canEnable(status) && <EnableCard isolation={isolation} />}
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
