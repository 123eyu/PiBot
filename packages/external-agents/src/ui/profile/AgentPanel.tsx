import { agentDescriptor, type ExternalAgentMethodResults } from "@pibot/external-agents-contract";
import {
  hostPlatform,
  SettingsRow,
  SettingsSection,
  useComboboxText,
  useNavigation,
  useRpc,
  useRpcEvent,
  useT,
} from "@pibot/renderer-kit";
import { Button, Combobox, Icon } from "@pibot/ui";
import { useCallback, useEffect, useState } from "react";
import styles from "../agents/agents.module.css";
import { ConfirmUnisolatedDialog } from "../agents/ConfirmUnisolatedDialog.tsx";
import { errorKey, megabytes } from "../agents/shared.tsx";
import { AGENTS_REVISION } from "../agents/use-agents.ts";
import { AgentIsolation } from "./AgentIsolation.tsx";
import { AgentCommands, AgentSettingsForm, differsFromDefaults } from "./AgentSettings.tsx";
import { useStrictSandbox } from "./agent-isolation-state.tsx";
import { useAgentOptions } from "./use-agent-options.ts";

type Info = ExternalAgentMethodResults["externalAgents.bot"];

/**
 * The agent tab of an agent Bot's panel (maintainers 2026-11-14: "agent 的设置放在这里"): the Bot's
 * defaults for model, mode, effort, speed and the agent's other settings, this topic's own
 * choices, and everything that used to sit in Settings › 外部 Agent for this agent: program and
 * version (detect again, install guide, sign-in command), adapter, sandbox allowances and network
 * list, and on Windows the unisolated confirmation and its revoke.
 */
