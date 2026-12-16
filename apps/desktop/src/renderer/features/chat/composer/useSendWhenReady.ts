import { useCallback, useEffect, useRef } from "react";

const PATIENCE_MS = 15_000;

/**
 * The composer accepts typing while the chat behind it is still being read, for example right after
 * the app starts. Enter pressed in that moment used to do nothing at all; it now waits for the chat
 * and sends then, unless the text or the chat changed meanwhile.
 */
export function useSendWhenReady(input: {
  text: string;
  botId: string | undefined;
  conversationId: string | null | undefined;
  blocked: boolean;
  /** Blocked only because the chat is still loading, not by an error or an unfinished send. */
  loading: boolean;
  send(text: string): void;
}) {
  const { text, botId, conversationId, blocked, loading, send } = input;
  const waiting = useRef<{
    text: string;
    botId: string | undefined;
    conversationId: string | null | undefined;
    until: number;
  }>(undefined);
  const latest = useRef(send);
  latest.current = send;
  useEffect(() => {
    const held = waiting.current;
    if (!held) return;
    const same =
      held.text === text &&
      held.botId === botId &&
      (!held.conversationId || held.conversationId === conversationId);
    if (!same || Date.now() > held.until || (blocked && !loading)) {
      waiting.current = undefined;
      return;
    }
    if (blocked) return;
    waiting.current = undefined;
    latest.current(text);
  }, [text, botId, conversationId, blocked, loading]);
  return useCallback(() => {
    if (!blocked) latest.current(text);
    else if (loading && text.trim())
      waiting.current = { text, botId, conversationId, until: Date.now() + PATIENCE_MS };
  }, [text, botId, conversationId, blocked, loading]);
}
