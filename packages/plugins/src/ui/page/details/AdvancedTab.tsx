import type {
  ConnectionToken,
  Connector,
  ConnectorDiagnostics,
  ConnectorSourceDetails,
  MethodResults,
} from "@pibot/plugins-contract/full";
import {
  hostPlatform,
  SettingsLine,
  SettingsLinkRow,
  SettingsRow,
  SettingsSection,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, OneLineText, Switch } from "@pibot/ui";
import { type ReactNode, useId, useState } from "react";
import { ConnectorSourceDiff } from "../ConnectorSourceDiff.tsx";
import { DrawerField, SecretInput } from "../connections/DrawerParts.tsx";
import styles from "../connections/drawer.module.css";

export type SourceUpdate = {
  state: "preview" | "source_not_found" | "updated";
  details?: ConnectorSourceDetails;
  sourceDigest?: string;
  changes: {
    commands: number;
    arguments: number;
    envNames: number;
    websites: number;
    files: number;
  };
};

/**
 * 高级 tab (matching design 8):
 * - Card 1: Use this connection (switch) · Test connection · Update
 * - Card 2 (when applicable): Plugin settings & own keys
 * - Card 3 (for plugin QR sign-in): Sign out / Delete program (both ask via bottom sheet)
 * - Card 4: Push-in rows for Websites · Where it runs · Technical details
 * - Skills (when applicable)
 * - Always last: Delete this connection card (triggers bottom confirmation sheet)
 */
export function AdvancedTab({
  connector,
  detail,
  localApp,
  alwaysOutside,
  switchChecked,
  switchDisabled,
  toggle,
  disabled,
  testConnection,
  sourceUpdate,
  updateFromSource,
  tokens,
  replaceToken,
  settings,
  diagnostics,
  accountActions,
  onOpenNetwork,
  onOpenRuntime,
  onOpenTech,
  skills,
  onRequestDelete,
  deleteNote,
}: {
  connector: Connector;
  detail: MethodResults["connectors.get"];
  localApp: boolean;
  alwaysOutside: boolean;
  switchChecked: boolean;
  switchDisabled: boolean;
  toggle(enabled: boolean): void;
  disabled: boolean;
  testConnection(): void;
  sourceUpdate?: SourceUpdate;
  updateFromSource?(confirmed: boolean): void;
  tokens: ConnectionToken[];
  replaceToken(name: string, value: string): Promise<boolean>;
  settings?: ReactNode;
  diagnostics?: ConnectorDiagnostics;
  accountActions?: {
    signedIn: boolean;
    canRemoveRuntime: boolean;
    onRequestSignOut(): void;
    onRequestRemoveRuntime(): void;
  };
  onOpenNetwork(): void;
  onOpenRuntime(): void;
  onOpenTech(): void;
  skills?: ReactNode;
  onRequestDelete?(): void;
  deleteNote?: string;
}) {
  const { t } = useSettings();
  const windows = hostPlatform() === "win32";
  const domains = detail.declaredNetworkDomains ?? detail.networkDomains ?? [];
  const sitesSummary =
    detail.networkMode === "unisolated" || alwaysOutside
      ? t("connections.drawer.outsideDirectTitle")
      : domains.length > 0
        ? t(
            domains.length === 1
              ? "connections.drawer.sitesCount.one"
              : "connections.drawer.sitesCount",
            { count: domains.length },
          )
        : t("connections.drawer.sitesNone");
  const runsOutside =
    alwaysOutside || connector.outsideSandbox || (windows && connector.kind === "mcp_stdio");
  const whereRunsSummary = runsOutside
    ? t("connections.drawer.whereRunsOutside")
    : localApp
      ? t("connections.drawer.whereRunsBuiltin")
      : connector.kind === "mcp_stdio"
        ? t("connections.drawer.whereRunsSandbox")
        : t("connections.drawer.whereRunsRemote");

  return (
    <>
      <SettingsSection>
        <SettingsRow label={t("connections.drawer.use")} note={t("connections.drawer.useNote")}>
          <Switch
            checked={switchChecked}
            label={t(connector.enabled ? "connectors.disable" : "connectors.enable")}
            disabled={switchDisabled}
            onCheckedChange={toggle}
          />
        </SettingsRow>
        <SettingsRow label={t("connections.drawer.test")} note={t("connections.drawer.testNote")}>
          <Button
            variant="secondary"
            disabled={disabled || connector.status === "starting"}
            onClick={testConnection}
          >
            <OneLineText>{t("connections.drawer.testShort")}</OneLineText>
          </Button>
        </SettingsRow>
        {updateFromSource ? (
          <>
            <SettingsRow
              label={t("connections.drawer.updateSection")}
              note={
                !sourceUpdate || sourceUpdate.state === "preview"
                  ? t("connectors.updateSourceConfirm")
                  : sourceUpdate.state === "source_not_found"
                    ? t("connectors.updateSourceNotFound")
                    : t("connectors.updateSourceDone")
              }
            >
              <Button
                variant="ghost"
                disabled={disabled || (sourceUpdate?.state !== "preview" && !!sourceUpdate)}
                onClick={() => updateFromSource(!!sourceUpdate)}
              >
                <OneLineText>
                  {t(
                    sourceUpdate?.state === "preview"
                      ? "connectors.updateSource"
                      : "connections.drawer.checkUpdate",
                  )}
                </OneLineText>
              </Button>
            </SettingsRow>
            {sourceUpdate?.state === "preview" && (
              <div className={styles.stackedControl}>
                <span className={styles.fieldNote}>
                  {t("connectors.updateSourceDiff", sourceUpdate.changes)}
                </span>
                {sourceUpdate.details && <ConnectorSourceDiff details={sourceUpdate.details} />}
              </div>
            )}
          </>
        ) : (
          <SettingsRow
            label={t("connections.drawer.updateSection")}
            note={t("connections.drawer.updateBuiltinNote")}
          />
        )}
      </SettingsSection>

      {(settings || tokens.length > 0) && (
        <SettingsSection title={t("connections.drawer.settings")}>
          {settings}
          {tokens.map((token) => (
            <TokenRow key={token.name} token={token} disabled={disabled} save={replaceToken} />
          ))}
          {!settings && updateFromSource && (
            <SettingsLine>{t("connections.drawer.settingsNote")}</SettingsLine>
          )}
        </SettingsSection>
      )}

      {accountActions && (accountActions.signedIn || accountActions.canRemoveRuntime) && (
        <SettingsSection title={t("connections.drawer.accountSection")}>
          {accountActions.signedIn && (
            <SettingsRow label={t("connectors.signIn.action.signOut")}>
              <Button
                variant="secondary"
                disabled={disabled}
                onClick={accountActions.onRequestSignOut}
              >
                <OneLineText>{t("connectors.signIn.action.signOut")}</OneLineText>
              </Button>
            </SettingsRow>
          )}
          {accountActions.canRemoveRuntime && (
            <SettingsRow label={t("connectors.signIn.action.removeRuntime")}>
              <Button
                variant="secondary"
                className={styles.danger}
                disabled={disabled}
                onClick={accountActions.onRequestRemoveRuntime}
              >
                <OneLineText>{t("connectors.signIn.action.removeRuntime")}</OneLineText>
              </Button>
            </SettingsRow>
          )}
        </SettingsSection>
      )}

      <SettingsSection>
        <SettingsLinkRow
          label={t("connections.drawer.sitesRow")}
          note={sitesSummary}
          trailing={
            detail.canEditNetworkDomains ? (
              <span className={styles.fieldNote}>{t("connections.drawer.sitesEditShort")}</span>
            ) : undefined
          }
          onClick={onOpenNetwork}
        />
        <SettingsLinkRow
          label={t("connections.drawer.whereRuns")}
          note={whereRunsSummary}
          onClick={onOpenRuntime}
        />
        <SettingsLinkRow
          label={t("connections.drawer.techDetailsRow")}
          note={
            diagnostics?.lastFailure
              ? `${t("connections.drawer.techDetailsNote")}`
              : t("connections.drawer.techDetailsNote")
          }
          onClick={onOpenTech}
        />
      </SettingsSection>

      {skills}

      {onRequestDelete && (
        <div className={styles.dangerCard}>
          <div className={styles.dangerCardText}>
            <strong>{t("connections.drawer.remove")}</strong>
            <small>{deleteNote ?? t("connections.drawer.removeNote")}</small>
          </div>
          <Button
            variant="secondary"
            className={styles.danger}
            disabled={disabled}
            onClick={onRequestDelete}
          >
            <OneLineText>{t("connections.drawer.deleteEllipsis")}</OneLineText>
          </Button>
        </div>
      )}
    </>
  );
}

