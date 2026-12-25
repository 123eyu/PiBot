import type { TranslationKey } from "@pibot/i18n";
import { type Bot, type ModelInfo, retiredModelReplacement } from "@pibot/protocol";
import { useEffect, useState } from "react";
import { useRpc } from "../rpc/context.ts";
import { useT } from "../settings/context.ts";

type Chosen = { provider?: string | null; id?: string | null };

/**
 * The chosen model's id when its provider still offers models but not this one: the provider
 * withdrew it, or an update dropped it from the catalog. A provider that offers nothing (signed
 * out, key removed) is "not set up" instead, which is what the general text says.
 */
export function missingModel(
  chosen: Chosen,
  models: readonly Pick<ModelInfo, "provider" | "id">[],
): string | undefined {
  if (!chosen.provider || !chosen.id) return undefined;
  const offered = models.filter((model) => model.provider === chosen.provider);
  return offered.length && !offered.some((model) => model.id === chosen.id) ? chosen.id : undefined;
}

/**
 * The first of these Bots whose chosen model is gone; read only while `active`, so a screen without
 * a no-model error asks nothing. Undefined while loading or when the lists cannot be read.
 */
export function useMissingModel(active: boolean, botIds: readonly string[]) {
  const { peer } = useRpc();
  const [found, setFound] = useState<{ bot: Bot; model: string }>();
  const key = active ? botIds.join(",") : "";
  useEffect(() => {
    setFound(undefined);
    if (!peer || !key) return;
    const abort = new AbortController();
    const signal = abort.signal;
    void Promise.all([
      peer.call("bots.list", undefined, { signal }),
      peer.call("models.list", { availableOnly: true }, { signal }),
    ]).then(
      ([bots, models]) => {
        if (signal.aborted) return;
        for (const id of key.split(",")) {
          const bot = bots.find((item) => item.id === id);
          // Image Bots choose from another list; an external agent has its own model.
          if (!bot || bot.kind === "agent" || bot.category === "image") continue;
          const model = missingModel({ provider: bot.modelProvider, id: bot.modelId }, models);
          if (model) return setFound({ bot, model });
        }
      },
      () => {
        // The general no-model text stays.
      },
    );
    return () => abort.abort();
  }, [peer, key]);
  return found;
}

/** Which model is gone, and what its provider suggests instead when it says so. */
export function goneModelText(
  t: ReturnType<typeof useT>,
  gone: { provider: string | null | undefined; model: string; bot: string },
) {
  const replacement = gone.provider && retiredModelReplacement(gone.provider, gone.model);
  return replacement
    ? t("errors.model_retired", { model: gone.model, bot: gone.bot, replacement })
    : t("errors.model_gone", { model: gone.model, bot: gone.bot });
}

/** The error's own text, or for a no-model error the name of the model that is gone. */
export function ModelErrorText({
  textKey,
  botId,
}: {
  textKey: TranslationKey;
  botId: string | null | undefined;
}) {
  const t = useT();
  const gone = useMissingModel(textKey === "errors.no_model" && !!botId, botId ? [botId] : []);
  return gone
    ? goneModelText(t, { provider: gone.bot.modelProvider, model: gone.model, bot: gone.bot.name })
    : t(textKey);
}
