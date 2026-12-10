import { JudgmentSettings } from "../../src/features/devices/JudgmentSettings.tsx";
import { SettingsPage } from "../../src/features/settings/fields.tsx";
import { useMobile, useSharedText } from "../../src/runtime/context.tsx";

export default function JudgmentScreen() {
  const t = useSharedText(),
    mobile = useMobile();
  return (
    <SettingsPage
      title={t("settings.judgment")}
      state={{ online: mobile.status === "online", cached: false, conflict: false }}
    >
      <JudgmentSettings />
    </SettingsPage>
  );
}
