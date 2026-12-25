import { pickLocalized, toIntlLocale } from "@pibot/i18n";
import type { Connector, ConnectorAbility, ConnectorTool } from "@pibot/plugins-contract/full";
import {
  type Peer,
  PopupMenu,
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useRpcEvent,
  useSettings,
} from "@pibot/renderer-kit";
import { Icon, OneLineText, SegmentedControl, Switch } from "@pibot/ui";
import { type ReactNode, useCallback, useState } from "react";
import { useConnectorAction, useConnectorPage } from "../../shell/remote.ts";
import { ConnectorFeedback, ConnectorPagination } from "../ConnectorFeedback.tsx";
import styles from "../connections/drawer.module.css";
import { sharedToolPrefix, toolDescription, toolTitle } from "../connections/local-text.ts";

type ToolPage = ReturnType<typeof useConnectorPage<ConnectorTool>>;
type ToolPatch = { tool: string; enabled: boolean; readOnly: boolean };
const SHOWN = 6;
const MODES = ["read_write", "always_ask", "read_only"] as const;
const IDENTITIES = ["user", "bot"] as const;

interface DirectGrantItem {
  id: string;
  tool: string;
  targetName: string;
  createdAt: string;
}

/** The labels people read for this connection's tools, shared by every tab. */
export function useToolLabels(product: string, tools: readonly Pick<ConnectorTool, "tool">[] = []) {
  const { t, language } = useSettings();
  const products = [product, sharedToolPrefix(tools.map((tool) => tool.tool))];
  return {
    title: (tool: Pick<ConnectorTool, "tool" | "title">) => toolTitle(tool, language, t, products),
    description: (tool: ConnectorTool) => toolDescription(tool, language),
  };
}

/**
 * 能做什么 tab (matching design 8):
 * 1. "什么时候问你" 3-way radio selector (merged from old 确认方式 tab).
 * 2. "能做的事 · N" list with per-tool policy status, inline "已允许 {Bot} 直接做 撤回" from
 *    grants.list, per-tool "⋯" to switch read/write kind (moved from old 高级 fold), and Switch.
 */
