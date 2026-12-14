// Shows a cached external-agent account problem without putting provider errors in the transcript.
import type { AgentAccountStatus } from "@pibot/external-agents-contract";
import { useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import styles from "../chat.module.css";

export function AgentAccountStatusBand({
  name,
  status,
  command,
  onCheck,
  onProfile,
}: {
  name: string;
  status: AgentAccountStatus;
  command: string;
  onCheck: () => void;
  onProfile: () => void;
}) {
  const t = useT();
  if (status.kind === "unknown") return null;
  const login = status.kind === "login_required";
  const loginCommand = command.trim();
  return (
    <div className={`${styles.notice} ${styles.band}`} data-tone="warn" role="status">
      <span>
        {login
          ? loginCommand
            ? t(
                loginCommand === "qwen"
                  ? "externalAgents.status.loginQwen"
                  : "externalAgents.status.login",
                { name, command: loginCommand },
              )
            : t("externalAgents.status.loginManual", { name })
          : status.kind === "version_incompatible"
            ? t("externalAgents.status.version", { name })
            : t("externalAgents.status.quota", { name })}
      </span>
      {login ? (
        loginCommand && (
          <Button onClick={() => void navigator.clipboard.writeText(loginCommand)}>
            {t("externalAgents.status.copy")}
          </Button>
        )
      ) : (
        <Button onClick={onProfile}>{t("externalAgents.status.profile")}</Button>
      )}
      {status.kind !== "version_incompatible" && (
        <Button onClick={onCheck}>{t("externalAgents.status.check")}</Button>
      )}
    </div>
  );
}
