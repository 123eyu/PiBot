import { AGENT_PRESETS, type AgentPresetId } from "@pibot/external-agents-contract";
import { hostPlatform, useRpc, useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useEffect, useState } from "react";
import styles from "./agents.module.css";

type PresetStatus = "checking" | "installed" | "missing" | "failed";

export function usePresetDetection(presetId?: AgentPresetId, command?: string) {
  const { peer } = useRpc();
  const [revision, setRevision] = useState(0);
  const targetKey = presetId ? `preset:${presetId}` : command ? `cmd:${command}` : "";
  const [result, setResult] = useState<{
    key: string;
    revision: number;
    status: Exclude<PresetStatus, "checking">;
  }>();
  const status: PresetStatus =
    result?.key === targetKey && result.revision === revision ? result.status : "checking";
  useEffect(() => {
    if (!peer || !targetKey) return;
    const controller = new AbortController();
    const params = presetId ? { presetId } : { command: command ?? "" };
    void peer.call("externalAgents.detectPreset", params, { signal: controller.signal }).then(
      ({ installed }) => {
        if (!controller.signal.aborted)
          setResult({ key: targetKey, revision, status: installed ? "installed" : "missing" });
      },
      () => {
        if (!controller.signal.aborted) setResult({ key: targetKey, revision, status: "failed" });
      },
    );
    return () => controller.abort();
  }, [peer, presetId, command, targetKey, revision]);
  return {
    status,
    retry() {
      setRevision((current) => current + 1);
    },
  };
}

export function PresetInstallCard({
  presetId,
  name,
  detection,
}: {
  presetId: AgentPresetId;
  name: string;
  detection: ReturnType<typeof usePresetDetection>;
}) {
  const t = useT();
  const [copyFailed, setCopyFailed] = useState(false);
  const { status, retry } = detection;
  const preset = AGENT_PRESETS[presetId];
  const commands =
    hostPlatform() === "win32" ? (preset.installWindows ?? preset.install) : preset.install;
  const copy = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  };

  if (status === "installed") return null;
  if (status === "checking")
    return (
      <p role="status" className={styles.note}>
        {t("externalAgents.detecting")}
      </p>
    );
  return (
    <section className={styles.createCard}>
      <h2 className={styles.cardTitle}>{t("externalAgents.presets.install", { name })}</h2>
      {status === "failed" ? (
        <p role="alert" className={styles.error}>
          {t("externalAgents.detectFailed")}
        </p>
      ) : (
        <p role="status" className={styles.note}>
          {t(
            presetId === "amp"
              ? "externalAgents.presets.ampAdapter"
              : "externalAgents.presets.installHint",
          )}
        </p>
      )}
      {commands.map((command) => (
        <div className={styles.installCommand} key={command}>
          <code className={styles.mono}>{command}</code>
          <Button variant="secondary" onClick={() => void copy(command)}>
            {t("externalAgents.status.copy")}
          </Button>
        </div>
      ))}
      {copyFailed && (
        <p role="alert" className={styles.error}>
          {t("externalAgents.presets.copyFailed")}
        </p>
      )}
      <div className={styles.presetActions}>
        <a className={styles.link} href={preset.installUrl} target="_blank" rel="noreferrer">
          {t("externalAgents.presets.installLink")} ↗
        </a>
        <Button variant="secondary" onClick={retry}>
          {t("externalAgents.detectAgain")}
        </Button>
      </div>
    </section>
  );
}
