import { type Language, pickLocalized, toIntlLocale } from "@pibot/i18n";
import {
  type BuiltinApp,
  CAPABILITIES,
  type CapabilityId,
  CONNECTOR_STARTUP_MAX_SECONDS,
  type Connector,
  type ConnectorAbility,
  type ConnectorAccess,
  ConnectorFailureCodeSchema,
  type PluginInstallation,
} from "@pibot/plugins-contract/full";
import {
  hostPlatform,
  isKeychainErrorKey,
  KeychainErrorCard,
  type Peer,
  PopupMenu,
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useNavigation,
  useRpc,
  useRpcEvent,
  useSettings,
  useWorkspace,
} from "@pibot/renderer-kit";
import { Button, Chip, Icon, OneLineText } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { operationPending, type useConnectorOperations } from "../shell/operations.ts";
import { useConnectorAction, useConnectorPage, useConnectorRead } from "../shell/remote.ts";
import { ConnectionAccessProposal } from "./ConnectionAccessProposal.tsx";
import { ConnectorAccessEditor } from "./ConnectorAccessEditor.tsx";
import { ConnectorDataDestinations } from "./ConnectorDataDestinations.tsx";
import { ConnectorFeedback, OperationStatus } from "./ConnectorFeedback.tsx";
import {
  ConnectorPanel,
  type PanelBreadcrumb,
  type PanelConfirmSheetProps,
} from "./ConnectorPanel.tsx";
import { ConnectorRecentUse } from "./ConnectorRecentUse.tsx";
import { ConnectorRecovery } from "./ConnectorRecovery.tsx";
import { ConnectorSignInNowCard, usePluginSignIn } from "./ConnectorSignIn.tsx";
import {
  connectionFailureCode,
  connectorSwitchChecked,
  runsOutsideSandbox,
} from "./connection-state.ts";
import {
  ConnectionTile,
  DrawerUnderlineTabs,
  NowCard,
  PushStage,
  SecretInput,
  TabStage,
} from "./connections/DrawerParts.tsx";
import drawerStyles from "./connections/drawer.module.css";
import { TokensContent, type TokensSlot } from "./connections/TokensDialog.tsx";
import styles from "./connectors.module.css";
import { NetworkSubPage, RuntimeSubPage, TechDetailsSubPage } from "./details/AdvancedSubPages.tsx";
import { AdvancedTab, type SourceUpdate } from "./details/AdvancedTab.tsx";
import { PluginSettingsFields, usePluginSettings } from "./details/PluginSettings.tsx";
import { ToolsTab } from "./details/ToolsTab.tsx";
import { ImportedSkillAssignment } from "./ImportedSkillAssignment.tsx";
import { builtinAppDescription, connectorName, uninstallPresentation } from "./presentation.ts";

type Operations = ReturnType<typeof useConnectorOperations>;
type Tab = "overview" | "access" | "tools" | "advanced";
type SubPage =
  | { kind: "network" }
  | { kind: "runtime" }
  | { kind: "tech" }
  | { kind: "tokens"; secretName?: string };

const MOVED_HINT_KEY = "pibot.connections.drawerMovedHint.v1";

function shouldShowMovedHint(): boolean {
  try {
    return !localStorage.getItem(MOVED_HINT_KEY);
  } catch {
    // Storage can be unavailable; skip the one-time tip rather than showing it on every open.
    return false;
  }
}

function dismissMovedHintStorage(): void {
  try {
    localStorage.setItem(MOVED_HINT_KEY, "1");
  } catch {
    // Best-effort persistence only.
  }
}

