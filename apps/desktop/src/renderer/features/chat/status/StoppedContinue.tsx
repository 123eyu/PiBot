import { type Bot, type Message, RpcError, RpcErrorCodes } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { requirePeer } from "../../settings/operations.ts";
import styles from "../chat.module.css";
import { ModelRecovery } from "./ModelRecovery.tsx";

/**
 * 「接着写」 under a reply the person stopped: the same model picks the run up from its session.
 * Changing the model is the way out only when continuing did not work.
 */
export function StoppedContinue({ message, bot }: { message: Message; bot?: Bot }) {
  const t = useT(),
    { peer } = useRpc();
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState<"failed" | "uncertain">();
  const locked = useRef(false);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    lifetime.current = new AbortController();
    return () => lifetime.current.abort();
  }, []);
  // An image Bot or an external agent has no session for Pi Bot to continue.
  if (!bot || bot.category === "image" || bot.kind === "agent" || !message.runId) return null;
  const runId = message.runId;
  const resume = async () => {
    if (locked.current || requested || error === "uncertain") return;
    locked.current = true;
    setBusy(true);
    setError(undefined);
    const signal = AbortSignal.any([lifetime.current.signal, AbortSignal.timeout(30_000)]);
    try {
      await requirePeer(peer).call(
        "runs.retry",
        {
          source: "dm",
          botId: bot.id,
          conversationId: message.conversationId,
          failedRunId: runId,
          origin: "user",
        },
        { signal, timeoutMs: 30_000 },
      );
      if (!lifetime.current.signal.aborted) setRequested(true);
    } catch (cause) {
      if (!lifetime.current.signal.aborted)
        setError(
          signal.aborted || (cause instanceof RpcError && cause.code === RpcErrorCodes.timeout)
            ? "uncertain"
            : "failed",
        );
    } finally {
      locked.current = false;
      if (!lifetime.current.signal.aborted) setBusy(false);
    }
  };
  return (
    <>
      <Button
        variant="ghost"
        loading={busy}
        disabled={!peer || requested || error === "uncertain"}
        onClick={() => void resume()}
      >
        {t(requested ? "chat.continuingWriting" : "chat.continueWriting")}
      </Button>
      {error && (
        <>
          <span className={styles.notice} role="alert">
            {t(error === "uncertain" ? "chat.resumeUncertain" : "chat.continueWritingFailed")}
          </span>
          {error === "failed" && <ModelRecovery message={message} bot={bot} />}
        </>
      )}
    </>
  );
}
