import { useAgentOptions } from "@pibot/external-agents/ui";
import { useT } from "@pibot/renderer-kit";
import styles from "../chat.module.css";
import { ComposerChoice } from "../composer/ComposerChoice.tsx";
import { ThinkingBars } from "./ModelOverrideControl.tsx";

const NAMED_EFFORT_STRENGTH: Record<string, number> = {
  off: 0,
  none: 0,
  disabled: 0,
  "0": 0,
  minimal: 1,
  min: 1,
  low: 2,
  medium: 3,
  med: 3,
  default: 3,
  normal: 3,
  balanced: 3,
  high: 4,
  xhigh: 5,
  extra_high: 5,
  extrahigh: 5,
  very_high: 5,
  veryhigh: 5,
  max: 5,
  maximum: 5,
};

function effortStrength(
  options: readonly { id: string; name: string }[],
  id: string,
  name?: string,
): number {
  for (const raw of [id, name]) {
    const key = raw
      ?.trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (key && key in NAMED_EFFORT_STRENGTH) return NAMED_EFFORT_STRENGTH[key] as number;
  }
  const index = options.findIndex((option) => option.id === id);
  if (index < 0) return -1;
  if (options.length <= 1) return 3;
  return Math.max(1, Math.min(5, Math.round(1 + (index / (options.length - 1)) * 4)));
}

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
      {quick.map((item) => {
        const isEffort = item.kind === "effort";
        const currentName = name(item, item.current);
        return (
          <ComposerChoice
            key={item.configId}
            label={t(isEffort ? "externalAgents.session.effort" : "externalAgents.session.speed")}
            selectedLabel={currentName}
            {...(isEffort
              ? {
                  marker: (
                    <ThinkingBars
                      strength={effortStrength(item.options, item.current, currentName)}
                    />
                  ),
                }
              : { icon: "bolt" as const })}
            value={item.current}
            disabled={disabled}
            options={item.options.map((option) => ({
              value: option.id,
              label: option.name,
              ...(isEffort
                ? {
                    marker: (
                      <ThinkingBars
                        strength={effortStrength(item.options, option.id, option.name)}
                      />
                    ),
                  }
                : {}),
            }))}
            choose={(value) => {
              if (value !== item.current)
                void change({ kind: "config", configId: item.configId, value });
            }}
          />
        );
      })}
    </div>
  );
}