export function AgentPanel({ botId, conversationId }: { botId: string; conversationId?: string }) {
  const t = useT();
  const combobox = useComboboxText();
  const { peer } = useRpc();
  const { revisions, bumpRevision } = useNavigation();
  const revision = revisions[AGENTS_REVISION] ?? 0;
  const [info, setInfo] = useState<Info>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [modeChanged, setModeChanged] = useState(false);
  const [restarted, setRestarted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const strict = useStrictSandbox();
  useRpcEvent("bots.changed", (event) => {
    if (event.botId === botId) setAttempt((value) => value + 1);
  });
  const windows = (hostPlatform() ?? "darwin") === "win32";
  const defaults = useAgentOptions(botId);
  const topic = useAgentOptions(botId, conversationId, !!conversationId);
  // Maintainers 2026-11-14: the tab edits the Bot's defaults; a topic shows up only while it runs with
  // its own choices (it kept them, or the agent's live session differs).
  const ownChoices = !!conversationId && differsFromDefaults(topic.options, defaults.options);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision, attempt and strict are refetch triggers.
  useEffect(() => {
    if (!peer) return;
    const controller = new AbortController();
    setFailed(false);
    peer
      .call("externalAgents.bot", { botId }, { signal: controller.signal, timeoutMs: 30_000 })
      .then(setInfo)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [peer, botId, revision, attempt, strict]);
  const act = useCallback(
    async (key: string, action: () => Promise<unknown>) => {
      setBusy(key);
      setFailure(undefined);
      try {
        await action();
        bumpRevision(AGENTS_REVISION);
      } catch (error) {
        setFailure(t(errorKey(error)));
      } finally {
        setBusy(undefined);
      }
    },
    [bumpRevision, t],
  );
  if (failed)
    return (
      <p role="alert" className={styles.error}>
        {t("errors.agent_unavailable")}
      </p>
    );
  if (!info)
    return (
      <p role="status" className={styles.note}>
        {t("common.loading")}
      </p>
    );
  const { bot, detected } = info;
  const wslDistro = bot.wslDistro ?? undefined;
  const descriptor = bot.agentId === "custom" ? undefined : agentDescriptor(bot.agentId);
  const name = descriptor?.name ?? bot.name;
  const adapter = descriptor?.launch.kind === "adapter" ? descriptor.launch.adapter : undefined;
  const subject = { agentId: bot.agentId, botId: bot.botId };
  const call = (method: "externalAgents.installAdapter" | "externalAgents.removeAdapter") =>
    peer ? peer.call(method, { agentId: bot.agentId }, { timeoutMs: 600_000 }) : Promise.resolve();
  const formatLogin = (command: string) =>
    wslDistro ? t("externalAgents.wsl.loginCommand", { distro: wslDistro, command }) : command;
  return (
    <div className={styles.stack}>
      {windows && info.isolation !== "sandbox" && (
        <p className={styles.band} data-tone="warn">
          <Icon name="warning" size={16} />
          {wslDistro
            ? t("externalAgents.wsl.unisolatedHint", { distro: wslDistro })
            : t("externalAgents.windows.band")}
        </p>
      )}
      {defaults.notices.includes("codex_command_approvals") && (
        <p className={styles.band} data-tone="warn">
          <Icon name="warning" size={16} />
          {t("externalAgents.codexCommandApprovals", { name: bot.name })}
        </p>
      )}
      <SettingsSection title={t("externalAgents.panel.botDefaults")}>
        <div className={styles.inlineSettings}>
          <AgentSettingsForm
            state={{
              ...defaults,
              // A new default can make the open topic differ: look at it again.
              change: (value) => defaults.change(value).finally(topic.refresh),
            }}
            agentId={bot.agentId}
            botName={bot.name}
            needsConfirmation={defaults.notices.includes("no_ask_mode_reset")}
          />
        </div>
      </SettingsSection>
      {ownChoices && (
        <SettingsSection title={t("externalAgents.panel.thisTopic")}>
          <div className={styles.inlineSettings}>
            <AgentSettingsForm
              state={{
                ...topic,
                change: (value) => topic.change(value).finally(defaults.refresh),
              }}
              agentId={bot.agentId}
              botName={bot.name}
              topic
              needsConfirmation={topic.notices.includes("no_ask_mode_reset")}
            />
          </div>
        </SettingsSection>
      )}
      {!!(topic.options ?? defaults.options)?.commands.length && (
        <SettingsSection title={t("externalAgents.session.commands")}>
          <div className={styles.inlineSettings}>
            <AgentCommands state={topic.options ? topic : defaults} botName={bot.name} />
          </div>
        </SettingsSection>
      )}
      <SettingsSection title={t("externalAgents.profile.program")}>
        <SettingsRow
          icon="terminal"
          tone="blue"
          label={
            wslDistro
              ? `${detected?.version ?? bot.custom?.command ?? name} · ${t("externalAgents.wsl.badge", { distro: wslDistro })}`
              : (detected?.version ?? bot.custom?.command ?? name)
          }
          note={
            detected?.program ??
            info.chosenProgram ??
            (descriptor ? t("externalAgents.profile.programMissing") : "")
          }
        >
          {descriptor && (
            <Button
              variant="pill"
              loading={busy === "detect"}
              disabled={!!busy}
              onClick={() =>
                void act("detect", async () => {
                  await peer?.call(
                    "externalAgents.detect",
                    { refresh: true },
                    { timeoutMs: 90_000 },
                  );
                  setAttempt((value) => value + 1);
                })
              }
            >
              {t("externalAgents.detectAgain")}
            </Button>
          )}
        </SettingsRow>
        {descriptor && ((info.installations?.length ?? 0) > 1 || info.chosenProgram) && (
          <div className={styles.inlineSettings}>
            <Combobox
              {...combobox}
              label={t("externalAgents.profile.chooseProgram")}
              placeholder={t("externalAgents.profile.newestProgram")}
              value={info.chosenProgram ?? ""}
              disabled={!!busy || !peer}
              options={[
                { value: "", label: t("externalAgents.profile.newestProgram") },
                ...(info.chosenProgram && !detected?.installed
                  ? [
                      {
                        value: info.chosenProgram,
                        label: t("externalAgents.profile.programMissing"),
                      },
                    ]
                  : []),
                ...(info.installations ?? []).map(({ program, version }) => ({
                  value: program,
                  label: version ? `${version} · ${program}` : program,
                })),
              ]}
              onValueChange={(value) => {
                if (peer && value !== (info.chosenProgram ?? ""))
                  void act("program", () =>
                    peer.call("externalAgents.chooseProgram", {
                      botId,
                      program: value || null,
                    }),
                  );
              }}
            />
          </div>
        )}
        {descriptor && !detected?.installed && (
          <SettingsRow icon="info" tone="amber" label={t("externalAgents.notFound")}>
            <a
              className={styles.link}
              href={descriptor.installUrl}
              target="_blank"
              rel="noreferrer"
            >
              {t("externalAgents.installHelp")} ↗
            </a>
          </SettingsRow>
        )}
        {descriptor && (
          <SettingsRow
            icon="user"
            tone="green"
            label={t("externalAgents.profile.accountValue", { name })}
            note={`${t("externalAgents.profile.accountNote", { vendor: descriptor.vendor })} · ${t(
              "externalAgents.panel.signIn",
              { command: formatLogin(descriptor.loginCommand) },
            )}`}
          />
        )}
        {descriptor?.id === "qwen" && (
          <SettingsRow icon="info" tone="blue" label={t("externalAgents.status.qwenAuth")} />
        )}
        {descriptor?.deviceLoginCommand &&
          descriptor.deviceLoginCommand !== descriptor.loginCommand && (
            <SettingsRow
              icon="terminal"
              tone="blue"
              label={t("externalAgents.status.remoteLogin")}
              note={formatLogin(descriptor.deviceLoginCommand)}
            >
              <Button
                variant="pill"
                onClick={() =>
                  void navigator.clipboard.writeText(
                    formatLogin(descriptor.deviceLoginCommand ?? ""),
                  )
                }
              >
                {t("externalAgents.status.copy")}
              </Button>
            </SettingsRow>
          )}
        {defaults.accountStatus.kind === "login_required" &&
          (() => {
            const loginCommand = (
              defaults.accountStatus.command ??
              (descriptor ? formatLogin(descriptor.loginCommand) : "")
            ).trim();
            return (
              <SettingsRow
                icon="warning"
                tone="amber"
                label={t("externalAgents.status.loginBadge")}
                note={
                  loginCommand
                    ? t(
                        descriptor?.id === "qwen"
                          ? "externalAgents.status.loginQwen"
                          : "externalAgents.status.login",
                        { name, command: loginCommand },
                      )
                    : t("externalAgents.status.loginManual", { name })
                }
              >
                {loginCommand && (
                  <Button
                    variant="pill"
                    onClick={() => void navigator.clipboard.writeText(loginCommand)}
                  >
                    {t("externalAgents.status.copy")}
                  </Button>
                )}
                <Button
                  variant="pill"
                  loading={busy === "status"}
                  disabled={!!busy}
                  onClick={() =>
                    void act(
                      "status",
                      () =>
                        peer?.call(
                          "externalAgents.checkStatus",
                          { botId, force: true },
                          { timeoutMs: 20_000 },
                        ) ?? Promise.resolve(),
                    )
                  }
                >
                  {t("externalAgents.status.check")}
                </Button>
              </SettingsRow>
            );
          })()}
        {descriptor && defaults.accountStatus.kind === "version_incompatible" && (
          <SettingsRow
            icon="warning"
            tone="amber"
            label={t("externalAgents.status.versionBadge")}
            note={
              descriptor.minimumVersion
                ? t("externalAgents.status.minimum", { version: descriptor.minimumVersion })
                : t("externalAgents.status.version", { name })
            }
          >
            <a
              className={styles.link}
              href={descriptor.installUrl}
              target="_blank"
              rel="noreferrer"
            >
              {t("externalAgents.status.updateGuide")} ↗
            </a>
          </SettingsRow>
        )}
        {adapter && (
          <SettingsRow
            icon="download"
            tone="blue"
            label={`${adapter.name.split("/").at(-1)} ${adapter.version}`}
            note={`${megabytes(adapter.bytes)} · ${
              detected?.adapter?.installed
                ? t("externalAgents.settings.adapterInstalled")
                : t("externalAgents.settings.adapterMissing")
            } · ${t("externalAgents.settings.adapterNote")}`}
          >
            <Button
              variant="pill"
              loading={busy === "adapter"}
              disabled={!!busy}
              onClick={() =>
                void act("adapter", () =>
                  call(
                    detected?.adapter?.installed
                      ? "externalAgents.removeAdapter"
                      : "externalAgents.installAdapter",
                  ),
                )
              }
            >
              {t(
                detected?.adapter?.installed
                  ? "externalAgents.settings.remove"
                  : // The Bot was made with an older pinned adapter: Pi Bot's update brought a new one.
                    bot.adapterVersion && bot.adapterVersion !== adapter.version
                    ? "externalAgents.settings.update"
                    : "externalAgents.settings.download",
              )}
            </Button>
          </SettingsRow>
        )}
      </SettingsSection>
      <AgentIsolation
        info={{ ...info, strictSandbox: strict }}
        busy={busy}
        changed={modeChanged}
        restart={() =>
          void act("restart", async () => {
            if (!peer) return;
            await peer.call("externalAgents.restart", { botId });
            setModeChanged(false);
            setRestarted(true);
            if (conversationId)
              await peer.call("externalAgents.prewarm", { botId, conversationId });
          })
        }
        shareMemory={(enabled, scope) =>
          void act("memory", async () => {
            const result = await peer?.call("externalAgents.setMemorySharing", {
              botId,
              enabled,
              scope,
            });
            if (result)
              setInfo((current) =>
                current
                  ? {
                      ...current,
                      bot: {
                        ...current.bot,
                        [scope === "scoped" ? "shareScopedMemory" : "shareUserMemory"]:
                          result.enabled,
                      },
                    }
                  : current,
              );
          })
        }
        revoke={() =>
          void act("revoke", async () => {
            const result = await peer?.call("externalAgents.revokeUnisolated", subject);
            if (result?.revoked) {
              setModeChanged(true);
              setRestarted(false);
            }
          })
        }
        confirm={() => setConfirming(true)}
      />
      {failure && (
        <p role="alert" className={styles.error}>
          {failure}
        </p>
      )}
      {restarted && (
        <p role="status" className={styles.note}>
          {t("externalAgents.unisolated.restartDone")}
        </p>
      )}
      {confirming && (
        <ConfirmUnisolatedDialog
          name={bot.name}
          needsDanger={info.unisolatedNeedsDangerConfirmation}
          onClose={() => setConfirming(false)}
          onConfirm={async (dangerConfirmed) => {
            if (!peer) return;
            await peer.call("externalAgents.confirmUnisolated", {
              ...subject,
              confirmed: true,
              ...(dangerConfirmed ? { dangerConfirmed } : {}),
            });
            setModeChanged(true);
            setRestarted(false);
            setConfirming(false);
            bumpRevision(AGENTS_REVISION);
          }}
        />
      )}
    </div>
  );
}
