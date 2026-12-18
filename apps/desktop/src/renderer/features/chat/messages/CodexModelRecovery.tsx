import { useRpc, useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import styles from "../chat.module.css";

export function CodexModelRecovery({
  botId,
  conversationId,
  rejected,
  disabled,
  retry,
  openProfile,
}: {
  botId: string;
  conversationId: string;
  rejected: string;
  disabled: boolean;
  retry(): void;
  openProfile(): void;
}) {
  const { peer } = useRpc();
  const t = useT();
  const [choices, setChoices] = useState<{ id: string; name: string }[]>();
  const [pending, setPending] = useState<string>();
  const [failed, setFailed] = useState(false);
  const lifetime = useRef<AbortController>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setChoices(undefined);
    if (peer)
      void peer
        .call("externalAgents.sessionOptions", { botId }, { signal: controller.signal })
        .then(
          (options) => {
            if (!controller.signal.aborted)
              setChoices(options.model?.options.filter(({ id }) => id !== rejected) ?? []);
          },
          () => {
            if (!controller.signal.aborted) setChoices([]);
          },
        );
    return () => controller.abort();
  }, [peer, botId, rejected]);

  const choose = async (value: string) => {
    const signal = lifetime.current?.signal;
    if (!peer || !signal || signal.aborted || pending || disabled) return;
    setPending(value);
    setFailed(false);
    try {
      await peer.call(
        "externalAgents.setOption",
        { botId, conversationId, kind: "model", value },
        { signal, timeoutMs: 20_000 },
      );
      if (!signal.aborted) retry();
    } catch {
      if (!signal.aborted) setFailed(true);
    } finally {
      if (!signal.aborted) setPending(undefined);
    }
  };

  return (
    <>
      {choices?.map(({ id, name }) => (
        <Button
          key={id}
          variant="secondary"
          loading={pending === id}
          disabled={disabled || !!pending}
          onClick={() => void choose(id)}
        >
          {t("externalAgents.errors.codexPickAndRetry", { model: name })}
        </Button>
      ))}
      {choices?.length === 0 && (
        <Button variant="secondary" onClick={openProfile}>
          {t("externalAgents.panel.botDefaults")}
        </Button>
      )}
      {failed && (
        <p className={styles.notice} role="status">
          {t("externalAgents.session.failed")}
        </p>
      )}
    </>
  );
}