function relativeTime(at: string, language: Language) {
  const seconds = Math.round((Date.parse(at) - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat(toIntlLocale(language), { numeric: "auto" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", 30],
    ["month", 12],
  ];
  let value = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(value) < size) return format.format(value, unit);
    value = Math.round(value / size);
  }
  return format.format(value, "year");
}

/**
 * Unified right-hand details panel for a connection:
 * - Single header (tile · name · status | ⋯ · ×), or breadcrumb when pushed into a sub-page
 * - Persistent outside-sandbox disclosure at top for built-in always-outside plugins
 * - Single prioritized "Now" card (action needed > error > in progress > normal)
 * - Sticky 4-tab bar: Overview · Who can use · Tools · Advanced (default: Overview)
 * - Slide-up bottom confirmation sheet for Delete, Sign out, and Delete program
 */
export function ConnectorDetails({
  id,
  initialSection,
  requestedTarget,
  autoSignIn = false,
  justConnected = false,
  breadcrumb: parentBreadcrumb,
  apps,
  snapshot,
  operations,
  suggestedCapabilities = [],
  abilities,
  uninstallTarget,
  secrets,
  openTokens,
  onRemoved,
  changed,
  close,
}: {
  id: string;
  initialSection?: "access" | "advanced";
  requestedTarget?: { kind: "bot" | "group"; id: string };
  /** For an app from the library: what its tools add up to, each switched as a whole. */
  abilities?: readonly ConnectorAbility[];
  /** Auto-start plugin sign-in right after connecting from AppSetup. */
  autoSignIn?: boolean;
  /** Highlights the panel with a green "Connected" Now card right after setup finishes. */
  justConnected?: boolean;
  /** Provided when pushed from a multi-server plugin package panel. */
  breadcrumb?: { parent: string; onBack(): void };
  apps?: BuiltinApp[];
  snapshot: number;
  operations: Operations;
  suggestedCapabilities?: readonly CapabilityId[];
  /** When this connection belongs to an imported package, uninstall removes it in-panel. */
  uninstallTarget?: {
    installation: PluginInstallation;
    name: string;
    skillCount?: number;
  };
  /** In-panel tokens slot so opening Access tokens pushes in-panel and preserves state on back. */
  secrets?: TokensSlot;
  /** Fallback external tokens opener when secrets slot is not supplied. */
  openTokens?(secretName?: string): void;
  /** Called after an imported package finishes uninstalling. */
  onRemoved?(name: string): void;
  changed(): void;
  close(): void;
}) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const navigation = useNavigation();
  const workspace = useWorkspace();
  const bodyRef = useRef<HTMLDivElement>(null);
  const savedScroll = useRef(0);

  const load = useCallback(
    (peer: Peer, signal: AbortSignal) => peer.call("connectors.get", { id }, { signal }),
    [id],
  );
  const detail = useConnectorRead(load);
  useRpcEvent("connectors.changed", (event) => {
    if (event.connectorId === id) detail.refresh();
  });
  const catalog = useConnectorRead(
    useCallback(
      (peer: Peer, signal: AbortSignal) =>
        apps ? Promise.resolve({ items: apps }) : peer.call("apps.list", {}, { signal }),
      [apps],
    ),
  );
  const loadTools = useCallback(
    (peer: Peer, signal: AbortSignal, cursor?: string) =>
      peer.call("connectors.tools", { id, cursor, limit: 50 }, { signal }),
    [id],
  );
  const tools = useConnectorPage(loadTools, snapshot);
  const diagnostics = useConnectorRead(
    useCallback(
      (peer: Peer, signal: AbortSignal) => peer.call("connectors.diagnostics", { id }, { signal }),
      [id],
    ),
  );
  const tokens = useConnectorRead(
    useCallback(
      (peer: Peer, signal: AbortSignal) => peer.call("connections.tokens", {}, { signal }),
      [],
    ),
  );
  const lastUse = useConnectorRead(
    useCallback(
      (peer: Peer, signal: AbortSignal) =>
        peer.call("connectors.recentUse", { id, limit: 1 }, { signal }),
      [id],
    ),
  );

  const refreshDetail = detail.refresh;
  const refreshDiagnostics = diagnostics.refresh;
  const refreshTokens = tokens.refresh;
  const refreshLastUse = lastUse.refresh;
  // biome-ignore lint/correctness/useExhaustiveDependencies: All connector events retire the selected detail snapshot.
  useEffect(() => {
    refreshDetail();
    refreshDiagnostics();
    refreshTokens();
    refreshLastUse();
  }, [snapshot, refreshDetail, refreshDiagnostics, refreshTokens, refreshLastUse]);
  useRpcEvent("chat.done", refreshLastUse);
  useRpcEvent("connectors.changed", (event) => {
    if (event.connectorId === id && (event.status === "needs_auth" || event.status === "error"))
      setAuthorization(undefined);
  });

  const refresh = useCallback(() => {
    detail.refresh();
    diagnostics.refresh();
    tools.refresh();
    tokens.refresh();
    changed();
  }, [changed, detail, diagnostics, tokens, tools]);

  const action = useConnectorAction(refresh);
  const connector = detail.value?.connector;
  const pluginSettings = usePluginSettings(connector?.pluginInstallationId, snapshot);
  const name = connector
    ? connectorName(connector, catalog.value?.items ?? [], language, t)
    : t("connectors.title");
  const app = catalog.value?.items.find((row) => row.id === connector?.appId);
  const localApp = app?.category === "local";

  const [tab, setTab] = useState<Tab>(
    initialSection === "advanced"
      ? "advanced"
      : initialSection === "access" || requestedTarget
        ? "access"
        : "overview",
  );
  const [subPage, setSubPage] = useState<SubPage>();
  const [confirmKind, setConfirmKind] = useState<"delete" | "signOut" | "removeRuntime">();
  const [showMovedHint, setShowMovedHint] = useState(shouldShowMovedHint);

  const pushSubPage = (next: SubPage) => {
    savedScroll.current = bodyRef.current?.scrollTop ?? 0;
    setSubPage(next);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  };
  const popSubPage = () => {
    setSubPage(undefined);
    requestAnimationFrame(() => {
      if (bodyRef.current) bodyRef.current.scrollTop = savedScroll.current;
    });
  };

  const connectionFailed =
    connector && ["needs_setup", "needs_auth", "error"].includes(connector.status);
  const failure = ConnectorFailureCodeSchema.safeParse(
    connectionFailureCode(connector?.statusDetailCode, detail.value?.auth === "system"),
  );
  const latest = operations.rows
    .filter(
      (row) =>
        row.connectorId === id ||
        (row.connectorId === null && row.installationId === connector?.pluginInstallationId),
    )
    .at(-1);
  const pendingRows = operations.rows.filter(
    (row) =>
      (row.connectorId === id ||
        (row.connectorId === null && row.installationId === connector?.pluginInstallationId)) &&
      operationPending(row),
  );
  const pending = pendingRows.length > 0;
  const [supersededOperation, setSupersededOperation] = useState<string>();
  const blocked = action.disabled || detail.loading || !!detail.error || !connector;
  const disabled = blocked || pending;

  const overlapNames = suggestedCapabilities.flatMap((capabilityId) => {
    const definition = CAPABILITIES.find(({ id: capId }) => capId === capabilityId);
    return definition?.hasBuiltin ? [pickLocalized(definition.name, language)] : [];
  });
  const stopAvailable =
    pending &&
    pendingRows.every(({ operation }) =>
      operation
        ? (operation.kind === "enable" || operation.kind === "restart") &&
          (operation.state === "pending" || operation.state === "running") &&
          operation.phase !== "draining"
        : connector?.status === "starting",
    );
  const stopDisabled = blocked || (pending && !stopAvailable);
  const targetKey = requestedTarget ? `${requestedTarget.kind}:${requestedTarget.id}` : "";
  const [confirmedTarget, setConfirmedTarget] = useState<string>();
  const targetConfirmed = confirmedTarget === targetKey;
  const [authorization, setAuthorization] = useState<{
    authorizationId: string;
    expiresAt: string;
  }>();
  const [token, setToken] = useState("");
  const [sourceUpdate, setSourceUpdate] = useState<SourceUpdate>();

  const pluginSignIn = detail.value?.auth === "plugin" ? detail.value.signIn : undefined;
  const signInController = usePluginSignIn({
    connectorId: id,
    enabled: Boolean(pluginSignIn && connector?.enabled),
    autoStart: autoSignIn,
    known:
      connector?.signInStatus === "signed_in" ||
      (connector?.signInStatus && connector.status === "needs_auth")
        ? connector.signInStatus
        : undefined,
    changed: refresh,
    attempted: () => setSupersededOperation(latest?.id),
  });

  // Track uninstall completion when removing an imported package from the bottom confirm sheet.
  const uninstallInfo = uninstallTarget
    ? uninstallPresentation(
        uninstallTarget.installation,
        operations.rows,
        connector ? [connector] : [],
      )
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
  // Once uninstall completes, the parent removes the installation from its list, which clears
  // `uninstallTarget` before `uninstallInfo?.removed` can be observed. Close the drawer in both cases.
  const uninstallCompleted =
    Boolean(uninstallInfo?.removed) ||
    trackedUninstallDone ||
    (uninstalling.current !== null && !uninstallTarget);
  useEffect(() => {
    if (!uninstallCompleted || uninstallFinished.current) return;
    uninstallFinished.current = true;
    const removedName = uninstallTarget?.name ?? uninstalling.current?.name ?? name;
    uninstalling.current = null;
    setConfirmKind(undefined);
    onRemoved?.(removedName);
    close();
  }, [close, name, onRemoved, uninstallCompleted, uninstallTarget]);

  const updateFromSource = async (confirmed: boolean) => {
    if (!connector || disabled) return;
    const result = await action.run(
      (peer, signal) =>
        peer.call(
          "connectors.updateFromSource",
          {
            id,
            expectedRevision: connector.revision,
            confirmed,
            ...(confirmed && sourceUpdate?.sourceDigest
              ? { expectedDigest: sourceUpdate.sourceDigest }
              : {}),
          },
          { signal },
        ),
      330_000,
    );
    if (!result) {
      setSourceUpdate(undefined);
      return;
    }
    if (result.state === "preview") setSourceUpdate(result);
    else if (result.state === "source_not_found") setSourceUpdate(result);
    else if (result.state === "updated") {
      setSourceUpdate(result);
      refresh();
    }
  };

  useEffect(() => {
    if (connector?.status === "ready" || connector?.status === "idle") setAuthorization(undefined);
  }, [connector?.status]);

  const authorize = async (useKey = false) => {
    if (!connector || action.disabled) return;
    const submitted = useKey ? token.trim() : "";
    setToken("");
    const result = await action.run((peer, signal) =>
      peer.call(
        "connectors.authorize",
        {
          id,
          expectedRevision: connector.revision,
          ...(submitted ? { token: submitted } : {}),
        },
        { signal },
      ),
    );
    if (result && !submitted) setAuthorization(result);
  };

  const replaceToken = async (tokenName: string, value: string) => {
    if (!connector) return false;
    const result = await action.run((peer, signal) =>
      peer.call(
        "connectors.authorize",
        { id, expectedRevision: connector.revision, token: value, tokenName },
        { signal },
      ),
    );
    return !!result;
  };

  const [waitingNative, setWaitingNative] = useState(false);
  const lifecycle = async (kind: "enable" | "disable" | "restart" | "disconnect") => {
    const gate = kind === "enable" || kind === "restart" ? disabled : stopDisabled;
    if (!connector || gate) return;
    const mayConfirm =
      (kind === "enable" || kind === "restart") &&
      (hostPlatform() === "win32" || connector.outsideSandbox);
    setWaitingNative(mayConfirm);
    const value = await action.run(
      (peer, signal) => {
        const params = { id, expectedRevision: connector.revision };
        if (kind === "enable" || kind === "disable")
          return peer.call(
            "connectors.setEnabled",
            { ...params, enabled: kind === "enable" },
            { signal },
          );
        return peer.call(
          kind === "restart" ? "connectors.restart" : "connectors.disconnect",
          params,
          { signal },
        );
      },
      mayConfirm ? 330_000 : 30_000,
    );
    setWaitingNative(false);
    if (value) {
      operations.track(value.operationId, connector.pluginInstallationId, id);
      if (kind === "disconnect") {
        setConfirmKind(undefined);
        close();
      }
    }
  };

  const runUninstall = () => {
    if (!uninstallTarget) return;
    const target = uninstallTarget;
    uninstalling.current = { id: target.installation.id, name: target.name };
    void action
      .run((peer, signal) =>
        peer.call(
          "plugins.uninstall",
          {
            installationId: target.installation.id,
            expectedRevision: target.installation.revision,
          },
          { signal },
        ),
      )
      .then((result) => {
        if (result) operations.track(result.operationId, target.installation.id, null);
        else uninstalling.current = null;
      });
  };

  const setOutsideSandbox = async (enabled: boolean) => {
    if (!connector || disabled) return;
    setWaitingNative(enabled);
    const value = await action.run(
      (peer, signal) =>
        peer.call(
          "connectors.setOutsideSandbox",
          { id, expectedRevision: connector.revision, enabled },
          { signal },
        ),
      enabled ? 330_000 : 30_000,
    );
    setWaitingNative(false);
    if (value?.operationId) operations.track(value.operationId, connector.pluginInstallationId, id);
  };

  const saveStartup = async (seconds: number | null, retry = false) => {
    if (!connector || disabled) return;
    const mayConfirm = retry && (hostPlatform() === "win32" || connector.outsideSandbox);
    setWaitingNative(mayConfirm);
    const result = await action.run(
      async (peer, signal) => {
        const saved = await peer.call(
          "connectors.update",
          { id, expectedRevision: connector.revision, startupTimeoutSec: seconds },
          { signal },
        );
        if (!retry) return undefined;
        const params = { id, expectedRevision: saved.revision };
        if (connector.outsideSandbox && hostPlatform() !== "win32")
          return peer.call(
            "connectors.setOutsideSandbox",
            { ...params, enabled: true },
            { signal },
          );
        return peer.call("connectors.restart", params, { signal });
      },
      mayConfirm ? 330_000 : 30_000,
    );
    setWaitingNative(false);
    if (result?.operationId)
      operations.track(result.operationId, connector.pluginInstallationId, id);
  };

  const currentWait = detail.value?.startup?.seconds;
  const retryWithMoreTime =
    currentWait !== undefined && currentWait < CONNECTOR_STARTUP_MAX_SECONDS
      ? () => void saveStartup(Math.min(CONNECTOR_STARTUP_MAX_SECONDS, currentWait + 60), true)
      : undefined;

  const authorizeInline =
    !authorization &&
    detail.value?.canAuthorizeInBrowser &&
    (connector?.status === "needs_auth" || (failure.success && failure.data === "auth_required"));
  const canEnterKey = detail.value?.canAddRemoteKey && connector?.status === "needs_auth";
  const showTokenInput = !!(detail.value?.canReplaceCredential || canEnterKey);

  const update = (
    patch: {
      networkDomains?: string[];
      access?: ConnectorAccess;
      confirmationMode?: Connector["confirmationMode"];
      identity?: Connector["identity"];
      tools?: { tool: string; enabled: boolean; readOnly: boolean }[];
    },
    resolveAccess?: (peer: Peer, signal: AbortSignal) => Promise<ConnectorAccess>,
  ) => {
    if (!connector || disabled) return Promise.resolve(undefined);
    return action.run(async (peer, signal) =>
      peer.call(
        "connectors.update",
        {
          id,
          expectedRevision: connector.revision,
          ...patch,
          ...(resolveAccess ? { access: await resolveAccess(peer, signal) } : {}),
        },
        { signal },
      ),
    );
  };

  const ownTokens = (tokens.value?.items ?? []).filter((row) => row.connectorId === id);
  const toolItems = tools.value?.items ?? [];
  const access = detail.value?.access;
  const bots = workspace.bots.filter((bot) => !bot.archivedAt);
  const groups = workspace.groups.filter((group) => !group.archivedAt);
  const accessCount = !access
    ? undefined
    : access.mode === "all"
      ? bots.length
      : access.mode === "selected"
        ? access.bots.length + access.groups.length
        : undefined;
  const sep = language === "zh" ? "、" : ", ";
  const assignedNames = !access
    ? []
    : access.mode === "all"
      ? bots.map((bot) => bot.name)
      : access.mode === "selected"
        ? [
            ...bots.filter((bot) => access.bots.includes(bot.id)).map((bot) => bot.name),
            ...groups
              .filter((group) => access.groups.includes(group.id))
              .map((group) => group.name),
          ]
        : [];
  const whoSummary = !access
    ? undefined
    : access.mode === "all"
      ? t("connections.drawer.usedByAll")
      : assignedNames.length > 0
        ? t("connections.drawer.usedByNames", {
            names: assignedNames.slice(0, 3).join(sep) + (assignedNames.length > 3 ? "…" : ""),
          })
        : t("connections.drawer.usedByNone");

  const healthy = connector?.status === "ready" || connector?.status === "idle";
  const alwaysOutside =
    diagnostics.value?.outsideSandbox === "always" || app?.outsideSandbox === "always";
  const outsideNoticeText =
    (detail.value?.outsideSandboxNotice
      ? pickLocalized(detail.value.outsideSandboxNotice, language)
      : undefined) ??
    (app?.outsideSandboxNotice ? pickLocalized(app.outsideSandboxNotice, language) : undefined) ??
    t("connectors.outsideSandbox.alwaysFallback", { name });
  const privacyNoticeText =
    (detail.value?.privacyNotice
      ? pickLocalized(detail.value.privacyNotice, language)
      : undefined) ?? (app?.privacyNotice ? pickLocalized(app.privacyNotice, language) : undefined);

  const liveSignInState = signInController.status?.state ?? connector?.signInStatus;
  const statusChip = connector && (
    <Chip
      className={drawerStyles.statusChip}
      tone={
        liveSignInState === "signed_in"
          ? "ok"
          : liveSignInState === "reauth_required"
            ? "warn"
            : liveSignInState === "signed_out"
              ? "neutral"
              : healthy
                ? "ok"
                : connectionFailed
                  ? "warn"
                  : connector.status === "disabled"
                    ? "neutral"
                    : "blue"
      }
    >
      {(liveSignInState === "signed_in" || (!pluginSignIn && healthy)) && (
        <Icon name="check" size={11} strokeWidth={3} />
      )}
      {t(
        pluginSignIn &&
          (liveSignInState === "signed_in" ||
            liveSignInState === "signed_out" ||
            liveSignInState === "reauth_required")
          ? `connectors.signIn.status.${liveSignInState}`
          : connector.status === "idle"
            ? "connectors.status.idle"
            : healthy
              ? "connections.drawer.status.ok"
              : connectionFailed
                ? "connections.drawer.status.failed"
                : connector.status === "disabled"
                  ? "connections.drawer.status.off"
                  : `connectors.status.${connector.status}`,
      )}
    </Chip>
  );

  const used = lastUse.value?.items[0]?.at;
  const appShortDesc = app ? builtinAppDescription(app, language, t) : undefined;
  const subtitleText = [
    appShortDesc,
    whoSummary,
    lastUse.value &&
      (used ? t("connections.drawer.lastUsed", { time: relativeTime(used, language) }) : undefined),
  ]
    .filter(Boolean)
    .join(" · ");

  const handleOpenTokens = (secretName?: string) => {
    if (secrets) pushSubPage({ kind: "tokens", secretName });
    else openTokens?.(secretName);
  };

  const canDelete = Boolean(uninstallTarget || (connector && !localApp) || localApp);

  // Build single prioritized "Now" card: Action needed > Error > In progress > Normal.
  const renderNowCard = () => {
    if (!connector) return null;
    if (waitingNative) {
      return (
        <NowCard
          tone="info"
          icon="shield"
          role="status"
          title={t("connectors.nativeConfirmationWaiting")}
        />
      );
    }
    // Priority 1a: Plugin QR sign-in card (installing, pending QR, scanned, expired, reauth, error, or just signed in).
    if (pluginSignIn && connector.enabled) {
      const signInCard = (
        <ConnectorSignInNowCard
          controller={signInController}
          name={name}
          signIn={pluginSignIn}
          documentationUrl={app?.modes.find((mode) => mode.auth === "plugin")?.documentationUrl}
          disabled={blocked}
          onRequestRemoveRuntime={() => setConfirmKind("removeRuntime")}
          onViewTechDetails={() => pushSubPage({ kind: "tech" })}
        />
      );
      const needsSignInNow =
        signInController.loading ||
        signInController.requestingQr ||
        signInController.justSignedIn ||
        (signInController.status && signInController.status.state !== "signed_in");
      if (needsSignInNow) return signInCard;
    }
    // Priority 1b: Outside-sandbox reconfirm needed.
    if (diagnostics.value?.needsReconfirm && !diagnostics.value.lastFailure) {
      return (
        <NowCard
          tone="warn"
          icon="shield"
          role="status"
          title={t("connectors.outsideSandbox.title")}
          note={t("connectors.outsideSandbox.reconfirm")}
          actions={
            <Button
              variant="primary"
              disabled={disabled}
              onClick={() => void setOutsideSandbox(true)}
            >
              <OneLineText>{t("connectors.recovery.reconfirm")}</OneLineText>
            </Button>
          }
        />
      );
    }
    // Priority 1c: Missing credentials / OAuth / token entry.
    const needsCredentials =
      (connector.status === "needs_auth" ||
        connector.status === "needs_setup" ||
        connector.status === "disabled") &&
      (showTokenInput ||
        authorizeInline ||
        (detail.value?.auth === "oauth" && !authorizeInline) ||
        !!authorization);
    if (needsCredentials) {
      return (
        <NowCard
          tone="danger"
          icon="key"
          role="status"
          title={t("connections.drawer.missingTokenTitle")}
          note={
            authorizeInline && detail.value?.hasSavedOAuth
              ? t("connectors.recovery.oauthRenewal")
              : t("connections.drawer.missingTokenNote")
          }
          link={
            <button
              type="button"
              className={drawerStyles.inlineLinkButton}
              onClick={() => pushSubPage({ kind: "tech" })}
            >
              {t("connections.drawer.viewTechDetails")} ›
            </button>
          }
        >
          {showTokenInput && (
            <label className={drawerStyles.field} htmlFor={`token-${id}`} style={{ padding: 0 }}>
              <span className={drawerStyles.fieldLabel}>{t("connectors.appToken")}</span>
              <span className={drawerStyles.inputBox}>
                <Icon name="key" size={16} />
                <SecretInput
                  id={`token-${id}`}
                  label={t("connectors.appToken")}
                  value={token}
                  disabled={action.disabled}
                  onChange={setToken}
                />
              </span>
              <span className={drawerStyles.fieldNote}>{t("connections.drawer.secretNote")}</span>
            </label>
          )}
          <div className={drawerStyles.inlineActions} style={{ justifyContent: "flex-start" }}>
            {authorization ? (
              <>
                <span role="status" className={drawerStyles.fieldNote}>
                  {t("connectors.authorizing")}
                </span>
                <Button
                  variant="secondary"
                  disabled={action.disabled}
                  onClick={() =>
                    void action.run(async (peer, signal) => {
                      await peer.call(
                        "connectors.cancelAuthorization",
                        { authorizationId: authorization.authorizationId },
                        { signal },
                      );
                      setAuthorization(undefined);
                    })
                  }
                >
                  <OneLineText>{t("connectors.cancelAuth")}</OneLineText>
                </Button>
              </>
            ) : authorizeInline ? (
              <Button disabled={action.disabled} onClick={() => void authorize()}>
                <OneLineText>{t("connectors.recovery.authorize")}</OneLineText>
              </Button>
            ) : (
              <Button
                disabled={action.disabled || (showTokenInput && !token.trim())}
                onClick={() => void authorize(showTokenInput)}
              >
                <OneLineText>
                  {t(canEnterKey ? "connectors.recovery.saveRemoteKey" : "connectors.reauthorize")}
                </OneLineText>
              </Button>
            )}
            {!!detail.value?.sharedSecretNames?.length && (secrets || openTokens) && (
              <Button
                variant="secondary"
                onClick={() => handleOpenTokens(detail.value?.sharedSecretNames?.[0])}
              >
                <OneLineText>{t("connections.drawer.fillTokenNow")}</OneLineText>
              </Button>
            )}
          </div>
        </NowCard>
      );
    }
    // Priority 1d: Blocked network site waiting for allow/reset.
    const blockedSite =
      detail.value?.blockedRemoteSite ?? detail.value?.blockedNetworkSites?.[0]?.host;
    if (blockedSite) {
      const blockedEntry = detail.value?.blockedNetworkSites?.find((s) => s.host === blockedSite);
      return (
        <NowCard
          tone="warn"
          icon="globe"
          role="status"
          title={t("connectors.network.blocked", { host: blockedSite })}
          note={
            blockedEntry
              ? t(`connectors.network.reason.${blockedEntry.reason}`)
              : t("connectors.failure.website_approval_required")
          }
          actions={
            <>
              <Button
                variant="primary"
                disabled={disabled}
                onClick={() =>
                  void action.run((peer, signal) =>
                    peer.call(
                      "connectors.network.resolve",
                      { id, host: blockedSite, action: "allow" },
                      { signal },
                    ),
                  )
                }
              >
                <OneLineText>{t("connectors.network.allow")}</OneLineText>
              </Button>
              <Button variant="secondary" onClick={() => pushSubPage({ kind: "network" })}>
                <OneLineText>{t("connections.drawer.sitesRow")}</OneLineText>
              </Button>
            </>
          }
        />
      );
    }
    // Priority 2: Error (keychain / RPC error / start failure / connection failed).
    const activeError = detail.error ?? action.error;
    if (activeError) {
      return isKeychainErrorKey(activeError) ? (
        <KeychainErrorCard onRetry={refresh} busy={action.busy} />
      ) : (
        <NowCard
          tone="danger"
          icon="warning"
          role="alert"
          title={t("connections.drawer.errorTitle")}
          note={t(activeError)}
          actions={
            <Button variant="secondary" onClick={refresh}>
              <OneLineText>{t("common.retry")}</OneLineText>
            </Button>
          }
        />
      );
    }
    if (connectionFailed && !(pluginSignIn && connector.status === "needs_auth")) {
      const diag = diagnostics.value;
      const lastFailure = diag?.lastFailure;
      if (diag && lastFailure) {
        const missing = lastFailure.reason === "command_not_found";
        const launcher = missing ? lastFailure.launcher : undefined;
        const launcherIssue = lastFailure.launcherIssue;
        const reasonNote = t(
          launcher && launcherIssue
            ? `connectors.startFailure.launcherIssue.${launcherIssue}`
            : launcher
              ? `connectors.startFailure.launcher.${launcher}`
              : `connectors.startFailure.reason.${lastFailure.reason}`,
          { program: launcher ?? "" },
        );
        return (
          <NowCard
            tone="danger"
            icon="warning"
            role="alert"
            title={t("connections.drawer.errorTitle")}
            note={reasonNote}
            link={
              <button
                type="button"
                className={drawerStyles.inlineLinkButton}
                onClick={() => pushSubPage({ kind: "tech" })}
              >
                {t("connections.drawer.viewTechDetails")} ›
              </button>
            }
          >
            <div className={drawerStyles.nowActions} style={{ paddingInlineStart: 0 }}>
              <ConnectorRecovery
                key={`${id}:${connector.revision}`}
                diagnostics={diag}
                disabled={disabled}
                askRunAsMe={() => void setOutsideSandbox(true)}
                retry={() => void lifecycle("restart")}
                retryWithMoreTime={retryWithMoreTime}
              />
              {lastFailure.reason === "sandbox_start_failed" && (
                <Button variant="secondary" onClick={() => navigation.openSettings("permissions")}>
                  <OneLineText>{t("settings.permissions")}</OneLineText>
                </Button>
              )}
              {!!detail.value?.sharedSecretNames?.length && (secrets || openTokens) && (
                <Button
                  variant="secondary"
                  onClick={() => handleOpenTokens(detail.value?.sharedSecretNames?.[0])}
                >
                  <OneLineText>{t("connections.drawer.fillTokenNow")}</OneLineText>
                </Button>
              )}
            </div>
          </NowCard>
        );
      }
      return (
        <NowCard
          tone="danger"
          icon="warning"
          role="alert"
          title={t("connections.drawer.errorTitle")}
          note={
            failure.success ? t(`connectors.failure.${failure.data}`) : t("connectors.setupNote")
          }
          actions={
            <>
              {failure.success && failure.data === "timeout" && retryWithMoreTime ? (
                <Button variant="primary" disabled={disabled} onClick={retryWithMoreTime}>
                  <OneLineText>{t("connectors.recovery.extend")}</OneLineText>
                </Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={disabled}
                  onClick={() => void lifecycle("restart")}
                >
                  <OneLineText>{t("connections.drawer.test")}</OneLineText>
                </Button>
              )}
              {!!detail.value?.sharedSecretNames?.length && (secrets || openTokens) && (
                <Button
                  variant="secondary"
                  onClick={() => handleOpenTokens(detail.value?.sharedSecretNames?.[0])}
                >
                  <OneLineText>{t("connections.drawer.fillTokenNow")}</OneLineText>
                </Button>
              )}
            </>
          }
          link={
            <button
              type="button"
              className={drawerStyles.inlineLinkButton}
              onClick={() => pushSubPage({ kind: "tech" })}
            >
              {t("connections.drawer.viewTechDetails")} ›
            </button>
          }
        />
      );
    }
    // Priority 3: In progress (starting / downloading / pending operation).
    const shownOp =
      (latest?.operation?.state === "done" && !latest.unknown) ||
      (latest?.id === supersededOperation && latest?.operation?.state === "error")
        ? undefined
        : latest;
    if (connector.status === "starting" || shownOp) {
      return (
        <NowCard
          tone="info"
          icon="clock"
          role="status"
          title={
            detail.value?.startup?.packageRunner
              ? t("connectors.recovery.downloading")
              : t("connections.drawer.status.busy")
          }
        >
          {shownOp && (
            <OperationStatus
              row={shownOp}
              check={operations.check}
              systemAuth={detail.value?.auth === "system"}
            />
          )}
        </NowCard>
      );
    }
    // Priority 4: Normal highlights (just connected, disabled, or Windows unisolated warning).
    if (justConnected && healthy) {
      const mainBot = bots.find((bot) => bot.isMain) ?? bots[0];
      return (
        <NowCard
          tone="ok"
          icon="check"
          glow
          role="status"
          title={t("connections.drawer.justConnectedTitle")}
          note={
            assignedNames.length > 0
              ? t("connections.drawer.justConnectedNote", {
                  who: assignedNames.slice(0, 3).join(sep),
                })
              : t("connections.drawer.justConnectedNoBots")
          }
          actions={
            assignedNames.length > 0 && mainBot ? (
              <Button
                variant="secondary"
                onClick={() => {
                  close();
                  navigation.navigate({ name: "chat", botId: mainBot.id });
                }}
              >
                <OneLineText>{t("connections.drawer.tryInChat")}</OneLineText>
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => setTab("access")}>
                <OneLineText>{t("connections.drawer.pickBotsNow")}</OneLineText>
              </Button>
            )
          }
        />
      );
    }
    if (connector.status === "disabled") {
      return (
        <NowCard
          tone="neutral"
          icon="power"
          role="status"
          title={t("connections.drawer.pausedTitle")}
          note={t("connections.drawer.pausedNote")}
          actions={
            <Button disabled={disabled} onClick={() => void lifecycle("enable")}>
              <OneLineText>{t("connections.drawer.turnOnNow")}</OneLineText>
            </Button>
          }
        />
      );
    }
    if (hostPlatform() === "win32" && connector.kind === "mcp_stdio" && !alwaysOutside) {
      return (
        <NowCard
          tone="warn"
          icon="shield"
          role="note"
          title={t("connectors.outsideSandbox.badge")}
          note={t("connectors.windowsWarning")}
        />
      );
    }
    return null;
  };

  // Build bottom slide-up confirmation sheet when requested.
  const confirmSheet: PanelConfirmSheetProps | undefined = (() => {
    if (confirmKind === "delete" && connector) {
      const botsAffected =
        assignedNames.length > 0
          ? t("connections.drawer.deleteImpactBots", { who: assignedNames.slice(0, 4).join(sep) })
          : t("connections.drawer.deleteImpactBots", { who: "Bot" });
      return {
        title: t("connections.drawer.deleteTitle", { name }),
        items: [
          {
            icon: "users",
            title: botsAffected,
            note: t("connections.drawer.deleteImpactRunning"),
          },
          {
            icon: "check",
            title: t("connections.drawer.deleteImpactData"),
            note: t("connections.drawer.deleteImpactDataSub"),
          },
          ...(uninstallTarget?.skillCount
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
              <p role="status" className={uninstallInfo.recoverable ? styles.error : styles.note}>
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
        disabled: uninstallTarget
          ? action.disabled || Boolean(uninstallInfo?.pending)
          : stopDisabled,
        onCancel: () => setConfirmKind(undefined),
        onConfirm: () => {
          if (uninstallTarget) runUninstall();
          else void lifecycle("disconnect");
        },
      };
    }
    if (confirmKind === "signOut") {
      return {
        title: t("connections.drawer.signOutTitle", { name }),
        items: [{ icon: "lock", title: t("connections.drawer.signOutNote") }],
        confirmLabel: t("connectors.signIn.action.signOut"),
        danger: true,
        busy: signInController.busy,
        onCancel: () => setConfirmKind(undefined),
        onConfirm: () => {
          void signInController.signOut(false).then(() => setConfirmKind(undefined));
        },
      };
    }
    if (confirmKind === "removeRuntime") {
      return {
        title: t("connections.drawer.removeRuntimeTitle", { name }),
        items: [{ icon: "trash", title: t("connections.drawer.removeRuntimeNote") }],
        confirmLabel: t("connectors.signIn.action.removeRuntime"),
        danger: true,
        busy: signInController.busy,
        onCancel: () => setConfirmKind(undefined),
        onConfirm: () => {
          void signInController.signOut(true).then(() => setConfirmKind(undefined));
        },
      };
    }
    return undefined;
  })();

  const subPageTitle =
    subPage?.kind === "network"
      ? t("connections.drawer.sitesRow")
      : subPage?.kind === "runtime"
        ? t("connections.drawer.whereRuns")
        : subPage?.kind === "tech"
          ? t("connections.drawer.techDetailsRow")
          : subPage?.kind === "tokens"
            ? t("connections.tokens.title")
            : "";

  const activeBreadcrumb: PanelBreadcrumb | undefined = subPage
    ? { parent: name, current: subPageTitle, onBack: popSubPage }
    : parentBreadcrumb
      ? { parent: parentBreadcrumb.parent, current: name, onBack: parentBreadcrumb.onBack }
      : undefined;

  const headerMenu = connector && (
    <PopupMenu label={t("connections.drawer.moreMenu")} icon="more" closeOnAction>
      <button
        type="button"
        className={drawerStyles.toolMenuItem}
        disabled={disabled || connector.status === "starting"}
        onClick={() => void lifecycle("restart")}
      >
        <OneLineText>{t("connections.drawer.test")}</OneLineText>
      </button>
      <button
        type="button"
        className={drawerStyles.toolMenuItem}
        onClick={() => pushSubPage({ kind: "tech" })}
      >
        <OneLineText>{t("connections.drawer.techDetailsRow")}</OneLineText>
      </button>
      {(secrets || openTokens) &&
        (ownTokens.length > 0 || detail.value?.sharedSecretNames?.length) && (
          <button
            type="button"
            className={drawerStyles.toolMenuItem}
            onClick={() => handleOpenTokens(detail.value?.sharedSecretNames?.[0])}
          >
            <OneLineText>{t("connections.tokens.title")}</OneLineText>
          </button>
        )}
      {canDelete && (
        <button
          type="button"
          className={`${drawerStyles.toolMenuItem} ${drawerStyles.toolMenuItemDanger}`}
          disabled={disabled}
          onClick={() => setConfirmKind("delete")}
        >
          <OneLineText>{t("connections.drawer.deleteEllipsis")}</OneLineText>
        </button>
      )}
    </PopupMenu>
  );

  const nowCard = !subPage ? renderNowCard() : null;

  return (
    <ConnectorPanel
      title={name}
      leading={<ConnectionTile name={name} size="sm" />}
      status={
        <>
          {statusChip}
          {connector && (alwaysOutside || runsOutsideSandbox(connector, hostPlatform())) && (
            <Chip tone="warn">{t("connectors.outsideSandbox.badge")}</Chip>
          )}
        </>
      }
      subtitle={subtitleText}
      menu={headerMenu}
      breadcrumb={activeBreadcrumb}
      bodyRef={bodyRef}
      stickyTop={
        connector &&
        !subPage && (
          <DrawerUnderlineTabs<Tab>
            label={name}
            value={tab}
            onChange={setTab}
            tabs={[
              { value: "overview", label: t("connections.drawer.tab.overview") },
              { value: "access", label: t("connections.drawer.tab.access"), count: accessCount },
              {
                value: "tools",
                label: t("connections.drawer.tab.tools"),
                count: tools.value
                  ? `${toolItems.length}${tools.next || tools.previous ? "+" : ""}`
                  : undefined,
              },
              { value: "advanced", label: t("connections.drawer.tab.advanced") },
            ]}
          />
        )
      }
      close={close}
      busy={action.busy}
      dirty={Boolean(token.trim())}
      confirmSheet={confirmSheet}
    >
      {subPage && connector && detail.value ? (
        <PushStage stageKey={subPage.kind}>
          {subPage.kind === "network" && (
            <NetworkSubPage
              detail={detail.value}
              connector={connector}
              disabled={disabled}
              saveDomains={(networkDomains) => void update({ networkDomains })}
              resolveSite={(host, choice) =>
                void action.run((peer, signal) =>
                  peer.call("connectors.network.resolve", { id, host, action: choice }, { signal }),
                )
              }
            />
          )}
          {subPage.kind === "runtime" && (
            <RuntimeSubPage
              connector={connector}
              detail={detail.value}
              diagnostics={diagnostics.value}
              alwaysOutside={alwaysOutside}
              outsideNoticeText={outsideNoticeText}
              disabled={disabled}
              setOutsideSandbox={(enabled) => void setOutsideSandbox(enabled)}
            />
          )}
          {subPage.kind === "tech" && (
            <TechDetailsSubPage
              connector={connector}
              detail={detail.value}
              app={app}
              localApp={localApp}
              tokens={ownTokens}
              diagnostics={diagnostics.value}
              disabled={disabled}
              saveStartup={(seconds) => void saveStartup(seconds)}
            />
          )}
          {subPage.kind === "tokens" && secrets && (
            <TokensContent
              secrets={secrets}
              initialSecret={subPage.secretName}
              close={popSubPage}
              embedded
            />
          )}
        </PushStage>
      ) : (
        <div className={drawerStyles.drawer}>
          {detail.loading && !connector && (
            <ConnectorFeedback loading={detail.loading} error={detail.error} retry={refresh} />
          )}
          {connector && (
            <>
              {/* Persistent top-of-details safety disclosure for built-in plugins running outside the sandbox. */}
              {alwaysOutside && (
                <section className={drawerStyles.alwaysOutsideBanner} role="note">
                  <div className={drawerStyles.alwaysOutsideHead}>
                    <Icon name="shield" size={15} />
                    <span>{t("connectors.outsideSandbox.alwaysTitle")}</span>
                  </div>
                  <p>{outsideNoticeText}</p>
                  {privacyNoticeText && (
                    <p className={drawerStyles.privacyNotice}>
                      <strong>{privacyNoticeText}</strong>
                    </p>
                  )}
                  {!!app?.networkDomains?.length && (
                    <p className={drawerStyles.fieldNote}>
                      {t("connectors.outsideSandbox.endpoints", {
                        domains: app.networkDomains.join(sep),
                      })}
                    </p>
                  )}
                </section>
              )}
              {nowCard}
              {showMovedHint && !alwaysOutside && (
                <div className={drawerStyles.movedHint} role="status">
                  <span>{t("connections.drawer.movedHint")}</span>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      dismissMovedHintStorage();
                      setShowMovedHint(false);
                    }}
                  >
                    <OneLineText>{t("connections.drawer.gotIt")}</OneLineText>
                  </Button>
                </div>
              )}
              <TabStage stageKey={tab}>
                {tab === "overview" && (
                  <>
                    {pluginSignIn && signInController.status?.state === "signed_in" && (
                      <SettingsSection title={t("connections.drawer.accountSection")}>
                        <SettingsRow
                          icon="user"
                          tone="green"
                          label={
                            signInController.status.accountDisplayName ??
                            t("connectors.signIn.signedIn")
                          }
                          note={t("connectors.signIn.status.signed_in")}
                        >
                          <Chip tone="ok">
                            <Icon name="check" size={11} strokeWidth={3} />
                            {t("connectors.signIn.status.signed_in")}
                          </Chip>
                        </SettingsRow>
                      </SettingsSection>
                    )}
                    <ConnectorRecentUse id={id} snapshot={snapshot} />
                    <ConnectorDataDestinations
                      id={id}
                      snapshot={snapshot}
                      localOnly={Boolean(
                        localApp && !alwaysOutside && !app?.networkDomains?.length,
                      )}
                    />
                    {!!detail.value?.sharedSecretNames?.length && (secrets || openTokens) && (
                      <SettingsSection title={t("connections.tokens.title")}>
                        <SettingsRow
                          icon="key"
                          tone="amber"
                          label={detail.value.sharedSecretNames.join(sep)}
                          note={t("connectors.sharedCredentialNote")}
                        >
                          <Button
                            variant="secondary"
                            onClick={() => handleOpenTokens(detail.value?.sharedSecretNames?.[0])}
                          >
                            <OneLineText>{t("connections.tokens.title")}</OneLineText>
                          </Button>
                        </SettingsRow>
                      </SettingsSection>
                    )}
                  </>
                )}
                {tab === "access" &&
                  detail.value &&
                  (requestedTarget && !targetConfirmed && detail.value.access.mode !== "all" ? (
                    <ConnectionAccessProposal
                      key={`${targetKey}:${connector.revision}`}
                      access={detail.value.access}
                      target={requestedTarget}
                      disabled={disabled}
                      confirm={(nextAccess) => {
                        void update({ access: nextAccess }).then((saved) => {
                          if (saved) setConfirmedTarget(targetKey);
                        });
                      }}
                    />
                  ) : (
                    <>
                      <ConnectorAccessEditor
                        access={detail.value.access}
                        disabled={disabled}
                        resolveAndSave={(resolve) => void update({}, resolve)}
                        save={(nextAccess) => {
                          void update({ access: nextAccess });
                        }}
                      />
                      {detail.value.access.mode === "ask_first" && (
                        <SettingsSection>
                          <SettingsRow
                            label={t("connections.drawer.firstUseTitle")}
                            note={t("connections.drawer.firstUseSub")}
                          />
                        </SettingsSection>
                      )}
                    </>
                  ))}
                {tab === "tools" && (
                  <ToolsTab
                    tools={tools}
                    connector={connector}
                    product={connector.name}
                    disabled={disabled}
                    note={
                      overlapNames.length > 0 ? (
                        <SettingsLine>
                          {t("capabilities.builtinOverlap", {
                            capabilities: overlapNames.join(sep),
                          })}
                        </SettingsLine>
                      ) : undefined
                    }
                    canEditIdentity={detail.value?.canEditIdentity === true}
                    saveMode={(confirmationMode) => void update({ confirmationMode })}
                    saveIdentity={(identity) => void update({ identity })}
                    abilities={abilities}
                    save={(patch) => void update({ tools: [patch] })}
                    saveAll={(tools) => void update({ tools })}
                  />
                )}
                {tab === "advanced" && detail.value && (
                  <AdvancedTab
                    connector={connector}
                    detail={detail.value}
                    localApp={localApp}
                    alwaysOutside={alwaysOutside}
                    switchChecked={connectorSwitchChecked(connector)}
                    switchDisabled={
                      !!connectionFailed || (connector.enabled ? stopDisabled : disabled)
                    }
                    toggle={(enabled) => void lifecycle(enabled ? "enable" : "disable")}
                    disabled={disabled}
                    testConnection={() => void lifecycle("restart")}
                    sourceUpdate={sourceUpdate}
                    updateFromSource={
                      detail.value.canUpdateFromSource
                        ? (confirmed) => void updateFromSource(confirmed)
                        : undefined
                    }
                    tokens={ownTokens}
                    replaceToken={replaceToken}
                    settings={
                      pluginSettings.value?.editable ? (
                        <PluginSettingsFields
                          settings={pluginSettings.value}
                          disabled={disabled}
                          changed={() => {
                            pluginSettings.refresh();
                            refresh();
                          }}
                          saved={(operationIds) => {
                            for (const operationId of operationIds)
                              operations.track(operationId, connector.pluginInstallationId, null);
                          }}
                        />
                      ) : undefined
                    }
                    diagnostics={diagnostics.value}
                    accountActions={
                      pluginSignIn
                        ? {
                            signedIn: signInController.status?.state === "signed_in",
                            canRemoveRuntime: Boolean(
                              pluginSignIn.supportsRemoveRuntime &&
                                (signInController.status?.runtimeInstalled ||
                                  signInController.status?.state === "signed_in" ||
                                  signInController.status?.errorCode === "douyin_install_changed"),
                            ),
                            onRequestSignOut: () => setConfirmKind("signOut"),
                            onRequestRemoveRuntime: () => setConfirmKind("removeRuntime"),
                          }
                        : undefined
                    }
                    onOpenNetwork={() => pushSubPage({ kind: "network" })}
                    onOpenRuntime={() => pushSubPage({ kind: "runtime" })}
                    onOpenTech={() => pushSubPage({ kind: "tech" })}
                    skills={
                      !connector.appId ? (
                        <ImportedSkillAssignment
                          installationId={connector.pluginInstallationId}
                          changed={changed}
                        />
                      ) : undefined
                    }
                    onRequestDelete={canDelete ? () => setConfirmKind("delete") : undefined}
                    deleteNote={
                      uninstallTarget
                        ? t("connections.drawer.removeNote")
                        : t("connections.drawer.deleteImpactData")
                    }
                  />
                )}
              </TabStage>
            </>
          )}
          {!peer && <p role="status">{t("connectors.offline")}</p>}
        </div>
      )}
    </ConnectorPanel>
  );
}
