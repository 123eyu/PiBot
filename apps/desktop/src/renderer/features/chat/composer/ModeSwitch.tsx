import type { ExecutionMode } from "@pibot/protocol";
import { useT } from "@pibot/renderer-kit";
import { useExecution } from "../../execution/workspace.tsx";
import styles from "../chat.module.css";
import { ComposerChoice } from "./ComposerChoice.tsx";

export interface ModeSources {
  draftMode?: ExecutionMode;
  onDraftMode?(mode: ExecutionMode): void;
  botId?: string;
  modeControl?: { mode?: ExecutionMode; ready: boolean; change(mode: ExecutionMode): void };
}

/**
 * A group without a shared mode lists its topics by name. Draft and topic mode keep their
 * separate owners so composing a new topic does not update the previous one.
 */
export function ModeSwitch({ draftMode, onDraftMode, botId, modeControl }: ModeSources) {
  const t = useT(),
    workspace = useExecution();
  const topics = botId
    ? workspace?.topics.filter((topic) => topic.botId === botId)
    : workspace?.topics;
  const entries = modeControl
    ? [{ botId: "scope", name: "", mode: modeControl.mode, ready: modeControl.ready }]
    : draftMode
      ? [{ botId: "draft", name: "", mode: draftMode, ready: true }]
      : (topics?.map((topic) => ({
          botId: topic.botId,
          name: topic.name,
          mode: topic.settings?.mode,
          ready: !!topic.settings && !topic.error && !topic.mutating,
        })) ?? []);
  if (!entries.length) return null;
  const change = (topicBotId: string, mode: ExecutionMode) =>
    modeControl
      ? modeControl.change(mode)
      : onDraftMode
        ? onDraftMode(mode)
        : void workspace?.changeMode(topicBotId, mode);
  return (
    <div className={styles.modeSwitch}>
      {entries.map((entry) => (
        <div key={entry.botId} className={styles.modeEntry}>
          {entries.length > 1 && entry.name && (
            <span className={styles.modeName}>{entry.name}</span>
          )}
          <ComposerChoice
            label={entry.name || t("agentWork.messageMode")}
            selectedLabel={t(`execution.${entry.mode ?? "execute"}`)}
            icon={entry.mode === "plan" ? "audit" : "check"}
            value={entry.mode ?? "execute"}
            disabled={!entry.ready}
            options={(["execute", "plan"] as const).map((mode) => ({
              value: mode,
              label: t(`execution.${mode}`),
              detail: t(
                mode === "plan" ? "agentWork.planDescription" : "agentWork.executeDescription",
              ),
            }))}
            choose={(mode) => {
              if (mode === "execute" || mode === "plan") change(entry.botId, mode);
            }}
          />
        </div>
      ))}
    </div>
  );
}
