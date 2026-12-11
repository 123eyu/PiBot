import type { BotMessageRecord } from "@pibot/protocol";
import {
  approvalStyles as styles,
  useNavigation,
  useRpc,
  useRpcEvent,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, Icon, type IconName } from "@pibot/ui";
import { useCallback, useEffect, useState } from "react";
import lively from "./lively.module.css";
import own from "./manager-card.module.css";

const ICONS: Record<BotMessageRecord["status"], IconName> = {
  working: "clock",
  done: "check",
  failed: "warning",
  stopped: "stop",
};

/** Messages this reply sent to other Bots: one folded record each (live), the reply inside. */
export function BotMessageRecords({ messageId }: { messageId: string }) {
  const { peer } = useRpc();
  const [items, setItems] = useState<BotMessageRecord[]>([]);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    if (!peer) return;
    try {
      setItems(await peer.call("teams.botMessages", { messageId }));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [peer, messageId]);
  useEffect(() => {
    void load();
  }, [load]);
  useRpcEvent("teams.botMessage.changed", (event) => {
    if (event.messageId === messageId) void load();
  });
  const { t } = useSettings();
  if (failed)
    return (
      <p role="alert">
        {t("workspace.failed")}{" "}
        <Button variant="pill" onClick={() => void load()}>
          {t("common.retry")}
        </Button>
      </p>
    );
  return items.map((item) => <BotMessageRecordCard key={item.id} item={item} />);
}

function BotMessageRecordCard({ item }: { item: BotMessageRecord }) {
  const { t } = useSettings();
  const { navigate } = useNavigation();
  const [open, setOpen] = useState(false);
  const action = item.open_topic;
  const cost =
    item.costUsd !== null
      ? t("botMessage.cost", { amount: item.costUsd.toFixed(4) })
      : item.unknownCostRequests > 0
        ? t("botMessage.costUnknown")
        : undefined;
  return (
    <section
      className={`${styles.approval} ${lively.card}`}
      aria-label={t("botMessage.label")}
      data-tone={item.status === "failed" ? "red" : undefined}
    >
      <header>
        <span aria-hidden="true">
          <Icon name={ICONS[item.status]} />
        </span>
        <strong>{t(`botMessage.title.${item.status}`, { target: item.toName })}</strong>
        <Button
          variant="pill"
          aria-expanded={open}
          aria-label={item.title}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name={open ? "chevron" : "chevronRight"} size={12} />
        </Button>
      </header>
      {open && (
        <dl className={styles.facts}>
          <div>
            <dt>{t("botMessage.row.topic")}</dt>
            <dd>{item.title}</dd>
          </div>
          {item.summary && (
            <div>
              <dt>{t("botMessage.row.reply")}</dt>
              <dd>{item.summary}</dd>
            </div>
          )}
          {cost && (
            <div>
              <dt>{t("botMessage.row.cost")}</dt>
              <dd>{cost}</dd>
            </div>
          )}
        </dl>
      )}
      {open && action && (
        <footer className={own.choices}>
          <div className={styles.actions}>
            <Button
              variant="secondary"
              onClick={() =>
                navigate({ name: "chat", botId: action.id, topicId: action.conversationId })
              }
            >
              {t("botMessage.open", { target: action.name })}
            </Button>
          </div>
        </footer>
      )}
    </section>
  );
}
