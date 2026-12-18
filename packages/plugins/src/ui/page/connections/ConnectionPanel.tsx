import { pickLocalized } from "@pibot/i18n";
import type {
  BuiltinApp,
  Connector,
  PluginInstallation,
  PluginSummary,
} from "@pibot/plugins-contract/full";
import {
  hostPlatform,
  SettingsLinkRow,
  SettingsRow,
  SettingsSection,
  useSettings,
  useWorkspace,
} from "@pibot/renderer-kit";
import { Button, Chip, OneLineText } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import type { useConnectorOperations } from "../../shell/operations.ts";
import { useConnectorAction } from "../../shell/remote.ts";
import { ConnectorDetails } from "../ConnectorDetails.tsx";
import { ConnectorFeedback, OperationStatus } from "../ConnectorFeedback.tsx";
import { ConnectorPanel, type PanelConfirmSheetProps } from "../ConnectorPanel.tsx";
import { ConnectorRecentUse } from "../ConnectorRecentUse.tsx";
import { runsOutsideSandbox } from "../connection-state.ts";
import connectorStyles from "../connectors.module.css";
import { ImportedSkillAssignment } from "../ImportedSkillAssignment.tsx";
import { connectorName, uninstallPresentation } from "../presentation.ts";
import { accessIsOn, toggleConnectionAccess } from "./access-grant.ts";
import { ConnectionTile, NowCard } from "./DrawerParts.tsx";
import drawerStyles from "./drawer.module.css";
import { localText } from "./local-text.ts";
import type { TokensSlot } from "./TokensDialog.tsx";
import { WhoCanUse } from "./WhoCanUse.tsx";

export const toolName: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  pi: "pi",
  opencode: "OpenCode",
  dsh: "DeepSeek Harness",
};

export const needsKey = (connector: Connector) =>
  connector.status === "needs_setup" || connector.status === "needs_auth";

/**
 * Multi-server plugin package right-hand panel (matching design 8):
 * - Unified single header (no duplicate title)
 * - "Who can use" now includes the "All Bots" switch
 * - Clicking any service pushes into ConnectorDetails with `< Package › Service` breadcrumb
 *   instead of opening a second stacked modal
 * - Delete opens the slide-up bottom confirmation sheet (cancel returns cleanly here)
 */
