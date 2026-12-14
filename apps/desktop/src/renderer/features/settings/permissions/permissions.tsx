// Arrange the global permissions and command environment settings.
import { isolationReasonText } from "@pibot/client-core";
import { PasswordSettings, useCredentialList } from "@pibot/credentials/ui";
import {
  type Category,
  DEFAULT_PERMISSION_LEVELS,
  type Level,
  type MethodResults,
  type SandboxCommandMode,
} from "@pibot/protocol";
import {
  hostPlatform,
  layoutStyles,
  SettingsBack,
  SettingsLine,
  SettingsLinkRow,
  SettingsPage,
  SettingsSection,
  type SettingsTarget,
  useRpc,
  useSettings,
  useT,
} from "@pibot/renderer-kit";
import { ActionCard, Button, Chip, Icon, OneLineText, SegmentedControl, Switch } from "@pibot/ui";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWslIsolation } from "../../wsl-isolation/use-wsl-isolation.tsx";
import { WslSettingsCard } from "../../wsl-isolation/WslCards.tsx";
import { CommandProtectionCard } from "./CommandProtectionCard.tsx";
import { DockerPermissions } from "./docker-permissions.tsx";
import { AllowedDomains, CommandNetworkRows } from "./network-permissions.tsx";
import { PathPermissions } from "./path-permissions.tsx";
import { LevelRow } from "./permission-operations.tsx";
import permissionStyles from "./permissions.module.css";
import { SandboxOutsideCommandsRow, StrictSandboxRow } from "./sandbox-escape.tsx";
import { SandboxRemembered } from "./sandbox-remembered.tsx";
import { SshHosts } from "./ssh-hosts.tsx";
import { UnisolatedYoloRow } from "./unisolated-yolo.tsx";
import { usePermissions } from "./use-permissions.ts";

const groups = [
  [
    "permissions-local",
    "settings.permissions.local",
    "folder",
    "blue",
    ["run_command", "read_file", "list_dir", "write_file"],
  ],
  ["permissions-network", "permissions.network", "globe", "green", ["web"]],
  [
    "permissions-computer",
    "permissions.category.computer",
    "hand",
    "pink",
    ["computer", "phone_control"],
  ],
  [
    "permissions-connections",
    "permissions.connectionsAndSending",
    "plug",
    "violet",
    ["connector", "send_out", "read_ai_config", "read_messages"],
  ],
  [
    "permissions-bots",
    "settings.permissions.bots",
    "bot",
    "teal",
    ["agent_delegation", "bot_contact"],
  ],
] as const;
const levels = ["always", "ask", "never"] as const;
const tones = { always: "ok", ask: "warn", never: "danger" } as const;

