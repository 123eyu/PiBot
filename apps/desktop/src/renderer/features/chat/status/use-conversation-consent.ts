// What this conversation lets Bots do without asking (operate a phone, run commands outside the
// sandbox), in sync with the brain.
import type { ChatPeer } from "@pibot/client-core";
import type { ConversationCommands, ConversationPhones } from "@pibot/protocol";
import { useCallback, useEffect, useState } from "react";

interface Consents {
  phones: ConversationPhones;
  commands: ConversationCommands;
}

// Spelled out as unions: both kinds take the same parameters, which a generic name would hide.
const getMethod = (kind: keyof Consents): `conversations.${keyof Consents}.get` =>
  `conversations.${kind}.get`;
const revokeMethod = (kind: keyof Consents): `conversations.${keyof Consents}.revoke` =>
  `conversations.${kind}.revoke`;

export function useConversationConsent<K extends keyof Consents>(
  kind: K,
  peer: ChatPeer | null | undefined,
  conversationId?: string,
) {
  const [state, setState] = useState<Consents[K] | null>(null);
  useEffect(() => {
    setState(null);
    if (!peer || !conversationId) return;
    let request: AbortController | undefined;
    const load = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      return peer.call(getMethod(kind), { conversationId }, { signal }).then(
        (value) => {
          if (!signal.aborted) setState(value as Consents[K]);
        },
        () => {
          // An older brain has no such consent: show no badge.
          if (!signal.aborted) setState(null);
        },
      );
    };
    const offs = [
      peer.on(`conversations.${kind}.changed`, (event) => {
        if (event.conversationId === conversationId) setState(event as Consents[K]);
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
  }, [kind, peer, conversationId]);
  const revoke = useCallback(
    async (signal: AbortSignal) => {
      if (!peer || !conversationId) return;
      const value = await peer.call(revokeMethod(kind), { conversationId }, { signal });
      if (!signal.aborted) setState(value as Consents[K]);
    },
    [kind, peer, conversationId],
  );
  // A draft chat has neither a conversation nor a state yet, so the two ids alone would "match".
  return {
    consent: state && state.conversationId === conversationId ? state : undefined,
    revoke,
  };
}
