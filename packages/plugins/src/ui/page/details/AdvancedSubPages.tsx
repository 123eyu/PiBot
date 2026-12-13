import type {
  BuiltinApp,
  ConnectionToken,
  Connector,
  ConnectorDiagnostics,
  MethodResults,
} from "@pibot/plugins-contract/full";
import {
  CONNECTOR_STARTUP_MAX_SECONDS,
  ConnectorStartupWaitSchema,
} from "@pibot/plugins-contract/full";
import {
  hostPlatform,
  SettingsFold,
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, Chip, Icon, OneLineText, Switch } from "@pibot/ui";
import { useState } from "react";
import { ConnectorNetworkEditor } from "../ConnectorNetworkEditor.tsx";
import { ConnectorNetworkSummary } from "../ConnectorNetworkSummary.tsx";
import styles from "../connections/drawer.module.css";
import connectorStyles from "../connectors.module.css";

/** Pushed sub-page: 能连的网站 (declared sites, blocked sites, remote revoke, manual editor). */
export function NetworkSubPage({
  detail,
  connector,
  disabled,
  saveDomains,
  resolveSite,
}: {
  detail: MethodResults["connectors.get"];
  connector: Connector;
  disabled: boolean;
  saveDomains(domains: string[]): void;
  resolveSite(host: string, action: "allow" | "reset"): void;
}) {
  const { t } = useSettings();
  const mode = detail.networkMode;
  return (
    <div className={styles.drawer}>
      {mode && mode !== "none" ? (
        <ConnectorNetworkSummary
          mode={mode}
          declared={detail.declaredNetworkDomains ?? []}
          blockedRemoteSite={detail.blockedRemoteSite}
          blocked={detail.blockedNetworkSites ?? []}
          disabled={disabled}
          revokeRemote={detail.canEditNetworkDomains ? () => saveDomains([]) : undefined}
          resolve={resolveSite}
        />
      ) : (
        <SettingsSection title={t("connections.drawer.sitesRow")}>
          <SettingsLine>{t("connections.drawer.sitesNone")}</SettingsLine>
        </SettingsSection>
      )}
      {mode === "sandbox" && detail.canEditNetworkDomains && (
        <ConnectorNetworkEditor
          key={`${connector.id}:${connector.revision}`}
          domains={detail.networkDomains ?? []}
          editable={!!detail.canEditNetworkDomains}
          disabled={disabled}
          save={saveDomains}
        />
      )}
    </div>
  );
}

/** Pushed sub-page: 运行在哪 (2-sentence summary + "为什么" fold + sandbox switch if available). */
export function RuntimeSubPage({
  connector,
  detail,
  diagnostics,
  alwaysOutside,
  outsideNoticeText,
  disabled,
  setOutsideSandbox,
}: {
  connector: Connector;
  detail: MethodResults["connectors.get"];
  diagnostics?: ConnectorDiagnostics;
  alwaysOutside: boolean;
  outsideNoticeText: string;
  disabled: boolean;
  setOutsideSandbox(enabled: boolean): void;
}) {
  const { t } = useSettings();
  const windows = hostPlatform() === "win32";
  const localStdio = connector.kind === "mcp_stdio";
  const runsOutside = alwaysOutside || connector.outsideSandbox || (windows && localStdio);

  return (
    <div className={styles.drawer}>
      <SettingsSection title={t("connections.drawer.whereRuns")}>
        <SettingsRow
          icon={runsOutside ? "shield" : "lock"}
          tone={runsOutside ? "amber" : "green"}
          label={t(
            runsOutside
              ? "connections.drawer.whereRunsOutside"
              : localStdio
                ? "connections.drawer.whereRunsSandbox"
                : detail.connector.appId
                  ? "connections.drawer.whereRunsBuiltin"
                  : "connections.drawer.whereRunsRemote",
          )}
          note={
            alwaysOutside
              ? outsideNoticeText
              : t(
                  runsOutside
                    ? "connections.drawer.whereRunsSummaryOutside"
                    : "connections.drawer.whereRunsSummarySandbox",
                )
          }
        />
        {diagnostics?.outsideSandbox === "available" && (
          <SettingsRow
            icon="shield"
            tone="amber"
            label={t("connectors.outsideSandbox.switch")}
            note={
              connector.outsideSandbox
                ? t(
                    diagnostics.needsReconfirm
                      ? "connectors.outsideSandbox.reconfirm"
                      : "connectors.outsideSandbox.on",
                  )
                : diagnostics.suggestion
                  ? t(`connectors.outsideSandbox.suggest.${diagnostics.suggestion}`)
                  : undefined
            }
          >
            <Switch
              checked={connector.outsideSandbox}
              label={t("connectors.outsideSandbox.switch")}
              disabled={disabled}
              onCheckedChange={setOutsideSandbox}
            />
          </SettingsRow>
        )}
        {diagnostics?.needsReconfirm && (
          <div className={styles.stackedControl}>
            <div className={styles.inlineActions}>
              <Button
                variant="secondary"
                disabled={disabled}
                onClick={() => setOutsideSandbox(true)}
              >
                <OneLineText>{t("connectors.recovery.reconfirm")}</OneLineText>
              </Button>
            </div>
          </div>
        )}
        {windows && localStdio && !alwaysOutside && (
          <SettingsLine tone="warn" dot="warn">
            {t("connectors.windowsWarning")}
          </SettingsLine>
        )}
      </SettingsSection>
      <SettingsFold title={t("connections.drawer.whySandbox")} icon="info" tone="blue">
        <div className={styles.stackedControl}>
          <p className={styles.fieldNote}>{t("connectors.outsideSandbox.note")}</p>
        </div>
      </SettingsFold>
    </div>
  );
}

