import { pickLocalized } from "@pibot/i18n";
import type { ConnectorCatalogEntry } from "@pibot/plugins-contract/full";
import { SettingsRow, SettingsSection, useSettings } from "@pibot/renderer-kit";
import { Switch } from "@pibot/ui";
import { writes } from "./families.ts";
import library from "./library.module.css";

/** Which abilities to start with. What is chosen here is applied once the app has started. */
export function AbilityChoice({
  entry,
  chosen,
  disabled,
  toggle,
}: {
  entry: ConnectorCatalogEntry;
  chosen: ReadonlySet<string>;
  disabled: boolean;
  toggle(id: string, on: boolean): void;
}) {
  const { t, language } = useSettings();
  const abilities = entry.family?.abilities ?? [];
  return (
    <>
      <SettingsSection title={t("connections.library.abilities")}>
        {abilities.map((ability) => {
          const name = pickLocalized(ability.name, language);
          const write = writes(entry, ability);
          return (
            <SettingsRow
              key={ability.id}
              icon={write ? "edit" : "search"}
              tone={!chosen.has(ability.id) ? "neutral" : write ? "orange" : "blue"}
              label={name}
              note={t(
                write
                  ? "connections.library.abilities.write"
                  : "connections.library.abilities.read",
              )}
            >
              <Switch
                checked={chosen.has(ability.id)}
                label={t("connections.drawer.toolSwitch", { name })}
                disabled={disabled}
                onCheckedChange={(on) => toggle(ability.id, on)}
              />
            </SettingsRow>
          );
        })}
      </SettingsSection>
      {abilities.some((ability) => writes(entry, ability)) && (
        <p className={library.muted}>{t("connections.library.abilities.note")}</p>
      )}
    </>
  );
}
