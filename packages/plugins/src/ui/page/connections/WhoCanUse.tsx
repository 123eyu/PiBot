import { SettingsRow, SettingsSection, useT } from "@pibot/renderer-kit";
import { Switch } from "@pibot/ui";
import type { ComponentProps, ReactNode } from "react";
import styles from "./drawer.module.css";
import { FacePicker } from "./Faces.tsx";

/**
 * 谁能用: an optional 「所有 Bot 都能用」 switch, then the faces to tap. Turning the switch off
 * keeps the faces that were on.
 */
export function WhoCanUse({
  children,
  all,
  title,
  ...picker
}: ComponentProps<typeof FacePicker> & {
  children?: ReactNode;
  title?: string;
  all?: { on: boolean; disabled: boolean; toggle(on: boolean): void; note?: string };
}) {
  const t = useT();
  return (
    <SettingsSection title={title}>
      {all && (
        <SettingsRow
          label={t("connections.drawer.allBotsTitle")}
          note={all.note ?? t("connections.drawer.allBotsSub")}
        >
          <Switch
            checked={all.on}
            label={t("connections.drawer.allBotsTitle")}
            disabled={all.disabled}
            onCheckedChange={all.toggle}
          />
        </SettingsRow>
      )}
      <div className={styles.pickerRow} style={{ paddingInlineStart: "16px" }}>
        <FacePicker {...picker} />
      </div>
      <div className={styles.stackedControl}>
        <small className={styles.fieldNote}>{t("connections.drawer.whoNote")}</small>
      </div>
      {children}
    </SettingsSection>
  );
}