/** One of the connection's keys: replaced through the same authorize path as 访问令牌. */
function TokenRow({
  token,
  disabled,
  save,
}: {
  token: ConnectionToken;
  disabled: boolean;
  save(name: string, value: string): Promise<boolean>;
}) {
  const { t } = useSettings();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  if (!editing)
    return (
      <SettingsRow
        icon="key"
        tone={token.hasValue ? "pink" : "amber"}
        label={token.name}
        note={t(token.hasValue ? "connections.drawer.keySaved" : "connections.drawer.keyMissing")}
      >
        <Button variant="secondary" disabled={disabled} onClick={() => setEditing(true)}>
          <OneLineText>
            {t(token.hasValue ? "connections.drawer.replace" : "connections.drawer.fillKey")}
          </OneLineText>
        </Button>
      </SettingsRow>
    );
  return (
    <div>
      <DrawerField id={id} label={token.name} secret>
        <SecretInput id={id} label={token.name} value={value} disabled={busy} onChange={setValue} />
      </DrawerField>
      <div className={styles.stackedControl}>
        <div className={styles.inlineActions}>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setValue("");
              setEditing(false);
            }}
          >
            <OneLineText>{t("common.cancel")}</OneLineText>
          </Button>
          <Button
            loading={busy}
            disabled={busy || disabled || !value.trim()}
            onClick={async () => {
              setBusy(true);
              const saved = await save(token.name, value.trim());
              setBusy(false);
              if (saved) {
                setValue("");
                setEditing(false);
              }
            }}
          >
            <OneLineText>{t("connections.drawer.save")}</OneLineText>
          </Button>
        </div>
      </div>
    </div>
  );
}
