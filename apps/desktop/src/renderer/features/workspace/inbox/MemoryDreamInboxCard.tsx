import { memoryDreamInboxLine, memoryDreamTitleKey } from "@pibot/i18n";
import { useAction, useRpc, useSettings, useWorkspace } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useOpenMemory } from "../memory/use-open-memory.ts";
import styles from "./inbox.module.css";
import type { InboxDisplayItem } from "./use-inbox.ts";

export type MemoryDreamInboxItem = Extract<InboxDisplayItem, { kind: "memory_dream" }>;

/**
 * One-per-run summary card for nightly memory tidy-up (Dream) in the existing inbox.
 * Actions open Memory settings (About You) or run the same undo RPC with the same rules.
 */
export function MemoryDreamInboxCard({
  item,
  close,
  refresh,
  record,
  forget,
}: {
  item: MemoryDreamInboxItem;
  close(): void;
  refresh(): Promise<void>;
  record(item: InboxDisplayItem): void;
  forget?(cursor: string): void;
}) {
  const { peer } = useRpc();
  const { t } = useSettings();
  const data = useWorkspace();
  const task = useAction();
  const openMemory = useOpenMemory();
  const { summary } = item;
  const title = t(memoryDreamTitleKey(summary.startedAt));
  const line = memoryDreamInboxLine(summary);
  const undoError = (error: unknown) => {
    const message = error instanceof Error ? error.message : undefined;
    if (message === "memory_dream_busy") return "memorySettings.dream.busy";
    if (message === "memory_dream_disk_full") return "memorySettings.dream.diskFull";
    return "memorySettings.dream.failed";
  };
  return (
    <article className={styles.card} aria-label={title}>
      <header className={styles.cardHeader}>
        <div className={styles.heading}>
          <strong>{title}</strong>
        </div>
        <span className={styles.badge}>{t("workspace.memory")}</span>
      </header>
      <div className={styles.memoryBody}>
        {item.dreamUndone ? (
          <p className={styles.result} role="status">
            {t("memorySettings.dream.inboxUndone")}
          </p>
        ) : (
          <p>{t(line.key, line.vars)}</p>
        )}
      </div>
      {!item.dreamUndone && (
        <div className={styles.links}>
          <Button
            variant="ghost"
            disabled={task.busy || !peer}
            onClick={() => {
              if (!peer) return;
              void task
                .run((signal) =>
                  peer.call("inbox.dismissMemoryDream", { id: summary.id }, { signal }),
                )
                .then((done) => {
                  if (done) {
                    forget?.(item.cursor);
                    void refresh();
                  }
                });
            }}
          >
            {t("memorySettings.dream.inboxDismiss")}
          </Button>
          {summary.undoable && (
            <Button
              variant="secondary"
              disabled={task.busy || !peer}
              onClick={() => {
                if (!peer) return;
                void task
                  .run(
                    (signal) => peer.call("memory.dream.undo", { id: summary.id }, { signal }),
                    undoError,
                  )
                  .then((done) => {
                    if (done) {
                      record({
                        ...item,
                        summary: { ...summary, undoable: false },
                        dreamUndone: true,
                      });
                      void refresh();
                      void data.refresh();
                    }
                  });
              }}
            >
              {t("memorySettings.dream.undo")}
            </Button>
          )}
          <Button
            variant="pill"
            disabled={task.busy}
            onClick={() => {
              close();
              openMemory({ scope: "user", ownerId: "user" });
            }}
          >
            {t("memorySettings.dream.inboxView")}
          </Button>
        </div>
      )}
      {task.error && (
        <p className={styles.error} role="alert">
          {t(task.error === "workspace.createUncertain" ? "workspace.actionUncertain" : task.error)}
        </p>
      )}
    </article>
  );
}