/** Global defaults remain separate from each Bot's overrides and routine preauthorizations. */
export function PermissionsSettings({
  target,
  onIssuesChange,
}: {
  target?: SettingsTarget;
  onIssuesChange?(count: number): void;
}) {
  const { t, language } = useSettings();
  const settings = usePermissions();
  const externalLanguagePackActive = language !== "zh" && language !== "en";
  const lockNotice = externalLanguagePackActive ? (
    <p role="note" className={permissionStyles.languageLockNotice}>
      <Icon name="shield" size={14} />
      <span>{t("languagePacks.lockNotice")}</span>
    </p>
  ) : null;
  const [sub, setSub] = useState(target);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const platform = hostPlatform();
  const wsl = useWslIsolation();
  const wslActive = wsl?.status?.active === true;
  const nativeSandboxActive = wsl?.status?.nativeSandbox?.active === true;
  const windowsSandboxed = wslActive || nativeSandboxActive;
  const root = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each page switch starts at the top.
  useLayoutEffect(() => {
    const scroller = root.current?.closest<HTMLElement>("[data-settings-scroll]");
    if (scroller) scroller.scrollTop = 0;
  }, [sub]);
  const data = settings.data;
  const unavailable = data?.isolation.available === false;
  const windowsNative = platform === "win32" && unavailable && !windowsSandboxed;
  useEffect(() => {
    onIssuesChange?.(Number(settings.error) + Number(unavailable && !windowsSandboxed));
  }, [onIssuesChange, settings.error, unavailable, windowsSandboxed]);
  const disabled = !settings.connected || settings.busy || settings.refreshing || settings.error;
  const change = (category: Category, value: Level) =>
    void settings.save({ levels: { [category]: value } });
  const status = (
    <>
      {settings.error && (
        <p role="alert" className={layoutStyles.alert}>
          {t("permissions.error")}{" "}
          <Button
            variant="ghost"
            disabled={settings.busy || settings.refreshing}
            onClick={() => void settings.refresh()}
          >
            {t("common.retry")}
          </Button>
        </p>
      )}
      {!data && !settings.error && <p role="status">{t("common.loading")}</p>}
    </>
  );
  const subPage = (title: string, body: ReactNode, lead?: ReactNode) => (
    <div ref={root} className={layoutStyles.page} data-settings-subpage tabIndex={-1}>
      <SettingsBack label={t("settings.permissions")} onClick={() => setSub(undefined)} />
      <h2 className={layoutStyles.subTitle}>{title}</h2>
      {lead && <p className={layoutStyles.lead}>{lead}</p>}
      {lockNotice}
      {body}
    </div>
  );
  if (sub === "permissions-remembered")
    return subPage(
      t("settings.permissions.sandboxRemembered"),
      <SandboxRemembered disabled={disabled} />,
    );
  if (sub === "direct-runs")
    return subPage(
      t("permissions.sandboxOutsideCommands"),
      <SandboxOutsideCommandsRow disabled={disabled} initiallyOpen />,
    );
  if (sub === "passwords")
    return subPage(
      t("credentials.title"),
      <PasswordSettings focus={target === "passwords"} embedded />,
      t("credentials.intro"),
    );
  if (sub === "permissions-ssh")
    return subPage(
      t("ssh.title"),
      <>
        {status}
        {data && (
          <div className={layoutStyles.card}>
            <SshHosts data={data} disabled={disabled} save={settings.save} />
          </div>
        )}
      </>,
    );
  if (sub === "permissions-sites")
    return subPage(
      t("permissions.domains"),
      <>
        {status}
        {data && (
          <div className={layoutStyles.card}>
            <AllowedDomains
              data={{ ...data, network: data.overrides?.network ?? data.network }}
              disabled={disabled}
              save={settings.save}
            />
          </div>
        )}
      </>,
      t(windowsNative ? "permissions.domainsNoteWindows" : "permissions.domainsNote"),
    );
  const current = groups.find(([id]) => id === sub);
  if (current) {
    const [id, label, , , categories] = current;
    return subPage(
      t(label),
      <>
        {status}
        {data && (
          <SettingsSection>
            {categories.map((category) => (
              <LevelRow
                key={category}
                category={category}
                levels={data.levels}
                disabled={disabled}
                info
                unisolated={category === "run_command" && windowsNative}
                showIsolationBadge={!wslActive}
                note={
                  category === "run_command"
                    ? windowsNative
                      ? t(
                          wslActive
                            ? "permissions.wsl.native"
                            : "permissions.note.run_command.windows",
                        )
                      : data.isolation.available
                        ? t("permissions.isolationOn")
                        : isolationReasonText(data.isolation.reason, t)
                    : undefined
                }
                change={change}
              />
            ))}
            {id === "permissions-local" && (!windowsNative || wslActive) && (
              <SandboxCommandModeBlock
                value={data.sandboxCommandMode ?? "allow"}
                disabled={disabled}
                onChange={(value) => void settings.save({ sandboxCommandMode: value })}
              />
            )}
            {id === "permissions-network" && (
              <CommandNetworkRows
                data={{ ...data, network: data.overrides?.network ?? data.network }}
                disabled={disabled}
                save={settings.save}
                openDomains={() => setSub("permissions-sites")}
              />
            )}
          </SettingsSection>
        )}
      </>,
    );
  }
  if (sub === "permissions-advanced") {
    const enabledHosts = Object.values(data?.sshHosts ?? {}).filter((host) => host.enabled).length;
    return subPage(
      t("permissions.advanced"),
      <>
        {status}
        {data && (
          <>
            <SettingsSection>
              {windowsNative ? (
                <UnisolatedYoloRow disabled={disabled} />
              ) : (
                <>
                  <StrictSandboxRow disabled={disabled} />
                  <SandboxOutsideCommandsRow disabled={disabled} />
                </>
              )}
              <PathPermissions data={data} disabled={disabled} save={settings.save} />
            </SettingsSection>
            <SettingsSection title={t("settings.permissions.highPrivilege")}>
              <DockerPermissions data={data} disabled={disabled} save={settings.save} />
              <SettingsLinkRow
                icon="server"
                tone="violet"
                label={t("ssh.title")}
                note={t("ssh.summary", { count: enabledHosts })}
                onClick={() => setSub("permissions-ssh")}
              />
            </SettingsSection>
          </>
        )}
      </>,
      t(windowsNative ? "permissions.advancedSummary" : "permissions.advancedSandbox"),
    );
  }
  const summaries = groups.flatMap(([, , , , categories]): readonly Category[] => categories);
  return (
    <div ref={root}>
      <SettingsPage>
        {lockNotice}
        {status}
        {data && settings.global && (
          <>
            {platform === "win32" ? (
              <WslSettingsCard />
            ) : (
              <ActionCard
                variant="panel"
                icon={<Icon name="shield" size={18} />}
                title={t(
                  unavailable
                    ? "settings.permissions.isolationMissing"
                    : "settings.permissions.isolated",
                )}
                description={
                  unavailable
                    ? isolationReasonText(data.isolation.reason, t)
                    : t("settings.permissions.isolationDetails")
                }
                headerEnd={
                  data.isolation.available ? (
                    <Chip tone="ok">{t("settings.permissions.isolationStatus")}</Chip>
                  ) : undefined
                }
              />
            )}
            {platform === "linux" && unavailable && data.isolation.reason && (
              <CommandProtectionCard
                reason={data.isolation.reason}
                refreshed={(result) => {
                  if (result.available) void settings.refresh();
                }}
              />
            )}
            {(!windowsNative || windowsSandboxed) && (
              <SettingsSection>
                <SandboxCommandModeBlock
                  value={data.sandboxCommandMode ?? "allow"}
                  disabled={disabled}
                  onChange={(value) => void settings.save({ sandboxCommandMode: value })}
                />
              </SettingsSection>
            )}
            <WeeklyApprovalStats onSelectGroup={(groupId) => setSub(groupId)} />
            <SettingsSection>
              <div className={permissionStyles.globalSummaries}>
                <div className={permissionStyles.summaryLevels}>
                  {levels.map((level) => {
                    const current = summaries.filter(
                      (category) =>
                        data.levels[category] === level &&
                        (!onlyChanged ||
                          data.levels[category] !== DEFAULT_PERMISSION_LEVELS[category]),
                    );
                    const names = current
                      .map((category) =>
                        t(
                          wslActive && category === "run_command"
                            ? "permissions.wsl.nativeCommandSummary"
                            : `permissions.category.${category}`,
                        ),
                      )
                      .join(" · ");
                    return (
                      <div key={level}>
                        <Chip tone={tones[level]}>
                          {t(`settings.permissions.summary.${level}`)}
                        </Chip>
                        <OneLineText>{names || t("settings.permissions.empty")}</OneLineText>
                      </div>
                    );
                  })}
                </div>
                <div className={permissionStyles.onlyChangedToggle}>
                  <span>{t("settings.permissions.onlyChanged")}</span>
                  <Switch
                    checked={onlyChanged}
                    onCheckedChange={setOnlyChanged}
                    label={t("settings.permissions.onlyChanged")}
                  />
                </div>
              </div>
            </SettingsSection>
            <SettingsSection title={t("settings.permissions.categories")}>
              {groups.map(([id, label, icon, tone, categories]) => (
                <SettingsLinkRow
                  key={id}
                  icon={icon}
                  tone={tone}
                  label={t(label)}
                  note={categories
                    .map((category) => t(`permissions.category.${category}`))
                    .join(" · ")}
                  onClick={() => setSub(id)}
                />
              ))}
            </SettingsSection>
            <SettingsSection>
              <SavedAccountsRow open={() => setSub("passwords")} />
              {!windowsNative && (
                <SandboxRemembered
                  disabled={disabled}
                  open={() => setSub("permissions-remembered")}
                />
              )}
              <SettingsLinkRow
                icon="shield"
                tone="orange"
                label={t("permissions.advanced")}
                note={t("settings.permissions.highPrivilege")}
                onClick={() => setSub("permissions-advanced")}
              />
            </SettingsSection>
          </>
        )}
      </SettingsPage>
    </div>
  );
}

