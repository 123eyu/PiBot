import { pickLocalized } from "@pibot/i18n";
import {
  type BuiltinApp,
  type Connector,
  newConnectionDefaults,
} from "@pibot/plugins-contract/full";
import {
  isKeychainErrorKey,
  KeychainErrorCard,
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, Chip, Icon, IconTile, OneLineText, SegmentedControl } from "@pibot/ui";
import { useId, useState } from "react";
import { ConnectorPanel } from "../page/ConnectorPanel.tsx";
import {
  ConnectionTile,
  DrawerField,
  NowCard,
  SecretInput,
} from "../page/connections/DrawerParts.tsx";
import styles from "../page/connections/drawer.module.css";
import { builtinAppDescription, builtinAppName } from "../page/presentation.ts";
import { useConnectorAction } from "../shell/remote.ts";

/**
 * Pre-connect right-hand panel for a built-in app. Leads with what happens after connecting and
 * plain-language key facts, keeps full verbatim descriptions and technical details under an
 * expandable disclosure, and keeps built-in outside-sandbox disclosures prominent before download.
 */
export function AppSetup({
  app,
  close,
  changed,
  connected,
}: {
  app: BuiltinApp;
  close(): void;
  changed(): void;
  connected(connector: Connector): void;
}) {
  const { t, language } = useSettings();
  const inputId = useId();
  const fullDescId = useId();
  const [modeId, setModeId] = useState(app.modes[0]?.id);
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [showFullDesc, setShowFullDesc] = useState(false);
  const mode = app.modes.find((row) => row.id === modeId);
  const gmailPassword = app.id === "gmail" && modeId === "app-password";
  const incomplete =
    (mode?.auth === "bearer" && !token.trim()) ||
    (gmailPassword &&
      (!/^[^\s@]+@[^\s@]+$/.test(email.trim()) ||
        !/^[A-Za-z0-9]{16}$/.test(token.replace(/ /g, ""))));
  const action = useConnectorAction(changed);
  const connect = async () => {
    if (!mode || !app.supported || incomplete) return;
    const submitted = gmailPassword ? token.replace(/ /g, "") : token.trim();
    setToken("");
    // The host may wait 630 seconds for native consent; both UI deadlines must outlive it.
    const timeoutMs = 660_000;
    const result = await action.run(async (peer, signal) => {
      return await peer.call(
        "apps.connect",
        {
          appId: app.id,
          mode: mode.id,
          enable: true,
          ...(submitted ? { token: submitted } : {}),
          ...(gmailPassword ? { email: email.trim() } : {}),
        },
        { signal, timeoutMs },
      );
    }, timeoutMs);
    if (result?.connectors[0]) connected(result.connectors[0]);
  };
  const local = app.category === "local";
  const alwaysOutside = app.outsideSandbox === "always";
  const pluginQr = mode?.auth === "plugin";
  // Widened on purpose: the rows follow whatever the default becomes.
  const confirmation = newConnectionDefaults.confirmationMode as Connector["confirmationMode"];
  const name = builtinAppName(app, language, t);
  const description = builtinAppDescription(app, language, t);
  const outsideNoticeText = app.outsideSandboxNotice
    ? pickLocalized(app.outsideSandboxNotice, language)
    : t("connectors.outsideSandbox.alwaysFallback", { name });
  const privacyNoticeText = app.privacyNotice
    ? pickLocalized(app.privacyNotice, language)
    : undefined;
  const modeHelpText = mode ? pickLocalized(mode.help, language) : undefined;
  const unsupportedKey =
    app.unsupportedReason === "eds_driver_unavailable" ||
    app.unsupportedReason === "douyin_linux_pending" ||
    app.unsupportedReason === "douyin_device_sdk_unsupported" ||
    app.unsupportedReason === "douyin_platform_unsupported"
      ? (`connectors.unsupportedReason.${app.unsupportedReason}` as const)
      : ("connectors.appUnsupported" as const);
  const hasInputs = app.modes.length > 1 || mode?.auth === "bearer" || gmailPassword;
  const dirty = Boolean(token.trim() || email.trim());
  const sep = language === "zh" ? "、" : ", ";

  return (
    <ConnectorPanel
      title={name}
      leading={<ConnectionTile name={name} size="sm" />}
      status={
        <>
          <Chip tone="neutral">{t("connections.drawer.status.unconnected")}</Chip>
          {alwaysOutside && <Chip tone="warn">{t("connectors.outsideSandbox.badge")}</Chip>}
        </>
      }
      subtitle={description}
      close={close}
      busy={action.busy}
      dirty={dirty}
      footer={
        <>
          {mode?.documentationUrl && (
            <a
              className={styles.footerLink}
              href={mode.documentationUrl}
              target="_blank"
              rel="noreferrer"
            >
              <OneLineText>{t("connections.drawer.officialGuide", { name })}</OneLineText>
              <Icon name="external" size={13} />
            </a>
          )}
          <Button variant="secondary" disabled={action.busy} onClick={close}>
            <OneLineText>{t("connections.drawer.notNow")}</OneLineText>
          </Button>
          <Button
            loading={action.busy}
            disabled={action.disabled || !app.supported || !mode || incomplete}
            data-dialog-initial-focus={hasInputs ? undefined : ""}
            onClick={() => void connect()}
          >
            <OneLineText>
              {t(
                pluginQr
                  ? "connectors.signIn.action.downloadAndSignIn"
                  : "connections.drawer.connect",
              )}
            </OneLineText>
          </Button>
        </>
      }
    >
      <div className={styles.drawer}>
        {!app.supported && (
          <NowCard
            tone="danger"
            icon="warning"
            role="alert"
            title={t("common.unsupported")}
            note={t(unsupportedKey)}
          />
        )}
        {action.error &&
          (isKeychainErrorKey(action.error) ? (
            <KeychainErrorCard
              onRetry={action.retry ?? (() => void connect())}
              busy={action.busy}
            />
          ) : (
            <NowCard
              tone="danger"
              icon="warning"
              role="alert"
              title={t("connections.drawer.errorTitle")}
              note={t(action.error)}
            />
          ))}
        <SettingsSection title={t("connections.drawer.afterConnect")}>
          <SettingsRow
            icon="search"
            tone="blue"
            label={t("connections.drawer.read")}
            note={t("connections.drawer.readFree")}
          />
          <SettingsRow
            icon="edit"
            tone="orange"
            label={t("connections.drawer.write")}
            note={t(
              confirmation === "read_only"
                ? "connections.drawer.writeOff"
                : "connections.drawer.writeAsk",
            )}
          />
        </SettingsSection>
        {alwaysOutside ? (
          <SettingsSection title={t("connections.drawer.threeThings")}>
            <div className={styles.threeList}>
              <div className={styles.threeItem}>
                <IconTile icon="download" tone="teal" size="sm" />
                <div className={styles.threeItemText}>
                  <strong>{t("connections.drawer.thingDownloadTitle", { name })}</strong>
                  <small>{t("connections.drawer.thingDownloadNote")}</small>
                </div>
              </div>
              <div className={styles.threeItem} role="note">
                <IconTile icon="shield" tone="amber" size="sm" />
                <div className={styles.threeItemText}>
                  <strong>{t("connections.drawer.thingOutsideTitle")}</strong>
                  <small>{t("connections.drawer.thingOutsideNote")}</small>
                </div>
              </div>
              <div className={styles.threeItem}>
                <IconTile icon="phone" tone="pink" size="sm" />
                <div className={styles.threeItemText}>
                  <strong>{t("connections.drawer.thingPrivacyTitle")}</strong>
                  <small>{t("connections.drawer.thingPrivacyNote")}</small>
                </div>
              </div>
              <button
                type="button"
                className={styles.fullDescToggle}
                aria-expanded={showFullDesc}
                aria-controls={fullDescId}
                onClick={() => setShowFullDesc((open) => !open)}
              >
                <span>
                  {t(
                    showFullDesc
                      ? "connections.drawer.hideFullDescription"
                      : "connections.drawer.seeFullDescriptionWithMeta",
                  )}
                </span>
                <Icon name={showFullDesc ? "chevron" : "chevronRight"} size={14} />
              </button>
            </div>
            {showFullDesc && (
              <div id={fullDescId} className={styles.fullDescBox}>
                <p>{outsideNoticeText}</p>
                {privacyNoticeText && (
                  <p className={styles.privacyNotice}>
                    <strong>{privacyNoticeText}</strong>
                  </p>
                )}
                {modeHelpText && <p>{modeHelpText}</p>}
                {!!app.networkDomains?.length && (
                  <p className={styles.fieldNote}>
                    {t("connectors.outsideSandbox.endpoints", {
                      domains: app.networkDomains.join(sep),
                    })}
                  </p>
                )}
                <SettingsRow
                  icon="terminal"
                  tone="teal"
                  label={t("connections.drawer.run")}
                  note={[
                    t(local ? "connections.drawer.run.builtin" : "connections.drawer.chip.remote"),
                    mode ? pickLocalized(mode.capability, language) : undefined,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
                <SettingsRow
                  icon="shield"
                  tone="green"
                  label={t("connections.drawer.source")}
                  note={t("connections.drawer.chip.builtin")}
                />
              </div>
            )}
          </SettingsSection>
        ) : (
          mode && (
            <SettingsSection title={t("connections.drawer.prep")}>
              <div className={styles.prep}>
                <IconTile icon="file" tone="amber" size="lg" />
                <div className={styles.prepText}>
                  <span>{modeHelpText}</span>
                  {privacyNoticeText && (
                    <p className={styles.privacyNotice}>
                      <strong>{privacyNoticeText}</strong>
                    </p>
                  )}
                  <button
                    type="button"
                    className={styles.fullDescToggle}
                    aria-expanded={showFullDesc}
                    aria-controls={fullDescId}
                    onClick={() => setShowFullDesc((open) => !open)}
                  >
                    <span>
                      {t(
                        showFullDesc
                          ? "connections.drawer.hideFullDescription"
                          : "connections.drawer.seeFullDescription",
                      )}
                    </span>
                    <Icon name={showFullDesc ? "chevron" : "chevronRight"} size={14} />
                  </button>
                </div>
              </div>
              {showFullDesc && (
                <div id={fullDescId} className={styles.fullDescBox}>
                  <SettingsRow
                    icon="terminal"
                    tone="teal"
                    label={t("connections.drawer.run")}
                    note={[
                      t(
                        local ? "connections.drawer.run.builtin" : "connections.drawer.chip.remote",
                      ),
                      pickLocalized(mode.capability, language),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                  {local && (
                    <SettingsRow
                      icon="globe"
                      tone="blue"
                      label={t("connections.drawer.sites")}
                      note={
                        app.networkDomains?.length
                          ? app.networkDomains.join(sep)
                          : t("connections.drawer.sitesNone")
                      }
                    />
                  )}
                  <SettingsRow
                    icon="key"
                    tone="pink"
                    label={t("connections.drawer.secrets")}
                    note={
                      mode.auth === "bearer"
                        ? t("connections.drawer.secretsCount", {
                            count: 1,
                            names: t(
                              gmailPassword ? "connectors.gmailAppPassword" : "connectors.appToken",
                            ),
                          })
                        : t("connections.drawer.secretsNone")
                    }
                  />
                  <SettingsRow
                    icon="shield"
                    tone="green"
                    label={t("connections.drawer.source")}
                    note={t("connections.drawer.chip.builtin")}
                  />
                </div>
              )}
            </SettingsSection>
          )
        )}
        {hasInputs && (
          <SettingsSection title={t("connections.drawer.fill")}>
            {app.modes.length > 1 && (
              <SettingsRow label={t("connectors.connectionMode")} stacked>
                <SegmentedControl
                  label={t("connectors.connectionMode")}
                  value={modeId ?? ""}
                  options={app.modes.map((item) => ({
                    value: item.id,
                    label: pickLocalized(item.capability, language),
                  }))}
                  disabled={action.disabled}
                  onValueChange={(value) => {
                    setModeId(value);
                    setToken("");
                  }}
                />
              </SettingsRow>
            )}
            {gmailPassword && (
              <DrawerField id={`${inputId}-email`} label={t("connectors.gmailEmail")} icon="user">
                <input
                  id={`${inputId}-email`}
                  type="email"
                  value={email}
                  maxLength={320}
                  autoComplete="email"
                  disabled={action.disabled}
                  data-dialog-initial-focus=""
                  onChange={(event) => setEmail(event.currentTarget.value)}
                />
              </DrawerField>
            )}
            {mode?.auth === "bearer" && (
              <DrawerField
                id={`${inputId}-token`}
                label={t(gmailPassword ? "connectors.gmailAppPassword" : "connectors.appToken")}
                required
                secret
              >
                <SecretInput
                  id={`${inputId}-token`}
                  label={t(gmailPassword ? "connectors.gmailAppPassword" : "connectors.appToken")}
                  value={token}
                  disabled={action.disabled}
                  onChange={setToken}
                />
              </DrawerField>
            )}
          </SettingsSection>
        )}
        {mode?.auth === "oauth" && <SettingsLine>{t("connectors.oauthNote")}</SettingsLine>}
      </div>
    </ConnectorPanel>
  );
}