export function ToolsTab({
  tools,
  connector,
  product,
  disabled,
  canEditIdentity,
  note,
  abilities = [],
  saveMode,
  saveIdentity,
  save,
  saveAll,
}: {
  tools: ToolPage;
  connector: Connector;
  product: string;
  disabled: boolean;
  canEditIdentity?: boolean;
  note?: ReactNode;
  /** For an app from the library: its tools in groups that are switched together. */
  abilities?: readonly ConnectorAbility[];
  saveMode(mode: Connector["confirmationMode"]): void;
  saveIdentity?(identity: Connector["identity"]): void;
  save(patch: ToolPatch): void;
  saveAll(patches: ToolPatch[]): void;
}) {
  const { t, language } = useSettings();
  const [expanded, setExpanded] = useState(false);
  const items = tools.value?.items ?? [];
  const labels = useToolLabels(product, items);
  const mode = connector.confirmationMode;

  const loadGrants = useCallback(
    async (peer: Peer, signal: AbortSignal, cursor?: string) => {
      const list = await peer.call(
        "grants.list",
        { connectorId: connector.id, before: cursor, limit: 50 },
        { signal },
      );
      const rows = await Promise.all(
        list.map(async (grant): Promise<DirectGrantItem | null> => {
          if (grant.scope.kind !== "connector_tool") return null;
          let targetName: string | undefined;
          try {
            const target = grant.groupId
              ? await peer.call("groups.get", { groupId: grant.groupId }, { signal })
              : (await peer.call("bots.profile", { botId: grant.botId }, { signal })).bot;
            targetName = target.name;
          } catch {
            signal.throwIfAborted();
            // Target metadata is optional; its failure must never hide the revoke action.
          }
          return {
            id: grant.id,
            tool: grant.scope.tool,
            targetName:
              targetName ??
              t(grant.groupId ? "connectors.unavailableGroup" : "connectors.unavailableBot"),
            createdAt: grant.createdAt,
          };
        }),
      );
      return {
        items: rows.filter((row): row is DirectGrantItem => row !== null),
        nextCursor: list.length === 50 ? (list.at(-1)?.id ?? null) : null,
      };
    },
    [connector.id, t],
  );
  const grantsPage = useConnectorPage(loadGrants, 0);
  const grantAction = useConnectorAction(grantsPage.refresh);
  useRpcEvent("permissions.changed", grantsPage.refresh);
  useRpcEvent("approval.resolved", grantsPage.refresh);

  const grants = grantsPage.value?.items ?? [];
  const grantsByTool = new Map<string, DirectGrantItem[]>();
  for (const grant of grants) {
    const existing = grantsByTool.get(grant.tool);
    if (existing) existing.push(grant);
    else grantsByTool.set(grant.tool, [grant]);
  }
  const visibleToolNames = new Set(items.map((item) => item.tool));
  const orphanGrants = grants.filter((grant) => !visibleToolNames.has(grant.tool));

  const revokeGrant = (grantId: string) =>
    void grantAction.run((peer, signal) => peer.call("grants.revoke", { id: grantId }, { signal }));

  const policyText = (tool: ConnectorTool) => {
    if (!tool.enabled) return t("connections.drawer.policyOff");
    if (!tool.readOnly && mode === "read_only") return t("connections.drawer.policyOff");
    if (!tool.readOnly || mode === "always_ask") return t("connections.drawer.policyAsk");
    return t("connections.drawer.policyDirect");
  };

  const renderAbilityRow = (ability: ConnectorAbility) => {
    const own = items.filter((tool) => ability.tools.includes(tool.tool));
    const [sample] = own;
    if (!sample) return null;
    const name = pickLocalized(ability.name, language);
    const on = own.every((tool) => tool.enabled);
    const partly = !on && own.some((tool) => tool.enabled);
    const write = own.some((tool) => !tool.readOnly);
    return (
      <SettingsRow
        key={ability.id}
        icon={write ? "edit" : "search"}
        tone={!on && !partly ? "neutral" : write ? "orange" : "blue"}
        label={name}
        note={
          partly
            ? t("connections.library.abilities.partly")
            : policyText(own.find((tool) => !tool.readOnly) ?? sample)
        }
      >
        <Switch
          checked={on}
          label={t("connections.drawer.toolSwitch", { name })}
          disabled={disabled || tools.loading || !!tools.error}
          onCheckedChange={(enabled) =>
            saveAll(
              own
                .filter((tool) => tool.enabled !== enabled)
                .map((tool) => ({ tool: tool.tool, enabled, readOnly: tool.readOnly })),
            )
          }
        />
      </SettingsRow>
    );
  };

  const renderToolRow = (tool: ConnectorTool) => {
    const name = labels.title(tool);
    const description = labels.description(tool);
    const toolGrants = grantsByTool.get(tool.tool) ?? [];
    const noteContent = (
      <span className={styles.toolNoteLine}>
        <span>{policyText(tool)}</span>
        {toolGrants.map((grant) => (
          <span key={grant.id} className={styles.toolNoteLine}>
            <span>·</span>
            <span>{t("connections.drawer.allowedForBot", { name: grant.targetName })}</span>
            <button
              type="button"
              className={styles.inlineRevoke}
              disabled={disabled || grantAction.disabled}
              onClick={() => revokeGrant(grant.id)}
            >
              {t("connections.drawer.revokeShort")}
            </button>
          </span>
        ))}
      </span>
    );
    return (
      <SettingsRow
        key={`${tool.catalogVersion}:${tool.tool}`}
        icon={tool.readOnly ? "search" : "edit"}
        tone={!tool.enabled ? "neutral" : tool.readOnly ? "blue" : "orange"}
        label={name}
        note={noteContent}
        info={description || undefined}
      >
        <PopupMenu
          label={t("connections.drawer.toolActions", { name })}
          icon="more"
          disabled={disabled || tools.loading || !!tools.error}
          closeOnAction
        >
          <button
            type="button"
            className={styles.toolMenuItem}
            disabled={tool.readOnlyLocked || tool.readOnly}
            onClick={() => save({ tool: tool.tool, enabled: true, readOnly: true })}
          >
            <OneLineText>{t("connections.drawer.markAsRead")}</OneLineText>
            {tool.readOnly && <Icon name="check" size={14} />}
          </button>
          <button
            type="button"
            className={styles.toolMenuItem}
            disabled={!tool.readOnly}
            onClick={() => save({ tool: tool.tool, enabled: tool.enabled, readOnly: false })}
          >
            <OneLineText>{t("connections.drawer.markAsWrite")}</OneLineText>
            {!tool.readOnly && <Icon name="check" size={14} />}
          </button>
          {tool.readOnlyLocked && (
            <p className={styles.fieldNote}>{t("connectors.toolMode.readOnlyLocked")}</p>
          )}
        </PopupMenu>
        <Switch
          checked={tool.enabled}
          label={t("connections.drawer.toolSwitch", { name })}
          disabled={disabled || tools.loading || !!tools.error}
          onCheckedChange={(enabled) => save({ tool: tool.tool, enabled, readOnly: tool.readOnly })}
        />
      </SettingsRow>
    );
  };

  const shownItems = expanded || items.length <= SHOWN ? items : items.slice(0, SHOWN);
  const hiddenCount = items.length - shownItems.length;

  return (
    <>
      <SettingsSection title={t("connections.drawer.whenToAsk")}>
        <div
          className={styles.confirmOptions}
          role="radiogroup"
          aria-label={t("connections.drawer.whenToAsk")}
        >
          {MODES.map((option) => {
            const selected = mode === option;
            return (
              <label
                key={option}
                className={styles.confirmOption}
                data-selected={selected || undefined}
              >
                <input
                  type="radio"
                  name={`confirmation-${connector.id}`}
                  value={option}
                  disabled={disabled}
                  checked={selected}
                  onChange={() => saveMode(option)}
                />
                <span className={styles.confirmOptionText}>
                  <strong>{t(`connections.drawer.confirm.${option}`)}</strong>
                  <small>
                    {option === "read_write"
                      ? t("connections.drawer.recommended")
                      : t(`connections.drawer.confirm.${option}Note`)}
                  </small>
                </span>
              </label>
            );
          })}
        </div>
      </SettingsSection>
      {canEditIdentity && saveIdentity && (
        <SettingsSection title={t("connections.drawer.identity")}>
          <div
            className={styles.confirmOptions}
            role="radiogroup"
            aria-label={t("connections.drawer.identity")}
          >
            {IDENTITIES.map((option) => {
              const selected = connector.identity === option;
              return (
                <label
                  key={option}
                  className={styles.confirmOption}
                  data-selected={selected || undefined}
                >
                  <input
                    type="radio"
                    name={`identity-${connector.id}`}
                    value={option}
                    disabled={disabled}
                    checked={selected}
                    onChange={() => saveIdentity(option)}
                  />
                  <span className={styles.confirmOptionText}>
                    <strong>{t(`connections.drawer.identity.${option}`)}</strong>
                    <small>{t(`connections.drawer.identity.${option}Note`)}</small>
                  </span>
                </label>
              );
            })}
          </div>
        </SettingsSection>
      )}
      {note}
      {abilities.length > 0 && items.length > 0 && (
        <SettingsSection title={t("connections.library.abilities")}>
          {abilities.map(renderAbilityRow)}
        </SettingsSection>
      )}
      <SettingsSection title={t("connections.drawer.canDoCount", { count: items.length })}>
        {shownItems.map(renderToolRow)}
        {hiddenCount > 0 && (
          <button
            type="button"
            className={styles.more}
            aria-expanded={expanded}
            onClick={() => setExpanded(true)}
          >
            {t("connections.drawer.more", { count: hiddenCount })} ›
          </button>
        )}
        {expanded && items.length > SHOWN && (
          <button
            type="button"
            className={styles.more}
            aria-expanded={expanded}
            onClick={() => setExpanded(false)}
          >
            {t("connections.drawer.less")}
          </button>
        )}
        {!tools.loading && !tools.error && !items.length && (
          <SettingsLine>{t("connections.drawer.noTools")}</SettingsLine>
        )}
      </SettingsSection>
      <ConnectorFeedback loading={tools.loading} error={tools.error} retry={tools.refresh} />
      <ConnectorPagination
        previous={tools.previous}
        next={tools.next}
        disabled={tools.loading || disabled}
      />
      {orphanGrants.length > 0 && (
        <SettingsSection title={t("connections.drawer.otherDirectGrants")}>
          {orphanGrants.map((grant) => (
            <SettingsRow
              key={grant.id}
              icon="check"
              tone="green"
              label={labels.title({ tool: grant.tool })}
              note={`${grant.targetName} · ${new Date(grant.createdAt).toLocaleString(toIntlLocale(language))}`}
            >
              <button
                type="button"
                className={styles.inlineRevoke}
                disabled={disabled || grantAction.disabled}
                onClick={() => revokeGrant(grant.id)}
              >
                {t("connections.drawer.revokeShort")}
              </button>
            </SettingsRow>
          ))}
        </SettingsSection>
      )}
      <ConnectorFeedback loading={false} error={grantAction.error} retry={grantsPage.refresh} />
    </>
  );
}

