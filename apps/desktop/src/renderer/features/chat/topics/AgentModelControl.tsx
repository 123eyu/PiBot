import { useAgentOptions } from "@pibot/external-agents/ui";
import { useT } from "@pibot/renderer-kit";
import styles from "../chat.module.css";
import { ComposerChoice } from "../composer/ComposerChoice.tsx";

/**
 * The agent's own model (with its reasoning effort and speed), picked from what it offers, beside the message box (owner 2026-12-14).
 * In a topic the choice applies to it (and becomes the Bot's default for new topics); before the
 * first message it sets the Bot's default, which the new topic then opens with.
 */
export function AgentModelControl({
  botId,
  conversationId,
  disabled,
}: {
  botId: string;
  conversationId?: string;
  disabled?: boolean;
}) {
  const t = useT();
  const { options, change } = useAgentOptions(botId, conversationId);
  const model = options?.model?.options.length ? options.model : undefined;
  // Reasoning effort and speed sit beside the model, as for ordinary Bots; the agent's other
  // settings stay in the profile.
  const quick = (options?.settings ?? []).filter(
    (item) => item.kind !== "other" && item.options.length > 1,
  );
  if (!model && !quick.length) return null;
  const name = (list: { options: { id: string; name: string }[] }, id: string) =>
    list.options.find((option) => option.id === id)?.name ?? id;
  return (
    <div className={styles.modelOverridePickers}>
      {model && (
        <ComposerChoice
          label={t("externalAgents.session.model")}
          selectedLabel={name(model, model.current)}
          icon="bulb"
          value={model.current}
          disabled={disabled}
          options={model.options.map((option) => ({ value: option.id, label: option.name }))}
          choose={(value) => {
            if (value !== model.current) void change({ kind: "model", value });
          }}
        />
      )}
      {quick.map((item) => (
        <ComposerChoice
          key={item.configId}
          label={t(
            item.kind === "effort"
              ? "externalAgents.session.effort"
              : "externalAgents.session.speed",
          )}
          selectedLabel={name(item, item.current)}
          icon={item.kind === "effort" ? "plan" : "bolt"}
          value={item.current}
          disabled={disabled}
          options={item.options.map((option) => ({ value: option.id, label: option.name }))}
          choose={(value) => {
            if (value !== item.current)
              void change({ kind: "config", configId: item.configId, value });
          }}
        />
      ))}
    </div>
  );
}
