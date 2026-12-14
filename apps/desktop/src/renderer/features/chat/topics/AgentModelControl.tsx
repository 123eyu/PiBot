import { useAgentOptions } from "@pibot/external-agents/ui";
import { useT } from "@pibot/renderer-kit";
import { ComposerChoice } from "../composer/ComposerChoice.tsx";

/**
 * The agent's own model, picked from what it offers, beside the message box (owner 2026-12-14).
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
  const model = options?.model;
  if (!model?.options.length) return null;
  const current = model.options.find((option) => option.id === model.current);
  return (
    <ComposerChoice
      label={t("externalAgents.session.model")}
      selectedLabel={current?.name ?? model.current}
      icon="bulb"
      value={model.current}
      disabled={disabled}
      options={model.options.map((option) => ({ value: option.id, label: option.name }))}
      choose={(value) => {
        if (value !== model.current) void change({ kind: "model", value });
      }}
    />
  );
}
