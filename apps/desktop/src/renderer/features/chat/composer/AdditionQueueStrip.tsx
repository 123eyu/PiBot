import { type ChatAdditionMode, chatAddition, type Message } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { Icon } from "@pibot/ui";
import { useMemo, useState } from "react";
import styles from "../chat.module.css";
import type { AdditionTarget } from "./SendOptions.tsx";

export interface AdditionQueueStripProps {
  messages: readonly Message[];
  target?: AdditionTarget;
  /** Per-message override for whether steer <-> followUp switching is allowed. */
  canSwitchMode?(message: Message): boolean;
  disabled?: boolean;
  /** Pulls a cancelled queued message back into the composer for inline editing. */
  onEdit(message: Message): void;
}

/**
 * Visible queue strip above the composer while additions wait to enter the running task.
 * Lets the user switch steer/follow-up, pull a queued message back to edit, remove one, or clear all.
 */
export function AdditionQueueStrip({
  messages,
  target,
  canSwitchMode,
  disabled = false,
  onEdit,
}: AdditionQueueStripProps) {
  const t = useT();
  const { peer } = useRpc();
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [clearing, setClearing] = useState(false);
  const [lateIds, setLateIds] = useState<ReadonlySet<string>>(() => new Set());

  const queued = useMemo(
    () =>
      messages.filter(
        (message) => message.role === "user" && chatAddition(message)?.state === "queued",
      ),
    [messages],
  );

  if (!queued.length || !target) return null;

  const markBusy = (id: string, active: boolean) => {
    setBusyIds((current) => {
      const next = new Set(current);
      if (active) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const markLate = (id: string) => {
    setLateIds((current) => {
      const next = new Set(current);
      next.add(id);
      return next;
    });
  };

  const cancelItem = async (message: Message): Promise<boolean> => {
    if (!peer) return false;
    if (target.kind === "dm") {
      await peer.call("chat.appendCancel", {
        botId: target.botId,
        topicId: message.conversationId,
        requestId: message.id,
      });
    } else {
      await peer.call("groups.appendCancel", {
        groupId: target.groupId,
        conversationId: target.conversationId,
        requestId: message.id,
      });
    }
    return true;
  };

  const handleSwitch = async (message: Message, nextMode: ChatAdditionMode) => {
    if (!peer || disabled || clearing || busyIds.has(message.id)) return;
    markBusy(message.id, true);
    try {
      if (target.kind === "dm") {
        await peer.call("chat.appendMode", {
          botId: target.botId,
          topicId: message.conversationId,
          requestId: message.id,
          mode: nextMode,
        });
      } else {
        await peer.call("groups.appendMode", {
          groupId: target.groupId,
          conversationId: target.conversationId,
          requestId: message.id,
          mode: nextMode,
        });
      }
    } catch {
      markLate(message.id);
    } finally {
      markBusy(message.id, false);
    }
  };

  const handleEdit = async (message: Message) => {
    if (!peer || disabled || clearing || busyIds.has(message.id)) return;
    markBusy(message.id, true);
    try {
      const removed = await cancelItem(message);
      if (removed) onEdit(message);
    } catch {
      markLate(message.id);
    } finally {
      markBusy(message.id, false);
    }
  };

  const handleRemove = async (message: Message) => {
    if (!peer || disabled || clearing || busyIds.has(message.id)) return;
    markBusy(message.id, true);
    try {
      await cancelItem(message);
    } catch {
      markLate(message.id);
    } finally {
      markBusy(message.id, false);
    }
  };

  const handleClearAll = async () => {
    if (!peer || disabled || clearing) return;
    setClearing(true);
    try {
      const results = await Promise.allSettled(queued.map((message) => cancelItem(message)));
      results.forEach((result, index) => {
        if (result.status === "rejected") {
          const failed = queued[index];
          if (failed) markLate(failed.id);
        }
      });
    } finally {
      setClearing(false);
    }
  };

  return (
    <section
      className={styles.queueStrip}
      aria-label={t("chat.queue.label")}
      data-addition-queue-strip
    >
      <div className={styles.queueHeader}>
        <span className={styles.queueHeading}>
          <Icon name="clock" size={14} />
          <span>{t("chat.queue.count", { count: queued.length })}</span>
        </span>
        {queued.length >= 2 && (
          <button
            type="button"
            className={styles.queueClearAll}
            disabled={disabled || clearing || !peer}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void handleClearAll()}
          >
            {t("chat.queue.clearAll")}
          </button>
        )}
      </div>
      <ul className={styles.queueList}>
        {queued.map((message) => {
          const addition = chatAddition(message);
          if (!addition) return null;
          const isSteer = addition.mode === "steer";
          const nextMode: ChatAdditionMode = isSteer ? "followUp" : "steer";
          const itemBusy = disabled || clearing || busyIds.has(message.id) || !peer;
          const late = lateIds.has(message.id);
          const allowSwitch = !target.agent && (canSwitchMode ? canSwitchMode(message) : true);
          const attachmentCount = message.attachments?.length ?? 0;
          const preview = message.content.replace(/\s+/g, " ").trim();
          const modeLabel = t(isSteer ? "chat.queue.mode.steer" : "chat.queue.mode.followUp");
          const switchLabel = t(
            nextMode === "followUp" ? "chat.queue.switchToFollowUp" : "chat.queue.switchToSteer",
          );

          return (
            <li key={message.id} className={styles.queueItem} data-queue-mode={addition.mode}>
              {allowSwitch && !late ? (
                <button
                  type="button"
                  className={styles.queueModeBadge}
                  data-mode={addition.mode}
                  data-interactive="true"
                  disabled={itemBusy}
                  title={switchLabel}
                  aria-label={`${modeLabel} · ${switchLabel}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void handleSwitch(message, nextMode)}
                >
                  <Icon name={isSteer ? "bolt" : "clock"} size={12} />
                  <span>{modeLabel}</span>
                </button>
              ) : (
                <span className={styles.queueModeBadge} data-mode={addition.mode}>
                  <Icon name={isSteer ? "bolt" : "clock"} size={12} />
                  <span>{modeLabel}</span>
                </span>
              )}
              <span className={styles.queuePreview} title={message.content}>
                {preview ||
                  (attachmentCount > 0
                    ? t("chat.queue.attachments", { count: attachmentCount })
                    : "")}
                {preview && attachmentCount > 0 && (
                  <span className={styles.queueAttachmentTag}>
                    {t("chat.queue.attachments", { count: attachmentCount })}
                  </span>
                )}
              </span>
              {late ? (
                <span className={styles.queueLate} role="status">
                  {t("chat.queue.late")}
                </span>
              ) : (
                <div className={styles.queueActions}>
                  <button
                    type="button"
                    className={styles.queueAction}
                    disabled={itemBusy}
                    aria-label={t("chat.queue.edit")}
                    title={t("chat.queue.edit")}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void handleEdit(message)}
                  >
                    <Icon name="edit" size={13} />
                    <span>{t("chat.queue.edit")}</span>
                  </button>
                  <button
                    type="button"
                    className={styles.queueRemove}
                    disabled={itemBusy}
                    aria-label={t("chat.queue.remove")}
                    title={t("chat.queue.remove")}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void handleRemove(message)}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
