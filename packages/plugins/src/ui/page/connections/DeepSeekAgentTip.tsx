import { useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import styles from "./connections.module.css";

export function DeepSeekAgentTip({ add }: { add(): void }) {
  const t = useT();
  return (
    <div className={styles.deepSeekTip}>
      <span>{t("connections.dialog.dshAgentTip")}</span>
      <Button variant="pill" onClick={add}>
        {t("connections.dialog.addDshAgent")}
      </Button>
    </div>
  );
}
