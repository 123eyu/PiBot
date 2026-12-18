import type { ExecutionMode } from "@pibot/protocol";
import { useT } from "@pibot/renderer-kit";
import { Button, IconTile } from "@pibot/ui";
import styles from "./execution.module.css";

export function EmptyTasks({ start }: { start?(mode: ExecutionMode): void }) {
  const t = useT();
  return (
    <section className={styles.paneEmpty} data-task-state="empty">
      <IconTile icon="plan" tone="amber" size="lg" className={styles.paneEmptyTile} />
      <b>{t("execution.noPlanOrTasks")}</b>
      <p>{t("execution.emptyHelp")}</p>
      {start && (
        <div className={styles.paneEmptyActions}>
          <Button variant="pill" onClick={() => start("plan")}>
            {t("execution.emptyPlan")}
          </Button>
          <Button variant="ghost" onClick={() => start("execute")}>
            {t("execution.emptyExecute")}
          </Button>
        </div>
      )}
    </section>
  );
}
