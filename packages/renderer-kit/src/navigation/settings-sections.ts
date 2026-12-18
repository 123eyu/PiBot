/** Saved passwords are the last section of permissions; remote is a capability page. */
export const SETTINGS_SECTIONS = [
  "general",
  "models",
  "judgment",
  "permissions",
  "computer",
  "browser",
  "routines",
  "remote",
  "dataNetwork",
] as const;
export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];
