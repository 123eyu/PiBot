import { LanguagePacksPluginPanel } from "@pibot/plugins/ui";
import { layoutStyles, SettingsBack, SettingsLinkRow, useSettings } from "@pibot/renderer-kit";

export function LanguagePacksSection({ disabled, open }: { disabled: boolean; open(): void }) {
  const { t, availableLanguagePacks = [] } = useSettings();
  const note = availableLanguagePacks.length
    ? t("languagePacks.settingsSummaryCount", { count: availableLanguagePacks.length })
    : t("languagePacks.settingsSummaryEmpty");
  return (
    <SettingsLinkRow
      icon="box"
      tone="neutral"
      label={t("settings.languageMore")}
      note={note}
      disabled={disabled}
      onClick={open}
    />
  );
}

export function LanguagePacksSettings({ back }: { back(): void }) {
  const { t } = useSettings();
  return (
    <section data-settings-subpage tabIndex={-1} className={layoutStyles.page}>
      <SettingsBack label={t("settings.general")} onClick={back} />
      <h2 className={layoutStyles.subTitle}>{t("settings.languageMore")}</h2>
      <LanguagePacksPluginPanel embedded close={back} />
    </section>
  );
}