/** One line for the saved accounts; the count is the first page the list already reads. */
function SavedAccountsRow({ open }: { open(): void }) {
  const t = useT();
  const list = useCredentialList();
  const count = list.error ? undefined : `${list.items.length}${list.hasMore ? "+" : ""}`;
  return (
    <>
      <SettingsLinkRow
        icon="user"
        tone="blue"
        label={
          count && !list.loading ? `${t("credentials.title")} · ${count}` : t("credentials.title")
        }
        note={t("credentials.summary")}
        onClick={open}
      />
      {list.error && <SettingsLine tone="danger">{t("credentials.loadError")}</SettingsLine>}
    </>
  );
}

const sandboxCommandModes: readonly SandboxCommandMode[] = ["allow", "readonly_and_build", "ask"];

function SandboxCommandModeBlock({
  value,
  disabled,
  onChange,
}: {
  value: SandboxCommandMode;
  disabled: boolean;
  onChange(value: SandboxCommandMode): void;
}) {
  const t = useT();
  return (
    <div className={permissionStyles.sandboxModeBlock}>
      <div className={permissionStyles.sandboxModeHead}>
        <span className={permissionStyles.sandboxModeTitle}>
          <Icon name="terminal" size={15} />
          <span>{t("permissions.sandboxCommands")}</span>
        </span>
        <p className={permissionStyles.note}>{t("permissions.sandboxCommands.note")}</p>
      </div>
      <div className={permissionStyles.sandboxModeControl}>
        <SegmentedControl<SandboxCommandMode>
          label={t("permissions.sandboxCommands")}
          value={value}
          disabled={disabled}
          options={sandboxCommandModes.map((mode) => ({
            value: mode,
            label: t(`permissions.sandboxCommands.${mode}`),
          }))}
          onValueChange={onChange}
        />
      </div>
      <details className={permissionStyles.disclosure}>
        <summary>{t("permissions.sandboxCommands.learnMore")}</summary>
        <p>{t("permissions.sandboxCommands.riskDetails")}</p>
      </details>
    </div>
  );
}

