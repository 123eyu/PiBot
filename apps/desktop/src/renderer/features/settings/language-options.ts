import type { AvailableLanguageOption } from "@pibot/renderer-kit";

export interface LanguageSegmentOption {
  readonly value: string;
  readonly label: string;
}

/**
 * Keeps the 3-slot language SegmentedControl compact:
 * - No imported language pack: `[ System | 中文 | English ]`
 * - With imported language pack(s): `[ <active/imported pack> | 中文 | English ]`
 */
export function languageSegmentControl(input: {
  setting: string | undefined;
  resolvedLanguage: string;
  packs: readonly AvailableLanguageOption[];
  systemLabel: string;
  zhLabel: string;
  enLabel: string;
}): { value: string; options: readonly LanguageSegmentOption[] } {
  const setting = input.setting ?? "system";
  const featured =
    input.packs.find((pack) => pack.locale === setting) ??
    input.packs.find((pack) => pack.locale === input.resolvedLanguage) ??
    input.packs[0];
  if (!featured) {
    return {
      value: setting,
      options: [
        { value: "system", label: input.systemLabel },
        { value: "zh", label: input.zhLabel },
        { value: "en", label: input.enLabel },
      ],
    };
  }
  const value =
    setting === "zh" || setting === "en" || setting === featured.locale
      ? setting
      : input.resolvedLanguage === "zh" || input.resolvedLanguage === featured.locale
        ? input.resolvedLanguage
        : "en";
  return {
    value,
    options: [
      { value: featured.locale, label: featured.label },
      { value: "zh", label: input.zhLabel },
      { value: "en", label: input.enLabel },
    ],
  };
}
