import { useNavigation, useSettings } from "@pibot/renderer-kit";
import { Button, Icon, OneLineText } from "@pibot/ui";
import styles from "../shell/routines.module.css";

/** Navigates to the Activity Records page so every step of the run can be inspected in one place. */
export function RunLedger({ id: _id, botId }: { id: string; botId?: string }) {
  const { t } = useSettings();
  const { openAudit, closeSettings, showDialog } = useNavigation();
  return (
    <div className={styles.ledgerLink}>
      <Button
        variant="ghost"
        onClick={() => {
          showDialog(() => undefined);
          closeSettings();
          openAudit(botId);
        }}
      >
        <OneLineText>{t("routines.ledger")}</OneLineText>
        <Icon name="chevronRight" size={13} />
      </Button>
    </div>
  );
}
