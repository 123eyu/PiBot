import type { ExternalAgentMethodResults } from "@pibot/external-agents-contract";
import { hostPlatform, SettingsRow, SettingsSection, useT } from "@pibot/renderer-kit";
import { Button, Chip, Icon, Switch } from "@pibot/ui";
import styles from "../agents/agents.module.css";
import { readOnlyLabel } from "../agents/shared.tsx";

import { useAgentUnisolated } from "./agent-isolation-state.tsx";
import { RunModeControl } from "./RunModeControl.tsx";

type Info = ExternalAgentMethodResults["externalAgents.bot"];

export function UnisolatedBadge({
  botId,
  compact,
  className,
}: {
  botId: string;
  compact?: boolean;
  className?: string;
}) {
  const t = useT();
  const unisolated = useAgentUnisolated(botId);
  if (!unisolated) return null;
  return (
    <Chip
      tone="warn"
      className={className ?? styles.unisolatedBadge}
      title={t("externalAgents.unisolated.hint")}
    >
      {compact ? (
        <Icon
          name="warning"
          size={11}
          aria-label={t("externalAgents.unisolated.badge")}
          role="img"
        />
      ) : (
        t("externalAgents.unisolated.badge")
      )}
    </Chip>
  );
}

export function AgentIsolation({
  info,
  busy,
  revoke,
  confirm,
  shareMemory,
  changed,
  restart,
}: {
  info: Info;
  busy?: string;
  revoke(): void;
  confirm(): void;
  changed: boolean;
  restart(): void;
  shareMemory(enabled: boolean, scope: "user" | "scoped"): void;
}) {
  const t = useT();
  const { allowances } = info;
  const memory = (
    <>
      <SettingsRow
        icon="user"
        tone="violet"
        label={t("externalAgents.memory.share")}
        note={t("externalAgents.memory.note")}
      >
        <Switch
          label={t("externalAgents.memory.share")}
          checked={info.bot.shareUserMemory === true}
          disabled={!!busy}
          onCheckedChange={(enabled) => shareMemory(enabled, "user")}
        />
      </SettingsRow>
      <SettingsRow
        icon="key"
        tone="violet"
        label={t("externalAgents.memory.scopedShare")}
        note={t("externalAgents.memory.scopedNote")}
      >
        <Switch
          label={t("externalAgents.memory.scopedShare")}
          checked={info.bot.shareScopedMemory === true}
          disabled={!!busy}
          onCheckedChange={(enabled) => shareMemory(enabled, "scoped")}
        />
      </SettingsRow>
    </>
  );
  const windows = hostPlatform() === "win32";
  const sandboxAvailable = info.bot.wslDistro ? !!info.bot.wslSandboxed : !windows;
  const mode = (
    <SettingsSection title={t("externalAgents.create.run")}>
      <div className={styles.stack}>
        <RunModeControl
          unisolated={info.bot.confirmedUnisolated}
          strict={info.strictSandbox === true}
          sandboxAvailable={sandboxAvailable}
          disabled={!!busy}
          change={(next) => (next ? confirm() : revoke())}
        />
        {info.isolation === "unisolated" && (
          <p className={styles.note}>{t("externalAgents.unisolated.hint")}</p>
        )}
        {info.bot.wslDistro && info.isolation === "sandbox" && (
          <p className={styles.note}>
            {t("externalAgents.wsl.sandboxHint", { distro: info.bot.wslDistro })}
          </p>
        )}
        {!sandboxAvailable && info.bot.confirmedUnisolated && (
          <Button variant="pill" loading={busy === "revoke"} disabled={!!busy} onClick={revoke}>
            {t("externalAgents.settings.revoke")}
          </Button>
        )}
        {changed && sandboxAvailable && (
          <>
            <p className={styles.note}>{t("externalAgents.unisolated.next")}</p>
            <Button variant="pill" loading={busy === "restart"} disabled={!!busy} onClick={restart}>
              {t("externalAgents.unisolated.restart")}
            </Button>
          </>
        )}
      </div>
    </SettingsSection>
  );
  return (
    <>
      {mode}
      <SettingsSection title={t("externalAgents.profile.sandbox")}>
        {memory}
        {info.isolation === "sandbox" && (
          <>
            <SettingsRow
              icon="folder"
              tone="amber"
              label={t("externalAgents.profile.canWrite")}
              note={t("externalAgents.create.writeValue")}
            />
            <SettingsRow
              icon="globe"
              tone="blue"
              label={t("externalAgents.profile.canReach")}
              note={
                allowances.network.length
                  ? allowances.network.join(" · ")
                  : t("externalAgents.create.networkNone")
              }
            />
            {!!allowances.modelEndpoints?.length && (
              <SettingsRow
                icon="globe"
                tone="blue"
                label={t("externalAgents.profile.modelEndpoints")}
                note={t("externalAgents.profile.modelEndpointsNote", {
                  list: allowances.modelEndpoints.join(" · "),
                })}
              />
            )}
            <SettingsRow
              icon="key"
              tone="violet"
              label={t("externalAgents.profile.allowed")}
              note={
                // The brain already writes these home-relative paths as `~/…`.
                [
                  ...allowances.readWrite,
                  ...allowances.readOnly.map((path) => readOnlyLabel(path, t)),
                ].join(" · ") || t("externalAgents.create.allowNone")
              }
            >
              {info.isolation === "sandbox" && (
                <Chip tone="ok">{t("externalAgents.settings.sandboxed")}</Chip>
              )}
            </SettingsRow>
          </>
        )}
      </SettingsSection>
    </>
  );
}
