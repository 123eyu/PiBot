import { toIntlLocale } from "@pibot/i18n";
import type { BotChatRead } from "@pibot/protocol";
import { useRpc, useRpcEvent, useSettings } from "@pibot/renderer-kit";
import { useCallback, useEffect, useState } from "react";
import styles from "../chat.module.css";

/** "Read by Bot <name>" lines: which other Bots read this direct-chat topic (names, counts). */
export function BotChatReads({ conversationId }: { conversationId?: string }) {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const [items, setItems] = useState<BotChatRead[]>([]);
  const load = useCallback(async () => {
    if (!peer || !conversationId) return setItems([]);
    try {
      setItems(await peer.call("teams.botChatReads", { conversationId }));
    } catch {
      // A line about past reads is optional; the chat itself must still open without it.
      setItems([]);
    }
  }, [peer, conversationId]);
  useEffect(() => {
    void load();
  }, [load]);
  useRpcEvent("teams.botChatRead.changed", (event) => {
    if (event.conversationId === conversationId) void load();
  });
  return items.map((item) => (
    <article
      key={item.readerBotId}
      className={styles.notice}
      title={new Date(item.lastAt).toLocaleString(toIntlLocale(language))}
    >
      <span aria-hidden="true">·</span>{" "}
      {t("chat.botChatRead", { name: item.reader, count: item.messageCount })}
    </article>
  ));
}
