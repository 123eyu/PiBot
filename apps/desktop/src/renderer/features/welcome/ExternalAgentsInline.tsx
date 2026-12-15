import { useAgents } from "@pibot/external-agents/ui";
import {
  agentDescriptor,
  type DetectedAgent,
  isAgentVersionOld,
  type KnownAgentId,
} from "@pibot/external-agents-contract";
import { AGENT_COLORS, AGENT_LOGOS } from "@pibot/external-agents-contract/logos";
import { failureReasonKey } from "@pibot/i18n";
import { hostPlatform, useRpc, useT } from "@pibot/renderer-kit";
import { Avatar, type AvatarColor, Button, Chip, Icon, OneLineText } from "@pibot/ui";
import { useEffect, useState } from "react";
import styles from "./welcome.module.css";

export interface DetectedInstalledAgent {
  key: string;
  agentId: KnownAgentId;
  program?: string | null;
  version?: string | null;
  adapterInstalled: boolean;
  confirmedUnisolated: boolean;
  wsl?: {
    distro: string;
    sandboxed: boolean;
    nodeAvailable?: boolean;
  };
}

export interface CreatedExternalAgent {
  botId: string;
  key: string;
  id: KnownAgentId;
  name: string;
  avatarImage?: string;
  avatarColor: AvatarColor;
}

export function agentLogo(agentId: KnownAgentId): string | undefined {
  return agentId in AGENT_LOGOS ? AGENT_LOGOS[agentId as keyof typeof AGENT_LOGOS] : undefined;
}

function formatVersion(version: string | null | undefined) {
  if (!version) return undefined;
  const match = /\b[vV]?(\d+\.\d+(?:\.\d+)?)/.exec(version);
  return match?.[1] ? `v${match[1]}` : version.trim();
}

