import { useNavigation, useSettings } from "@pibot/renderer-kit";
import { Button, Icon, IconTile } from "@pibot/ui";
import { useState } from "react";
import { MemoryGraph } from "../workspace/memory/graph/MemoryGraph.tsx";
import { MemoryScopeView } from "../workspace/memory/settings/MemoryScopeView.tsx";
import { useMemoryMaintenance } from "../workspace/memory/use-memory-maintenance.ts";
import { ABOUT_YOU_DIALOG } from "../workspace/memory/use-open-memory.ts";
import { AppDialog } from "./AppDialog.tsx";
import styles from "./app-menu.module.css";
import { MemoryDreamCards } from "./MemoryDreamCards.tsx";
import { MemorySemanticInvitation, MemorySemanticProvider } from "./MemorySemanticSettings.tsx";
import { MemorySortIntoPlace } from "./MemorySortIntoPlace.tsx";
import { UserAvatar } from "./UserAvatar.tsx";

export function AboutYouDialog() {
  const { dialog, closeDialog } = useNavigation();
  const { t, settings } = useSettings();
  const [graphOwner, setGraphOwner] = useState<string>();
  const graph = graphOwner === dialog?.key && graphOwner !== undefined;
  const maintenance = useMemoryMaintenance(undefined, dialog?.owner === ABOUT_YOU_DIALOG);
  if (dialog?.owner !== ABOUT_YOU_DIALOG) return null;
  const focus = (dialog.state as { budgetFocus?: string } | undefined)?.budgetFocus;
  return (
    <AppDialog
      key={dialog.key}
      kind="about-you"
      leading={
        <UserAvatar size={28} image={settings?.userAvatar} color={settings?.userAvatarColor} />
      }
      title={t("appMenu.aboutYou")}
      wide={graph}
      headingAction={
        <Button variant="pill" onClick={() => setGraphOwner(graph ? undefined : dialog.key)}>
          <Icon name="memoryGraph" size={16} />
          {t(graph ? "memoryGraph.list" : "memoryGraph.title")}
        </Button>
      }
      close={() => closeDialog(dialog.key)}
    >
      {graph ? (
        <MemoryGraph />
      ) : (
        <>
          <MemoryScopeView owner={{ scope: "user", ownerId: "user" }} maintenance={maintenance} />
          <div className={styles.aboutYouGroup}>
            <details className={styles.aboutYouDisclosure}>
              <summary className={styles.aboutYouSummary}>
                <IconTile icon="refresh" tone="teal" size="md" />
                <span className={styles.aboutRowText}>
                  <span className={styles.aboutRowTitle}>{t("appMenu.memoryOrganization")}</span>
                  <span className={styles.aboutRowSub}>{t("appMenu.memoryOrganizationHint")}</span>
                </span>
                <Icon name="chevronRight" size={14} className={styles.aboutYouChevron} />
              </summary>
              <div className={styles.aboutYouDisclosureBody}>
                <MemorySortIntoPlace />
              </div>
            </details>
            <details className={styles.aboutYouDisclosure} open={focus !== undefined}>
              <summary className={styles.aboutYouSummary}>
                <IconTile icon="download" tone="blue" size="md" />
                <span className={styles.aboutRowText}>
                  <span className={styles.aboutRowTitle}>{t("appMenu.memoryAdvanced")}</span>
                  <span className={styles.aboutRowSub}>{t("appMenu.memoryAdvancedHint")}</span>
                </span>
                <Icon name="chevronRight" size={14} className={styles.aboutYouChevron} />
              </summary>
              <div className={styles.aboutYouDisclosureBody}>
                <MemorySemanticProvider>
                  <MemorySemanticInvitation />
                  <MemoryDreamCards dailyUsage={maintenance?.dailyUsage} budgetFocus={focus} />
                </MemorySemanticProvider>
              </div>
            </details>
          </div>
        </>
      )}
    </AppDialog>
  );
}
