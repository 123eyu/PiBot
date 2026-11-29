import {
  type BuiltinVideoProviderId,
  type MethodResults,
  suggestedOpenRouterVideo,
} from "@pibot/models-contract/full";
import {
  layoutStyles,
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useRpc,
  useRpcEvent,
  useT,
} from "@pibot/renderer-kit";
import { Button, Chip, Switch } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { requirePeer } from "../../setup/operations.ts";
import { VideoModelPrice } from "./EnableVideoModel.tsx";
import type { Task } from "./provider-form.tsx";

export function BuiltinVideoModels({
  providerId,
  task,
  name,
}: {
  providerId: BuiltinVideoProviderId;
  task: Task;
  name?: string;
}) {
  const t = useT();
  const { peer } = useRpc();
  const [catalog, setCatalog] = useState<MethodResults["providers.videoModels"]>();
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController>(undefined);
  const retrying = useRef(false);
  const refresh = useCallback(
    (refresh = false) => {
      if (retrying.current && !refresh) return;
      pending.current?.abort();
      if (!peer) return;
      const load = new AbortController();
      pending.current = load;
      retrying.current = refresh;
      void peer
        .call("providers.videoModels", { providerId, refresh }, { signal: load.signal })
        .then(
          (result) => {
            if (load.signal.aborted) return;
            setCatalog(result);
            setFailed(false);
          },
          () => {
            if (!load.signal.aborted) setFailed(true);
          },
        )
        .finally(() => {
          if (pending.current === load) retrying.current = false;
        });
    },
    [peer, providerId],
  );
  useRpcEvent("providers.changed", () => refresh());
  useEffect(() => {
    refresh();
    return () => {
      retrying.current = false;
      pending.current?.abort();
    };
  }, [refresh]);

  const providerNote =
    providerId === "google"
      ? t("video.builtinGoogleNote")
      : providerId === "openrouter"
        ? t("video.builtinOpenRouterNote")
        : undefined;
  const retryButton = (
    <Button
      variant="secondary"
      className={layoutStyles.small}
      disabled={!peer || task.busy}
      onClick={() => refresh(true)}
    >
      {t("setup.retry")}
    </Button>
  );

  return (
    <SettingsSection title={name ?? t("video.models")}>
      {providerNote && <SettingsLine>{providerNote}</SettingsLine>}
      {!catalog && !failed && <SettingsLine role="status">{t("common.loading")}</SettingsLine>}
      {(failed || catalog?.unavailable) && (
        <SettingsLine role="alert" tone="danger" dot="danger" action={retryButton}>
          {t(
            catalog?.models.some(({ cachedPricing }) => cachedPricing)
              ? "video.catalogCached"
              : "setup.failed",
          )}
        </SettingsLine>
      )}
      {catalog?.fallback && (
        <SettingsLine
          tone="warn"
          dot="warn"
          action={!failed && !catalog.unavailable ? retryButton : undefined}
        >
          {t(
            providerId === "openrouter"
              ? "video.builtinOpenRouterFallback"
              : "video.builtinFallback",
          )}
        </SettingsLine>
      )}
      {catalog && !catalog.unavailable && !catalog.models.length && (
        <SettingsLine>{t("video.builtinEmpty")}</SettingsLine>
      )}
      {catalog?.models.map((model) => {
        const { id, enabled } = model;
        return (
          <SettingsRow
            key={id}
            label={
              <>
                <span className={layoutStyles.mono}>{id}</span>
                {providerId === "openrouter" && suggestedOpenRouterVideo(id) && (
                  <Chip tone="violet">{t("video.recommended")}</Chip>
                )}
              </>
            }
            note={<VideoModelPrice model={model} />}
          >
            <Switch
              label={id}
              checked={enabled}
              disabled={!peer || task.busy}
              onCheckedChange={(checked) =>
                void task.run(async () => {
                  await requirePeer(peer).call("providers.setVideoModel", {
                    providerId,
                    modelId: id,
                    enabled: checked,
                  });
                })
              }
            />
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}
