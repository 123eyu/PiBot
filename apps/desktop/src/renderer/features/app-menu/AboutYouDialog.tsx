import { useNavigation, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useState } from "react";
import { MemoryGraph } from "../workspace/memory/graph/MemoryGraph.tsx";
import { MemoryScopeView } from "../workspace/memory/settings/MemoryScopeView.tsx";
import { useMemoryMaintenance } from "../workspace/memory/use-memory-maintenance.ts";
import { ABOUT_YOU_DIALOG } from "../workspace/memory/use-open-memory.ts";
import { AppDialog } from "./AppDialog.tsx";
import { MemoryDreamCards } from "./MemoryDreamCards.tsx";
import { MemorySemanticInvitation, MemorySemanticProvider } from "./MemorySemanticSettings.tsx";
import { MemorySortIntoPlace } from "./MemorySortIntoPlace.tsx";

export function AboutYouDialog() {
  const { dialog, closeDialog } = useNavigation();
  const t = useT();
  const [graphOwner, setGraphOwner] = useState<string>();
  const graph = graphOwner === dialog?.key && graphOwner !== undefined;
  const maintenance = useMemoryMaintenance(undefined, dialog?.owner === ABOUT_YOU_DIALOG);
  if (dialog?.owner !== ABOUT_YOU_DIALOG) return null;
  const focus = (dialog.state as { budgetFocus?: string } | undefined)?.budgetFocus;
  return (
    <AppDialog
      key={dialog.key}
      kind="about-you"
      mark={{ icon: "user", tone: "pink" }}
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
          <details>
            <summary>{t("appMenu.memoryOrganization")}</summary>
            <MemorySortIntoPlace />
          </details>
          <details open={focus !== undefined}>
            <summary>{t("appMenu.memoryAdvanced")}</summary>
            <MemorySemanticProvider>
              <MemorySemanticInvitation />
              <MemoryDreamCards dailyUsage={maintenance?.dailyUsage} budgetFocus={focus} />
            </MemorySemanticProvider>
          </details>
        </>
      )}
    </AppDialog>
  );
}