type PermissionStats = MethodResults["permissions.stats"];

function groupForCategory(category: Category | null): SettingsTarget | undefined {
  if (!category) return undefined;
  return groups.find(([, , , , categories]) =>
    (categories as readonly Category[]).includes(category),
  )?.[0];
}

function WeeklyApprovalStats({ onSelectGroup }: { onSelectGroup(target: SettingsTarget): void }) {
  const { peer } = useRpc();
  const t = useT();
  const [stats, setStats] = useState<PermissionStats>();
  useEffect(() => {
    if (!peer) return;
    const controller = new AbortController();
    void peer.call("permissions.stats", { days: 7 }, { signal: controller.signal }).then(
      (result) => {
        if (!controller.signal.aborted) setStats(result);
      },
      () => {
        // Weekly stats are an optional local summary; older peers or transient errors simply omit it.
      },
    );
    return () => controller.abort();
  }, [peer]);
  if (!stats || stats.totalAsked <= 0) return null;
  const targetGroup = groupForCategory(stats.topCategory);
  return (
    <SettingsSection>
      <div className={permissionStyles.weeklyStats}>
        <span>
          {stats.topCategory
            ? t(
                stats.totalAsked === 1 ? "permissions.weeklyStats.one" : "permissions.weeklyStats",
                {
                  count: stats.totalAsked,
                  category: t(`permissions.category.${stats.topCategory}`),
                },
              )
            : t(
                stats.totalAsked === 1
                  ? "permissions.weeklyStatsSimple.one"
                  : "permissions.weeklyStatsSimple",
                { count: stats.totalAsked },
              )}
        </span>
        {targetGroup && (
          <Button variant="ghost" onClick={() => onSelectGroup(targetGroup)}>
            {t("permissions.weeklyStatsGo")}
          </Button>
        )}
      </div>
    </SettingsSection>
  );
}
