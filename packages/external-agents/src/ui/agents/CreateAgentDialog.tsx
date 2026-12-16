import {
  agentAllowances,
  agentDescriptor,
  type CustomAgent,
  type DetectedAgent,
  type ExternalAgentId,
} from "@pibot/external-agents-contract";
import { AGENT_COLORS } from "@pibot/external-agents-contract/logos";
import { hostPlatform, Overlay, useRpc, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import type { CSSProperties } from "react";
import { useState } from "react";
import { useStrictSandbox } from "../profile/agent-isolation-state.tsx";
import { RunModeControl } from "../profile/RunModeControl.tsx";
import styles from "./agents.module.css";
import { ConfirmUnisolatedDialog } from "./ConfirmUnisolatedDialog.tsx";
import { PresetInstallCard, usePresetDetection } from "./PresetInstallCard.tsx";
import { AgentLogo, agentNoteKey, errorKey, megabytes, readOnlyLabel } from "./shared.tsx";

/**
 * The approved "before you create" card (external-agents.html `create`): who bills, where it can
 * write, what it can reach, what is opened for it, how it runs, and the adapter download. On
 * Windows the same dialog carries the "run unisolated" confirmation (`win-confirm`).
 */
export function CreateAgentDialog({
  agentId,
  detected,
  custom,
  program,
  wsl,
  onClose,
  onBack,
  onCreated,
}: {
  agentId: ExternalAgentId;
  detected?: DetectedAgent;
  custom?: CustomAgent;
  program?: string;
  wsl?: { distro: string; sandboxed: boolean; nodeAvailable?: boolean };
  onClose(): void;
  onBack?(): void;
  onCreated(botId: string): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const presetId = custom?.presetId;
  // Also verify manual custom commands and unverified built-in program overrides before claiming
  // the program is installed or letting Create fail later.
  const commandToCheck = !presetId
    ? (custom?.command ?? (!detected && !wsl ? program : undefined))
    : undefined;
  const needsDetection = !!presetId || !!commandToCheck;
  const presetDetection = usePresetDetection(presetId, commandToCheck);
  const programMissing = needsDetection && presetDetection.status !== "installed";
  const platform = hostPlatform() ?? "darwin";
  const windows = platform === "win32";
  const effectivePlatform = wsl ? "linux" : platform;
  const sandboxAvailable = wsl ? wsl.sandboxed : !windows;
  const accent = agentId === "custom" ? "var(--prim)" : `var(--avatar-${AGENT_COLORS[agentId]})`;
  const descriptor = agentId === "custom" ? undefined : agentDescriptor(agentId);
  const name = custom?.name ?? descriptor?.name ?? "";
  const vendor = descriptor?.vendor ?? t("externalAgents.vendor.custom");
  const allowances = agentAllowances({ id: agentId, custom: custom ?? null }, effectivePlatform);
  const adapter = descriptor?.launch.kind === "adapter" ? descriptor.launch.adapter : undefined;
  const wslNodeMissing = !!wsl && !!adapter && wsl.nodeAvailable === false;
  const download = adapter && !detected?.adapter?.installed;
  const strict = useStrictSandbox();
  const [unisolated, setUnisolated] = useState(false);
  const [confirming, setConfirming] = useState<"isolation" | "danger">();
  const runUnisolated =
    !strict && (!sandboxAvailable ? !!detected?.confirmedUnisolated || unisolated : unisolated);
  const agentNote = agentNoteKey(agentId, "agentNote");
  const sandboxNote = agentNoteKey(agentId, "agentSandboxNote");
  const allowed = [
    ...allowances.readWrite.map((path) => `~/${path}`),
    ...allowances.readOnly.map((path) => readOnlyLabel(path, t)),
    ...(allowances.unixSockets.length ? [t("externalAgents.create.dnsSocket")] : []),
    // macOS: the system certificate service; it fetches intermediate certificates outside the
    // sandbox, a channel the domain list does not cover (a known cost).
    ...(allowances.machLookup.some((service) => service.startsWith("com.apple.trustd")) &&
    platform === "darwin"
      ? [t("externalAgents.create.trustd")]
      : []),
    ...(allowances.localBinding && platform === "darwin"
      ? [t("externalAgents.create.localPorts")]
      : []),
    ...(allowances.pty && platform === "darwin" ? [t("externalAgents.create.pty")] : []),
  ];

  const create = async (dangerConfirmed?: true) => {
    if (!peer || programMissing || wslNodeMissing) return;
    setBusy(true);
    setFailure(undefined);
    try {
      if (download)
        await peer.call("externalAgents.installAdapter", { agentId }, { timeoutMs: 600_000 });
      const { botId } = await peer.call(
        "externalAgents.createBot",
        {
          agentId,
          ...(custom ? { custom } : {}),
          ...(program ? { program } : {}),
          ...(wsl ? { wslDistro: wsl.distro } : {}),
          ...(unisolated && runUnisolated ? { confirmUnisolated: true } : {}),
          ...(dangerConfirmed ? { dangerConfirmed } : {}),
        },
        { timeoutMs: 60_000 },
      );
      onCreated(botId);
    } catch (error) {
      if (dangerConfirmed) throw error;
      if (error instanceof Error && error.message === "agent_unisolated_danger")
        setConfirming("danger");
      else if (error instanceof Error && error.message === "agent_unavailable")
        setFailure(
          t("externalAgents.create.failed", {
            reason: t("externalAgents.create.unavailable", {
              program:
                program ?? custom?.command ?? detected?.program ?? descriptor?.commands[0] ?? name,
            }),
          }),
        );
      else setFailure(t("externalAgents.create.failed", { reason: t(errorKey(error)) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay
      title={t("externalAgents.create.title", { name })}
      titleIcon={<AgentLogo agentId={agentId} />}
      tone="neutral"
      busy={busy}
      close={onClose}
      footer={
        <div className={styles.footerStack}>
          {failure && (
            <p role="alert" className={styles.band} data-tone="danger">
              <Icon name="warning" size={16} />
              <span>{failure}</span>
            </p>
          )}
          <div
            className={styles.footer}
            style={
              {
                "--button-fill": accent,
                "--button-on":
                  agentId === "custom"
                    ? "var(--onPrim)"
                    : agentId === "codex"
                      ? "var(--avatar-eye-gray)"
                      : "var(--on-tone)",
              } as CSSProperties
            }
          >
            <span>
              {descriptor
                ? t("externalAgents.create.footnote", { name })
                : t("externalAgents.create.footnoteCustom")}
            </span>
            <Button variant="secondary" disabled={busy} onClick={onBack ?? onClose}>
              {t(onBack ? "externalAgents.presets.back" : "common.cancel")}
            </Button>
            <Button
              loading={busy}
              disabled={programMissing || wslNodeMissing || (!sandboxAvailable && !runUnisolated)}
              onClick={() => void create()}
            >
              {t(
                download
                  ? "externalAgents.create.downloadAndCreate"
                  : "externalAgents.create.create",
              )}
            </Button>
          </div>
        </div>
      }
    >
      <div
        className={styles.stack}
        style={
          {
            "--form-accent": accent,
          } as CSSProperties
        }
      >
        {!programMissing && (
          <div className={styles.lead}>
            <span>
              {wsl
                ? t("externalAgents.wsl.createSubtitle", {
                    distro: wsl.distro,
                    program: program ?? detected?.version ?? descriptor?.commands[0] ?? "",
                  })
                : t("externalAgents.create.subtitle", {
                    program:
                      program ??
                      detected?.version ??
                      descriptor?.commands[0] ??
                      (custom ? [custom.command, ...custom.args].join(" ") : ""),
                  })}
            </span>
          </div>
        )}
        {wslNodeMissing && wsl && (
          <p className={styles.band} data-tone="warn">
            <Icon name="warning" size={16} />
            {t("externalAgents.wsl.nodeMissing", { distro: wsl.distro, name })}
          </p>
        )}
        {presetId && (
          <>
            <p className={styles.note}>{t("externalAgents.presets.disclaimer")}</p>
            <PresetInstallCard presetId={presetId} name={name} detection={presetDetection} />
          </>
        )}
        {!presetId && commandToCheck && presetDetection.status === "checking" && (
          <p role="status" className={styles.note}>
            {t("externalAgents.detecting")}
          </p>
        )}
        {!presetId && commandToCheck && presetDetection.status === "missing" && (
          <div role="alert" className={styles.band} data-tone="warn">
            <Icon name="warning" size={16} />
            <span>{t("externalAgents.create.programMissing", { program: commandToCheck })}</span>
            <Button variant="secondary" onClick={presetDetection.retry}>
              {t("externalAgents.detectAgain")}
            </Button>
          </div>
        )}
        {!presetId && commandToCheck && presetDetection.status === "failed" && (
          <div role="alert" className={styles.band} data-tone="warn">
            <Icon name="warning" size={16} />
            <span>{t("externalAgents.detectFailed")}</span>
            <Button variant="secondary" onClick={presetDetection.retry}>
              {t("externalAgents.detectAgain")}
            </Button>
          </div>
        )}
        {!sandboxAvailable && !runUnisolated && (
          <>
            <p className={styles.note}>
              {wsl
                ? t("externalAgents.wsl.unisolatedHint", { distro: wsl.distro })
                : t("externalAgents.windows.body", { name })}
            </p>
            <p className={styles.band} data-tone="warn">
              <Icon name="warning" size={16} />
              {t("externalAgents.windows.advice")}
            </p>
          </>
        )}
        <section className={styles.createCard}>
          <h2 className={styles.cardTitle}>{t("externalAgents.create.capabilities")}</h2>
          <dl className={styles.createFacts}>
            <dt>
              <Icon name="user" size={18} />
              {t("externalAgents.create.account")}
            </dt>
            <dd>
              {descriptor
                ? t("externalAgents.create.accountValue", { name, vendor })
                : t("externalAgents.create.accountValueCustom")}
            </dd>
            {/* Without a sandbox there is no write boundary, network list or opened paths to describe. */}
            {sandboxAvailable && !runUnisolated && (
              <>
                <dt>
                  <Icon name="folder" size={18} />
                  {t("externalAgents.create.write")}
                </dt>
                <dd>{t("externalAgents.create.writeValue")}</dd>
                <dt>
                  <Icon name="globe" size={18} />
                  {t("externalAgents.create.network")}
                </dt>
                <dd className={allowances.network.length ? styles.mono : undefined}>
                  {allowances.network.length
                    ? allowances.network.map((domain) => (
                        <span className={styles.tag} key={domain}>
                          {domain}
                        </span>
                      ))
                    : t("externalAgents.create.networkNone")}
                </dd>
                <dt>
                  <Icon name="shield" size={18} />
                  {t("externalAgents.create.allow")}
                </dt>
                <dd className={allowed.length ? styles.mono : undefined}>
                  {allowed.length ? allowed.join(" · ") : t("externalAgents.create.allowNone")}
                </dd>
              </>
            )}
          </dl>
        </section>
        <section className={styles.createCard}>
          <h2 className={styles.cardTitle}>{t("externalAgents.create.run")}</h2>
          <RunModeControl
            strict={strict}
            unisolated={runUnisolated}
            sandboxAvailable={sandboxAvailable}
            disabled={busy}
            change={(next) => {
              if (next) setConfirming("isolation");
              else setUnisolated(false);
            }}
          />
          <p className={styles.note}>
            {/* An agent that does not ask inside Pi Bot's sandbox says so in place of the usual line. */}
            {wsl && sandboxAvailable && !runUnisolated
              ? t("externalAgents.wsl.sandboxHint", { distro: wsl.distro })
              : t(
                  !sandboxAvailable && !runUnisolated
                    ? "externalAgents.create.chooseUnisolated"
                    : runUnisolated
                      ? "externalAgents.unisolated.hint"
                      : (sandboxNote ?? "externalAgents.create.runSandbox"),
                )}
          </p>
        </section>
        {agentNote && (
          <p className={styles.band} data-tone="info">
            <Icon name="info" size={16} />
            {t(agentNote)}
          </p>
        )}
        {descriptor?.codexCommandApprovals && sandboxAvailable && !runUnisolated && (
          <p className={styles.band} data-tone="warn">
            <Icon name="warning" size={16} />
            {t("externalAgents.codexCommandApprovals", { name })}
          </p>
        )}
        {download && adapter && (
          <p className={styles.band} data-tone="info">
            <Icon name="download" size={16} />
            {t("externalAgents.create.adapter", {
              name,
              package: adapter.name.split("/").at(-1) ?? adapter.name,
              version: adapter.version,
              size: megabytes(adapter.bytes),
            })}
          </p>
        )}
        {agentId === "copilot" && platform === "darwin" && !runUnisolated && (
          <p className={styles.note}>{t("externalAgents.create.copilotMacLogin")}</p>
        )}
        {confirming && (
          <ConfirmUnisolatedDialog
            name={name}
            initialDanger={confirming === "danger"}
            onClose={() => setConfirming(undefined)}
            onConfirm={(dangerConfirmed) => {
              if (dangerConfirmed) return create(dangerConfirmed);
              setUnisolated(true);
              setConfirming(undefined);
            }}
          />
        )}
      </div>
    </Overlay>
  );
}