export function ConnectionPanel({
  summary,
  installation,
  connectors,
  apps = [],
  snapshot,
  operations,
  secrets,
  changed,
  onRemoved,
  close,
}: {
  summary: PluginSummary;
  installation?: PluginInstallation;
  connectors: Connector[];
  apps?: BuiltinApp[];
  snapshot: number;
  operations: ReturnType<typeof useConnectorOperations>;
  secrets?: TokensSlot;
  changed(): void;
  onRemoved?(name: string): void;
  close(): void;
}) {
  const { t, language } = useSettings();
  const workspace = useWorkspace();
  const action = useConnectorAction(changed);
  const bots = workspace.bots.filter((bot) => !bot.archivedAt);
  const groups = workspace.groups.filter((group) => !group.archivedAt);
  const first = connectors[0];
  const [activeServiceId, setActiveServiceId] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const name = localText(pickLocalized(summary.name, language), language);
  const uninstallInfo = installation
    ? uninstallPresentation(installation, operations.rows, connectors)
    : undefined;
  const uninstallFinished = useRef(false);
  const uninstalling = useRef<{ id: string; name: string } | null>(null);
  const trackedUninstallDone = Boolean(
    uninstalling.current &&
      operations.rows.some(
        (row) =>
          row.installationId === uninstalling.current?.id &&
          row.connectorId === null &&
          row.operation?.kind === "uninstall" &&
          row.operation.state === "done",
      ),
  );
  const uninstallCompleted =
    Boolean(uninstallInfo?.removed) ||
    trackedUninstallDone ||
    (uninstalling.current !== null && !installation);
  useEffect(() => {
    if (!uninstallCompleted || uninstallFinished.current) return;
    uninstallFinished.current = true;
    const removedName = uninstalling.current?.name ?? name;
    uninstalling.current = null;
    setConfirmDelete(false);
    onRemoved?.(removedName);
    close();
  }, [close, name, onRemoved, uninstallCompleted]);

  // Push into a single service's ConnectorDetails in-place (replaces the panel content with breadcrumb).
  if (activeServiceId) {
    return (
      <ConnectorDetails
        key={activeServiceId}
        id={activeServiceId}
        breadcrumb={{ parent: name, onBack: () => setActiveServiceId(undefined) }}
        apps={apps}
        snapshot={snapshot}
        operations={operations}
        uninstallTarget={
          installation ? { installation, name, skillCount: summary.skillCount } : undefined
        }
        secrets={secrets}
        onRemoved={onRemoved}
        changed={changed}
        close={close}
      />
    );
  }

  const isOn = (kind: "bot" | "group", id: string) => accessIsOn(summary.access, { kind, id });
  const toggle = (kind: "bot" | "group", id: string) => {
    if (!first) return;
    void action.run((peer, signal) =>
      toggleConnectionAccess(peer, signal, {
        summary,
        connectors,
        botIds: bots.map((bot) => bot.id),
        target: { kind, id },
        started: operations.track,
      }),
    );
  };
  const toggleAllBots = (on: boolean) => {
    if (!first) return;
    void action.run((peer, signal) =>
      peer.call(
        "connectors.update",
        {
          id: first.id,
          expectedRevision: first.revision,
          access: on
            ? { mode: "all", bots: [], groups: [] }
            : { mode: "selected", bots: [], groups: [] },
        },
        { signal },
      ),
    );
  };

  const missingKey = connectors.find(needsKey);
  const outside = connectors.some((connector) => runsOutsideSandbox(connector, hostPlatform()));
  const subtitle = [
    t(
      summary.sourceKind === "directory"
        ? "connections.panel.kindPlugin"
        : "connections.panel.kindMcp",
    ),
    localText(pickLocalized(summary.description, language), language),
    summary.originTool &&
      t("connections.skill.from", {
        tool: toolName[summary.originTool] ?? summary.originTool,
      }),
  ]
    .filter(Boolean)
    .join(" · ");

  const confirmSheet: PanelConfirmSheetProps | undefined =
    confirmDelete && installation
      ? {
          title: t("connections.drawer.deleteTitle", { name }),
          items: [
            {
              icon: "users",
              title: t("connections.drawer.deleteImpactBots", { who: "Bot" }),
              note: t("connectors.uninstallConnections"),
            },
            ...(summary.skillCount > 0
              ? [
                  {
                    icon: "puzzle" as const,
                    title: t("connections.drawer.deleteImpactSkills"),
                    note: t("connectors.uninstallSkillsKept"),
                  },
                ]
              : []),
            {
              icon: "refresh",
              title: t("connections.drawer.deleteImpactReconnect"),
              note: t("connections.drawer.deleteImpactReconnectSub"),
            },
          ],
          body: uninstallInfo ? (
            <>
              {!uninstallInfo.removed && (
                <OperationStatus row={uninstallInfo.latest} check={operations.check} />
              )}
              {uninstallInfo.status && uninstallInfo.status !== "connectors.removed" && (
                <p
                  role="status"
                  className={
                    uninstallInfo.recoverable ? connectorStyles.error : connectorStyles.note
                  }
                >
                  {t(uninstallInfo.status)}
                </p>
              )}
            </>
          ) : undefined,
          confirmLabel: uninstallInfo?.retryableCleanup
            ? t("connectors.cleanupRetry")
            : uninstallInfo?.recoverable
              ? t("connectors.uninstallRetry")
              : t("connections.panel.delete"),
          danger: true,
          busy: action.busy || Boolean(uninstallInfo?.pending),
          disabled: action.disabled || Boolean(uninstallInfo?.pending),
          onCancel: () => setConfirmDelete(false),
          onConfirm: () => {
            const target = installation;
            uninstalling.current = { id: target.id, name };
            void action
              .run((peer, signal) =>
                peer.call(
                  "plugins.uninstall",
                  {
                    installationId: target.id,
                    expectedRevision: target.revision,
                  },
                  { signal },
                ),
              )
              .then((result) => {
                if (result) operations.track(result.operationId, target.id, null);
                else uninstalling.current = null;
              });
          },
        }
      : undefined;

  return (
    <ConnectorPanel
      title={name}
      leading={<ConnectionTile name={name} size="sm" />}
      status={outside ? <Chip tone="warn">{t("connectors.outsideSandbox.badge")}</Chip> : undefined}
      subtitle={subtitle}
      close={close}
      busy={action.busy}
      confirmSheet={confirmSheet}
    >
      <div className={drawerStyles.drawer}>
        {missingKey && (
          <NowCard
            tone="warn"
            icon="key"
            role="status"
            title={t("connections.panel.keysNeeded")}
            note={connectorName(missingKey, apps, language, t)}
            actions={
              <Button variant="primary" onClick={() => setActiveServiceId(missingKey.id)}>
                <OneLineText>{t("connections.action.addKey")}</OneLineText>
              </Button>
            }
          />
        )}
        {first && (
          <WhoCanUse
            title={t("connections.panel.who")}
            bots={bots}
            groups={groups}
            all={{
              on: summary.access?.mode === "all",
              disabled: action.disabled,
              toggle: toggleAllBots,
            }}
            isOn={isOn}
            toggle={toggle}
            disabled={action.disabled}
          >
            <ConnectorFeedback loading={false} error={action.error} retry={changed} />
          </WhoCanUse>
        )}
        {connectors.length > 0 && (
          <SettingsSection
            title={t("connections.drawer.packageServices", { count: connectors.length })}
          >
            {connectors.map((connector) => {
              const serviceName = connectorName(connector, apps, language, t);
              const healthy = connector.status === "ready" || connector.status === "idle";
              return (
                <SettingsLinkRow
                  key={connector.id}
                  icon="puzzle"
                  tone={healthy ? "teal" : "amber"}
                  label={serviceName}
                  note={t(`connectors.status.${connector.status}`)}
                  trailing={
                    <Chip tone={healthy ? "ok" : connector.status === "error" ? "danger" : "warn"}>
                      {t(`connectors.status.${connector.status}`)}
                    </Chip>
                  }
                  onClick={() => setActiveServiceId(connector.id)}
                />
              );
            })}
          </SettingsSection>
        )}
        {summary.skillCount > 0 && (
          <SettingsSection title={t("connections.tab.skills")}>
            <SettingsRow
              icon="puzzle"
              tone="violet"
              label={t("connections.drawer.skills", { count: summary.skillCount })}
              note={first ? t("connections.panel.skillsNote") : t("connections.panel.assignAll")}
            />
            <ImportedSkillAssignment installationId={summary.installationId} changed={changed} />
          </SettingsSection>
        )}
        {first && <ConnectorRecentUse id={first.id} snapshot={snapshot} />}
        {installation && (
          <div className={drawerStyles.dangerCard}>
            <div className={drawerStyles.dangerCardText}>
              <strong>{t("connections.drawer.remove")}</strong>
              <small>{t("connections.drawer.removeNote")}</small>
            </div>
            <Button
              variant="secondary"
              className={drawerStyles.danger}
              disabled={action.disabled}
              onClick={() => setConfirmDelete(true)}
            >
              <OneLineText>{t("connections.drawer.deleteEllipsis")}</OneLineText>
            </Button>
          </div>
        )}
      </div>
    </ConnectorPanel>
  );
}