function megabytes(bytes: number) {
  return `${Math.max(0.1, bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Shared installed external-agent list and already-added keys for onboarding Steps 1 and 2. */
export function useInstalledExternalAgents() {
  const externalAgents = useAgents();
  const agents: DetectedInstalledAgent[] = [
    ...externalAgents.agents
      .filter(
        (entry): entry is DetectedAgent & { agentId: KnownAgentId } =>
          entry.agentId !== "custom" &&
          entry.installed &&
          !isAgentVersionOld(entry.version, agentDescriptor(entry.agentId).minimumVersion),
      )
      .map((entry) => ({
        key: entry.agentId,
        agentId: entry.agentId,
        program: entry.program,
        version: entry.version,
        adapterInstalled: Boolean(entry.adapter?.installed),
        confirmedUnisolated: entry.confirmedUnisolated,
      })),
    ...externalAgents.wslAgents
      .filter(
        (entry) =>
          entry.agentId !== "custom" &&
          !isAgentVersionOld(
            entry.version,
            agentDescriptor(entry.agentId as KnownAgentId).minimumVersion,
          ),
      )
      .map((entry) => ({
        key: `wsl:${entry.distro}:${entry.agentId}`,
        agentId: entry.agentId as KnownAgentId,
        program: entry.program,
        version: entry.version,
        adapterInstalled: Boolean(entry.adapter?.installed),
        confirmedUnisolated: entry.confirmedUnisolated,
        wsl: {
          distro: entry.distro,
          sandboxed: entry.sandboxed,
          nodeAvailable: entry.nodeAvailable,
        },
      })),
  ];

  const addedKeys = new Set<string>();
  for (const bot of externalAgents.added) {
    if (bot.agentId === "custom") continue;
    addedKeys.add(bot.wslDistro ? `wsl:${bot.wslDistro}:${bot.agentId}` : bot.agentId);
  }

  return { agents, addedKeys };
}

export interface ExternalAgentsSectionProps {
  agents: readonly DetectedInstalledAgent[];
  addedKeys: ReadonlySet<string>;
  showHeading?: boolean;
  disabled?: boolean;
  onBusyChange?(busy: boolean): void;
  onCreated(agent: CreatedExternalAgent): void;
}

/**
 * Inline external-agent invitation section rendered alongside the built-in helper picker on
 * Welcome Step 2. Supports 1-click inline Add / ✓ Added state, inline adapter installation
 * progress, and inline Windows unisolated confirmation without any modal dialog.
 */
export function ExternalAgentsSection({
  agents,
  addedKeys,
  showHeading = true,
  disabled = false,
  onBusyChange,
  onCreated,
}: ExternalAgentsSectionProps) {
  const t = useT();
  const { peer } = useRpc();
  const [sessionAdded, setSessionAdded] = useState<ReadonlySet<string>>(() => new Set());
  const [adding, setAdding] = useState<{ key: string; phase: "adapter" | "creating" }>();
  const [confirming, setConfirming] = useState<{
    entry: DetectedInstalledAgent;
    danger: boolean;
  }>();
  const [error, setError] = useState<string>();

  const busy = Boolean(adding);
  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  if (!agents.length) return null;

  const platform = hostPlatform() ?? "darwin";
  const windows = platform === "win32";

  const runCreate = async (
    entry: DetectedInstalledAgent,
    confirmUnisolated?: boolean,
    dangerConfirmed?: boolean,
  ) => {
    if (!peer || busy) return;
    const descriptor = agentDescriptor(entry.agentId);
    const adapter = descriptor.launch.kind === "adapter" ? descriptor.launch.adapter : undefined;
    const needsAdapter = Boolean(adapter && !entry.adapterInstalled);
    setError(undefined);
    setAdding({ key: entry.key, phase: needsAdapter ? "adapter" : "creating" });
    try {
      if (needsAdapter) {
        await peer.call(
          "externalAgents.installAdapter",
          { agentId: entry.agentId },
          { timeoutMs: 600_000 },
        );
      }
      setAdding({ key: entry.key, phase: "creating" });
      const { botId } = await peer.call(
        "externalAgents.createBot",
        {
          agentId: entry.agentId,
          ...(entry.program ? { program: entry.program } : {}),
          ...(entry.wsl ? { wslDistro: entry.wsl.distro } : {}),
          ...(confirmUnisolated ? { confirmUnisolated: true as const } : {}),
          ...(dangerConfirmed ? { dangerConfirmed: true as const } : {}),
        },
        { timeoutMs: 60_000 },
      );
      setConfirming(undefined);
      setSessionAdded((prev) => {
        const next = new Set(prev);
        next.add(entry.key);
        return next;
      });
      onCreated({
        botId,
        key: entry.key,
        id: entry.agentId,
        name: descriptor.name,
        avatarImage: agentLogo(entry.agentId),
        avatarColor: AGENT_COLORS[entry.agentId],
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      if (!dangerConfirmed && code === "agent_unisolated_danger") {
        setConfirming({ entry, danger: true });
      } else if (!confirmUnisolated && code === "agent_unconfirmed") {
        setConfirming({ entry, danger: false });
      } else {
        const reasonKey = failureReasonKey(code) ?? "errors.internal";
        setError(t("externalAgents.create.failed", { reason: t(reasonKey) }));
      }
    } finally {
      setAdding(undefined);
    }
  };

  const handleAddClick = (entry: DetectedInstalledAgent) => {
    if (disabled || busy) return;
    const sandboxAvailable = entry.wsl ? entry.wsl.sandboxed : !windows;
    if (!sandboxAvailable && !entry.confirmedUnisolated) {
      setError(undefined);
      setConfirming({ entry, danger: false });
      return;
    }
    void runCreate(entry);
  };

  return (
    <section
      className={styles.externalAgentsSection}
      aria-label={t("welcome.helper.externalTitle")}
      data-welcome-agents
    >
      {showHeading && (
        <header className={styles.externalAgentsHeader}>
          <div className={styles.externalAgentsTitleRow}>
            <h2 className={styles.externalAgentsTitle}>{t("welcome.helper.externalTitle")}</h2>
            <Chip>{t("common.optional")}</Chip>
          </div>
          <p className={styles.inlineSubNote}>
            {t(windows ? "externalAgents.windows.band" : "welcome.helper.externalSubtitle")}
          </p>
        </header>
      )}
      {!showHeading && windows && (
        <p className={styles.inlineSubNote}>{t("externalAgents.windows.band")}</p>
      )}

      <ul className={styles.detectedAgentList}>
        {agents.map((entry) => {
          const descriptor = agentDescriptor(entry.agentId);
          const adapter =
            descriptor.launch.kind === "adapter" ? descriptor.launch.adapter : undefined;
          const needsAdapter = Boolean(adapter && !entry.adapterInstalled);
          const wslNodeMissing = Boolean(
            entry.wsl && adapter && entry.wsl.nodeAvailable === false,
          );
          const isAdded = addedKeys.has(entry.key) || sessionAdded.has(entry.key);
          const isAddingThis = adding?.key === entry.key;
          const isConfirmingThis = confirming?.entry.key === entry.key;
          const versionText = formatVersion(entry.version);

          return (
            <li key={entry.key} className={styles.detectedAgentItem}>
              <div className={styles.detectedAgentRow}>
                <Avatar
                  size={36}
                  label={descriptor.name}
                  image={agentLogo(entry.agentId)}
                  color={AGENT_COLORS[entry.agentId]}
                />
                <div className={styles.detectedAgentInfo}>
                  <div className={styles.detectedAgentNameRow}>
                    <strong>
                      <OneLineText>{descriptor.name}</OneLineText>
                    </strong>
                    {versionText && (
                      <span className={styles.detectedAgentVersion}>{versionText}</span>
                    )}
                    {entry.wsl && (
                      <Chip tone="ok">
                        {t("externalAgents.wsl.badge", { distro: entry.wsl.distro })}
                      </Chip>
                    )}
                    {descriptor.preview && <Chip tone="warn">{t("externalAgents.preview")}</Chip>}
                  </div>
                  <span className={styles.detectedAgentMeta}>
                    {t("welcome.helper.agentBillingNote", { vendor: descriptor.vendor })}
                  </span>
                  {!isAdded && needsAdapter && adapter && (
                    <span className={styles.detectedAgentNote}>
                      {t("welcome.model.agentNeedsAdapter", {
                        size: megabytes(adapter.bytes),
                      })}
                    </span>
                  )}
                  {wslNodeMissing && entry.wsl && (
                    <span className={styles.detectedAgentNote}>
                      {t("externalAgents.wsl.nodeMissing", {
                        distro: entry.wsl.distro,
                        name: descriptor.name,
                      })}
                    </span>
                  )}
                </div>
                <div className={styles.detectedAgentAction}>
                  {isAdded ? (
                    <Chip tone="ok">
                      <Icon name="check" size={12} />
                      {t("welcome.model.agentAddedChip")}
                    </Chip>
                  ) : (
                    <Button
                      variant="secondary"
                      loading={isAddingThis}
                      disabled={disabled || busy || wslNodeMissing || !peer}
                      onClick={() => handleAddClick(entry)}
                    >
                      <OneLineText>
                        {isAddingThis && adding.phase === "adapter"
                          ? t("welcome.model.agentDownloading")
                          : t(
                              needsAdapter
                                ? "welcome.model.agentDownloadAndAdd"
                                : "welcome.model.agentAdd",
                            )}
                      </OneLineText>
                    </Button>
                  )}
                </div>
              </div>

              {isAddingThis && adding.phase === "adapter" && (
                <p className={styles.waitingLine} role="status" aria-live="polite">
                  <span className={styles.spinner} aria-hidden="true" />
                  <span>
                    {t("welcome.model.agentInstallingAdapter", { name: descriptor.name })}
                  </span>
                </p>
              )}

              {isConfirmingThis && confirming && (
                <div
                  className={styles.detectedAgentConfirm}
                  data-tone={confirming.danger ? "danger" : "warn"}
                  role="alert"
                >
                  <div className={styles.statusContent}>
                    <strong>
                      {t(
                        confirming.danger
                          ? "externalAgents.unisolated.dangerTitle"
                          : "externalAgents.windows.title",
                        { name: descriptor.name },
                      )}
                    </strong>
                    <p>
                      {confirming.danger
                        ? t("externalAgents.unisolated.dangerBody", { name: descriptor.name })
                        : entry.wsl
                          ? t("externalAgents.wsl.unisolatedHint", {
                              distro: entry.wsl.distro,
                            })
                          : `${t("externalAgents.windows.body", { name: descriptor.name })} ${t("externalAgents.windows.advice")}`}
                    </p>
                  </div>
                  <div className={styles.inlineActions}>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => setConfirming(undefined)}
                    >
                      <OneLineText>{t("common.cancel")}</OneLineText>
                    </Button>
                    <Button
                      loading={isAddingThis}
                      disabled={busy}
                      onClick={() => void runCreate(entry, true, confirming.danger)}
                    >
                      <OneLineText>
                        {t(
                          confirming.danger
                            ? "externalAgents.unisolated.dangerConfirm"
                            : "externalAgents.create.confirmWindows",
                        )}
                      </OneLineText>
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {error && (
        <div role="alert" className={styles.statusBox} data-tone="warn">
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <p>{error}</p>
          </div>
        </div>
      )}
    </section>
  );
}
