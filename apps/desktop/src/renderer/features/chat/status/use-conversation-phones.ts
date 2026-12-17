// Which phones this conversation lets Bots operate without asking, in sync with the brain.
import type { ChatPeer } from "@pibot/client-core";
import type { ConversationPhones } from "@pibot/protocol";
import { useCallback, useEffect, useState } from "react";

export function useConversationPhones(peer: ChatPeer | null | undefined, conversationId?: string) {
  const [state, setState] = useState<ConversationPhones | null>(null);
  useEffect(() => {
    setState(null);
    if (!peer || !conversationId) return;
    let request: AbortController | undefined;
    const load = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      return peer.call("conversations.phones.get", { conversationId }, { signal }).then(
        (value) => {
          if (!signal.aborted) setState(value);
        },
        () => {
          // An older brain has no such consent: show no badge.
          if (!signal.aborted) setState(null);
        },
      );
    };
    const offs = [
      peer.on("conversations.phones.changed", (event) => {
        if (event.conversationId === conversationId) setState(event);
      }),
      // A restarted brain has forgotten every consent.
      peer.on("brain.status", (event) => {
        if (event.state === "ready") void load();
      }),
    ];
    void load();
    return () => {
      request?.abort();
      for (const off of offs) off();
    };
  }, [peer, conversationId]);
  const revoke = useCallback(
    async (signal: AbortSignal) => {
      if (!peer || !conversationId) return;
      const value = await peer.call("conversations.phones.revoke", { conversationId }, { signal });
      if (!signal.aborted) setState(value);
    },
    [peer, conversationId],
  );
  // A draft chat has neither a conversation nor a state yet, so the two ids alone would "match".
  return {
    phones: state && state.conversationId === conversationId ? state.phones : [],
    revoke,
  };
}