/** Pushed sub-page: 技术详情 (copyable diagnostics, startup timeout, failure facts & redacted log). */
export function TechDetailsSubPage({
  connector,
  detail,
  app,
  localApp,
  tokens,
  diagnostics,
  disabled,
  saveStartup,
}: {
  connector: Connector;
  detail: MethodResults["connectors.get"];
  app?: BuiltinApp;
  localApp: boolean;
  tokens: ConnectionToken[];
  diagnostics?: ConnectorDiagnostics;
  disabled: boolean;
  saveStartup(seconds: number | null): void;
}) {
  const { t, language } = useSettings();
  const [copied, setCopied] = useState(false);
  const lastFailure = diagnostics?.lastFailure;
  const runLabel = t(
    localApp
      ? "connections.drawer.run.builtin"
      : connector.kind === "mcp_stdio"
        ? detail.bundledNode
          ? "connections.drawer.run.node"
          : "connections.drawer.chip.local"
        : "connections.drawer.chip.remote",
  );
  const identityLabel = t(
    connector.identity === "user" ? "connectors.userIdentity" : "connectors.botIdentity",
  );
  const sep = language === "zh" ? "、" : ", ";
  const domains = detail.declaredNetworkDomains ?? app?.networkDomains ?? [];

  const copyPayload = () => {
    const lines = [
      `Connection: ${connector.name}`,
      `Kind: ${connector.kind}`,
      `Status: ${connector.status}${connector.statusDetailCode ? ` (${connector.statusDetailCode})` : ""}`,
      `Runtime: ${runLabel} (${identityLabel})`,
      `Outside sandbox: ${connector.outsideSandbox ? "yes" : "no"}`,
      `Keys (names only): ${tokens.length ? tokens.map((row) => `${row.name}:${row.hasValue ? "set" : "missing"}`).join(", ") : "none"}`,
      `Domains: ${domains.length ? domains.join(", ") : "none"}`,
    ];
    if (lastFailure) {
      lines.push(
        `Last failure reason: ${lastFailure.reason}`,
        `Timed out: ${lastFailure.timedOut ? "yes" : "no"}`,
        ...(lastFailure.exitCode !== null ? [`Exit code: ${lastFailure.exitCode}`] : []),
        ...(lastFailure.signal ? [`Signal: ${lastFailure.signal}`] : []),
        ...(lastFailure.denials.length
          ? [
              `Sandbox denials: ${lastFailure.denials.map((d) => `${d.kind}:${d.target}`).join("; ")}`,
            ]
          : []),
        ...(lastFailure.stderrTail.trim()
          ? ["--- Last output (redacted) ---", lastFailure.stderrTail.trim()]
          : []),
      );
    }
    void navigator.clipboard
      .writeText(lines.join("\n"))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {
        // Clipboard may be unavailable in restricted contexts; text remains selectable below.
      });
  };

  return (
    <div className={styles.drawer}>
      <SettingsSection
        title={t("connections.drawer.techDetailsRow")}
        action={
          <Button variant="secondary" onClick={copyPayload}>
            <Icon name={copied ? "check" : "copy"} size={14} />
            <OneLineText>
              {t(copied ? "connections.drawer.copiedForDev" : "connections.drawer.copyForDev")}
            </OneLineText>
          </Button>
        }
      >
        <SettingsRow
          icon="terminal"
          tone="teal"
          label={t("connections.drawer.run")}
          note={`${runLabel} · ${identityLabel}`}
        />
        <SettingsRow
          icon="key"
          tone="pink"
          label={t("connections.drawer.secrets")}
          note={
            tokens.length
              ? t("connections.drawer.secretsCount", {
                  count: tokens.length,
                  names: tokens.map((row) => row.name).join(sep),
                })
              : t("connections.drawer.secretsNone")
          }
        />
        <SettingsRow
          icon="globe"
          tone="blue"
          label={t("connections.drawer.sites")}
          note={domains.length ? domains.join(sep) : t("connections.drawer.sitesNone")}
        />
        <SettingsRow
          icon="shield"
          tone="green"
          label={t("connections.drawer.source")}
          note={t(
            connector.appId ? "connections.drawer.chip.builtin" : "connections.drawer.chip.mcp",
          )}
        />
      </SettingsSection>
      {detail.startup && (
        <StartupWait
          key={`${connector.id}:${detail.startup.override}`}
          startup={detail.startup}
          disabled={disabled}
          save={saveStartup}
        />
      )}
      {lastFailure && (
        <SettingsSection title={t("connectors.startFailure.title")}>
          <div className={styles.stackedControl}>
            <div className={styles.siteChips} style={{ justifyContent: "flex-start" }}>
              <Chip>
                {t(
                  lastFailure.outsideSandbox
                    ? "connectors.startFailure.where.outside"
                    : "connectors.startFailure.where.sandbox",
                )}
              </Chip>
              {lastFailure.timedOut && (
                <Chip tone="warn">{t("connectors.startFailure.timedOut")}</Chip>
              )}
              {lastFailure.exitCode !== null && (
                <Chip>
                  {t("connectors.startFailure.exitCode", { code: String(lastFailure.exitCode) })}
                </Chip>
              )}
              {lastFailure.signal && (
                <Chip>{t("connectors.startFailure.signal", { signal: lastFailure.signal })}</Chip>
              )}
            </div>
            {lastFailure.denials.length > 0 && (
              <div>
                <p className={styles.fieldNote}>{t("connectors.startFailure.denials")}</p>
                <ul className={connectorStyles.failureList}>
                  {lastFailure.denials.map((denial) => (
                    <li key={`${denial.kind}:${denial.rule}:${denial.target}`}>
                      {denial.kind === "system_service" && denial.rule === "keychain"
                        ? t("connectors.startFailure.denial.keychain")
                        : t(
                            denial.kind === "credential_read" ||
                              denial.kind === "protected_read" ||
                              denial.kind === "system_service" ||
                              denial.kind === "network"
                              ? (`connectors.startFailure.denial.${denial.kind}` as const)
                              : ("connectors.startFailure.denial.other" as const),
                            { target: denial.target },
                          )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {lastFailure.stderrTail.trim() && (
              <>
                <span className={styles.fieldNote}>{t("connectors.startFailure.stderr")}</span>
                <pre className={styles.techPre}>{lastFailure.stderrTail.trim()}</pre>
              </>
            )}
          </div>
        </SettingsSection>
      )}
    </div>
  );
}

function StartupWait({
  startup,
  disabled,
  save,
}: {
  startup: NonNullable<MethodResults["connectors.get"]["startup"]>;
  disabled: boolean;
  save(seconds: number | null): void;
}) {
  const { t } = useSettings();
  const [seconds, setSeconds] = useState(startup.override?.toString() ?? "");
  const parsed = ConnectorStartupWaitSchema.safeParse(Number(seconds));
  const value = seconds === "" ? null : parsed.success ? parsed.data : undefined;
  return (
    <SettingsSection title={t("connectors.paste.timeout")}>
      <label className={styles.field}>
        <span className={styles.fieldNote}>
          {t("connectors.recovery.startupCurrent", { seconds: String(startup.seconds) })}
        </span>
        <span className={styles.inputBox}>
          <input
            type="number"
            min={1}
            max={CONNECTOR_STARTUP_MAX_SECONDS}
            value={seconds}
            placeholder={t("connectors.recovery.automatic")}
            disabled={disabled}
            onChange={(event) => setSeconds(event.currentTarget.value)}
          />
        </span>
      </label>
      <div className={styles.stackedControl}>
        <div className={styles.inlineActions}>
          <Button
            variant="secondary"
            disabled={disabled || value === undefined || value === (startup.override ?? null)}
            onClick={() => {
              if (value !== undefined) save(value);
            }}
          >
            <OneLineText>{t("connections.drawer.save")}</OneLineText>
          </Button>
        </div>
      </div>
    </SettingsSection>
  );
}
