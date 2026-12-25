import {
  FAST_ROUTE_MODEL,
  fastRouteOn,
  isFastRouteModel,
  type Provider,
} from "@pibot/models-contract/full";
import {
  SettingsLine,
  SettingsRow,
  SettingsSection,
  useRpc,
  useSettings,
  useTask,
} from "@pibot/renderer-kit";
import { Switch } from "@pibot/ui";
import { requirePeer } from "../../setup/operations.ts";

/**
 * "Faster" for the model it applies to. It starts off and is shown to everybody with an OpenRouter
 * account, whatever their default model: a single topic can use the model too.
 */
export function FastRouteSetting({
  providers,
  disabled,
}: {
  providers: Provider[];
  disabled: boolean;
}) {
  const { t, settings, update } = useSettings();
  const { peer } = useRpc();
  const task = useTask();
  if (
    !providers.some((provider) => provider.id === FAST_ROUTE_MODEL.provider && provider.configured)
  )
    return null;
  // Close names are different versions ("DeepSeek V4.1 Flash" is not "… 1214"), so with the switch
  // on, say when the default model gets nothing from it. The model stays the person's choice.
  const chosen = settings?.defaultModel;
  const unused =
    !!settings &&
    fastRouteOn(settings) &&
    chosen?.provider === FAST_ROUTE_MODEL.provider &&
    !isFastRouteModel(chosen);
  return (
    <SettingsSection>
      <SettingsRow
        id="settings-fast-route"
        icon="star"
        tone="amber"
        label={t("models.fastRoute")}
        note={t("models.fastRoute.cost", { model: FAST_ROUTE_MODEL.id })}
      >
        <Switch
          label={t("models.fastRoute")}
          checked={!!settings && fastRouteOn(settings)}
          disabled={disabled || !settings || !peer || task.busy}
          onCheckedChange={(fastRoute) =>
            void task.run(async () => {
              requirePeer(peer);
              await update({ fastRoute });
            })
          }
        />
      </SettingsRow>
      {unused && (
        <SettingsLine dot="none">{t("models.fastRoute.unused", { model: chosen.id })}</SettingsLine>
      )}
      <SettingsLine dot="none">{t("models.fastRoute.privacy")}</SettingsLine>
      {task.error && (
        <SettingsLine role="alert" tone="danger" dot="danger">
          {task.error}
        </SettingsLine>
      )}
    </SettingsSection>
  );
}
