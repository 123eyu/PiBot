import type { Bot, PersonalTodo } from "@pibot/protocol";
import { BotAvatar, useAction, useRpc, useT, useWorkspace } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./inbox.module.css";

export interface HandedOffInfo {
  botId: string;
  botName: string;
  conversationId?: string;
  runId: string;
}

export function PersonalTodoHandOff({
  todo,
  close,
  handedOff,
}: {
  todo: PersonalTodo;
  close(): void;
  handedOff(info: HandedOffInfo): void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const { bots } = useWorkspace();
  const action = useAction();
  const activeBots = useMemo(() => bots.filter((b) => !b.archivedAt), [bots]);
  const defaultBot = useMemo(() => activeBots.find((b) => b.isMain) ?? activeBots[0], [activeBots]);
  const [selectedId, setSelectedId] = useState(defaultBot?.id ?? "");
  const [prompt, setPrompt] = useState(() =>
    t("personalTodos.handOffDefaultPrompt", { title: todo.title }),
  );
  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    const onPointer = (event: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointer);
    };
  }, [close]);

  const chosen: Bot | undefined = activeBots.find((b) => b.id === selectedId) ?? defaultBot;

  const submit = () => {
    if (!peer || !chosen || !prompt.trim()) return;
    void action.run(async (signal) => {
      const result = await peer.call(
        "chat.send",
        {
          botId: chosen.id,
          newTopic: true,
          text: prompt.trim(),
          clientMessageId: crypto.randomUUID(),
        },
        { signal, timeoutMs: 30_000 },
      );
      handedOff({
        botId: chosen.id,
        botName: chosen.name,
        conversationId: result.conversationId,
        runId: result.runId,
      });
      close();
    });
  };

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={t("personalTodos.handOff")}
      className={styles.handOffPopover}
    >
      <strong className={styles.handOffTitle}>
        {t("personalTodos.handOffTitle", { title: todo.title })}
      </strong>
      <div className={styles.handOffBots}>
        {activeBots.map((bot) => (
          <button
            key={bot.id}
            type="button"
            aria-pressed={chosen?.id === bot.id}
            className={styles.handOffBotChip}
            onClick={() => setSelectedId(bot.id)}
          >
            <BotAvatar bot={bot} size={18} label={bot.name} state="idle" />
            <span>{bot.name}</span>
          </button>
        ))}
      </div>
      <textarea
        ref={textareaRef}
        className={styles.handOffInput}
        rows={3}
        value={prompt}
        disabled={action.busy}
        onChange={(e) => setPrompt(e.currentTarget.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            submit();
          }
        }}
      />
      <p className={styles.handOffNote}>{t("personalTodos.handOffNote")}</p>
      {action.error && (
        <p className={styles.banner} role="alert">
          {t(action.error)}
        </p>
      )}
      <div className={styles.handOffActions}>
        <Button variant="ghost" disabled={action.busy} onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={!peer || !chosen || !prompt.trim()}
          loading={action.busy}
          onClick={submit}
        >
          {t("personalTodos.handOffConfirm", { name: chosen?.name ?? "Bot" })}
        </Button>
      </div>
    </div>
  );
}