/** Kept exported for any caller that renders per-tool classification rows directly. */
export function ToolKindRows({
  tools,
  product,
  disabled,
  save,
}: {
  tools: ToolPage;
  product: string;
  disabled: boolean;
  save(patch: ToolPatch): void;
}) {
  const { t } = useSettings();
  const labels = useToolLabels(product, tools.value?.items);
  return (
    <>
      {tools.value?.items.map((tool) => {
        const label = labels.title(tool);
        const mode = !tool.enabled ? "disabled" : tool.readOnly ? "read_only" : "confirm_write";
        return (
          <SettingsRow
            key={`${tool.catalogVersion}:${tool.tool}`}
            label={label}
            note={
              tool.readOnlyLocked
                ? t("connectors.toolMode.readOnlyLocked")
                : tool.suggestedReadOnly
                  ? t("connectors.suggested")
                  : undefined
            }
          >
            <SegmentedControl
              label={t("connectors.toolModeFor", { name: label })}
              disabled={disabled || tools.loading || !!tools.error}
              value={mode}
              options={[
                {
                  value: "read_only",
                  label: t("connectors.toolMode.readOnly"),
                  disabled: tool.readOnlyLocked,
                },
                { value: "confirm_write", label: t("connectors.toolMode.confirmWrite") },
                { value: "disabled", label: t("connectors.toolMode.disabled") },
              ]}
              onValueChange={(next) =>
                save({
                  tool: tool.tool,
                  enabled: next !== "disabled",
                  readOnly: next === "read_only",
                })
              }
            />
          </SettingsRow>
        );
      })}
    </>
  );
}
