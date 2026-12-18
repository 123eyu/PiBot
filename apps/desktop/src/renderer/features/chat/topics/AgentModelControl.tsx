import {
  closestVariant,
  modelFamilies,
  parseVariant,
  useAgentOptions,
  variantControls,
} from "@pibot/external-agents/ui";
import { useT } from "@pibot/renderer-kit";
import { useMemo } from "react";
import styles from "../chat.module.css";
import { ComposerChoice } from "../composer/ComposerChoice.tsx";
import { ThinkingBars } from "./ModelOverrideControl.tsx";

const EFFORT_VARIANT_KEY = /^(thought[-_]?level|reasoning[-_]?effort|effort|thinking)$/iu;
const FAST_VARIANT_KEY = /^fast$/iu;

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
  const { options, loading, change } = useAgentOptions(botId, conversationId);
  const model = options?.model?.options.length ? options.model : undefined;
  const families = useMemo(() => (model ? modelFamilies(model.options) : []), [model]);
  const family = model
    ? families.find((item) => item.variants.some((v) => v.id === model.current))
    : undefined;
  const currentVariant =
    model && family ? family.variants.find((variant) => variant.id === model.current) : undefined;
  const variantParams = model ? (currentVariant?.params ?? parseVariant(model.current).params) : {};
  const modelEntries = useMemo(() => {
    if (!model) return [];
    const entries = families.map((item) => {
      const variant =
        item === family && currentVariant ? currentVariant : closestVariant(item, variantParams);
      const fast = variant.params.fast === "true" && !/fast/iu.test(item.name);
      return {
        id: variant.id,
        name: fast ? `${item.name} · ${t("externalAgents.session.fast")}` : item.name,
      };
    });
    if (!family && model.current) entries.unshift({ id: model.current, name: model.current });
    return entries;
  }, [model, families, family, currentVariant, variantParams, t]);
  const inlineVariants = useMemo(
    () => (family && currentVariant ? variantControls(family, currentVariant) : []),
    [family, currentVariant],
  );
  // Reasoning effort and speed sit beside the model, as for ordinary Bots; the agent's other
  // settings stay in the profile.
  const quick = (options?.settings ?? []).filter(
    (item) => item.kind !== "other" && item.options.length > 1,
  );
  if (!model && !quick.length) {
    if (!loading) return null;
    return (
      <div className={styles.modelOverridePickers}>
        <ComposerChoice
          label={t("externalAgents.session.model")}
          selectedLabel={t("externalAgents.session.loadingModels")}
          icon="bulb"
          value=""
          disabled
          options={[]}
          choose={() => {}}
        />
      </div>
    );
  }
  const name = (list: { options: { id: string; name: string }[] }, id: string) =>
    list.options.find((option) => option.id === id)?.name ?? id;
  const pickVariant = (key: string, value: string) => {
    if (!model || !family) return;
    const next = closestVariant(family, { ...variantParams, [key]: value }, key);
    if (next.id !== model.current) void change({ kind: "model", value: next.id });
  };
  return (
    <div className={styles.modelOverridePickers}>
      {model && (
        <ComposerChoice
          label={t("externalAgents.session.model")}
          selectedLabel={
            modelEntries.find((entry) => entry.id === model.current)?.name ??
            name(model, model.current)
          }
          icon="bulb"
          value={model.current}
          disabled={disabled}
          options={modelEntries.map((option) => ({ value: option.id, label: option.name }))}
          choose={(value) => {
            if (value !== model.current) void change({ kind: "model", value });
          }}
        />
      )}
      {inlineVariants.map((control) => {
        const isFast = FAST_VARIANT_KEY.test(control.key);
        const isEffort = EFFORT_VARIANT_KEY.test(control.key);
        if (control.kind === "toggle") {
          const onLabel = isFast
            ? t("externalAgents.session.fast")
            : isEffort
              ? t("externalAgents.session.thinking")
              : `${control.key}: ${t("externalAgents.session.fastOn")}`;
          const offLabel = isFast
            ? `${t("externalAgents.session.fast")} (${t("externalAgents.session.fastOff")})`
            : isEffort
              ? `${t("externalAgents.session.thinking")} (${t("externalAgents.session.fastOff")})`
              : `${control.key}: ${t("externalAgents.session.fastOff")}`;
          const toggleOptions = [
            { id: "false", name: offLabel },
            { id: "true", name: onLabel },
          ];
          const currentValue = control.on ? "true" : "false";
          return (
            <ComposerChoice
              key={`variant-${control.key}`}
              label={
                isFast
                  ? t("externalAgents.session.speed")
                  : isEffort
                    ? t("externalAgents.session.effort")
                    : control.key
              }
              selectedLabel={control.on ? onLabel : offLabel}
              {...(isEffort
                ? { marker: <ThinkingBars strength={control.on ? 4 : 0} /> }
                : isFast
                  ? { icon: "bolt" as const }
                  : {})}
              value={currentValue}
              disabled={disabled}
              options={toggleOptions.map((option) => ({
                value: option.id,
                label: option.name,
                ...(isEffort
                  ? { marker: <ThinkingBars strength={option.id === "true" ? 4 : 0} /> }
                  : {}),
              }))}
              choose={(value) => {
                if (value !== currentValue) pickVariant(control.key, value);
              }}
            />
          );
        }
        const choiceOptions = control.values.map((val) => ({ id: val, name: val }));
        return (
          <ComposerChoice
            key={`variant-${control.key}`}
            label={isEffort ? t("externalAgents.session.effort") : control.key}
            selectedLabel={control.value}
            {...(isEffort
              ? {
                  marker: (
                    <ThinkingBars
                      strength={effortStrength(choiceOptions, control.value, control.value)}
                    />
                  ),
                }
              : {})}
            value={control.value}
            disabled={disabled}
            options={choiceOptions.map((option) => ({
              value: option.id,
              label: option.name,
              ...(isEffort
                ? {
                    marker: (
                      <ThinkingBars
                        strength={effortStrength(choiceOptions, option.id, option.name)}
                      />
                    ),
                  }
                : {}),
            }))}
            choose={(value) => {
              if (value !== control.value) pickVariant(control.key, value);
            }}
          />
        );
      })}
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
