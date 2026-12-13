import { ChannelsSettingsPage } from "@pibot/channels/ui";
import { RemoteSettingsPage } from "@pibot/remote/ui";
import { type SettingsTarget, useT } from "@pibot/renderer-kit";
import { SegmentedControl } from "@pibot/ui";
import { useEffect, useState } from "react";
import styles from "./remote-access.module.css";

/** Remote access settings: Phones & computers (paired devices) | Messaging apps. */
export function RemoteAccessSettings({
  initialTab = "devices",
  target,
}: {
  initialTab?: "devices" | "messaging";
  target?: SettingsTarget;
}) {
  const t = useT();
  const [tab, setTab] = useState<"devices" | "messaging">(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  return (
    <div>
      <SegmentedControl
        className={styles.tabs}
        label={t("settings.remote")}
        value={tab}
        options={[
          { value: "devices", label: t("channels.tab.devices") },
          { value: "messaging", label: t("channels.tab.messaging") },
        ]}
        onValueChange={setTab}
      />
      {tab === "devices" ? (
        <RemoteSettingsPage
          key={target}
          initialPage={
            target === "remote-privacy"
              ? "privacy"
              : target === "remote-advanced"
                ? "advanced"
                : undefined
          }
        />
      ) : (
        <ChannelsSettingsPage />
      )}
    </div>
  );
}
