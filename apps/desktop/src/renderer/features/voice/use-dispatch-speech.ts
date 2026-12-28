import type { PiDispatchTarget } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { useEffect, useRef, useState } from "react";
import { controlFromSpeech, dispatchIntent } from "./dispatch-speech.ts";

type Peer = NonNullable<ReturnType<typeof useRpc>["peer"]>;
export type DispatchSpeech = (text: string) =>
  | {
      protective: boolean;
      resumes: boolean;
      run: (current: () => boolean) => Promise<string>;
    }
  | undefined;

/** Cache only the order already shown in the current chat, never the result of an action. */
export function useDispatchSpeech(
  botId: string | undefined,
  conversationId: string | undefined,
  messageId: string | undefined,
  botName: string,
): DispatchSpeech | undefined {
  const { peer } = useRpc();
  const t = useT();
  const [saved, save] = useState<{ peer: Peer; messageId: string; tasks: PiDispatchTarget[] }>();
  useEffect(() => {
    if (!peer || !botId || !conversationId || !messageId) return;
    let generation = 0;
    const refresh = () => {
      const own = ++generation;
      void peer.call("teams.dispatchBatch", { botId, conversationId }).then(
        (tasks) => {
          if (own === generation)
            save({
              peer,
              messageId,
              tasks: tasks.every((i) => i.messageId === messageId) ? tasks : [],
            });
        },
        () => {
          if (own === generation) save(undefined);
        },
      );
    };
    const unsubscribe = peer.on("teams.dispatch.changed", (event) => {
      if (event.messageId === messageId) refresh();
    });
    refresh();
    return () => {
      generation++;
      unsubscribe();
    };
  }, [peer, botId, conversationId, messageId]);
  const live = useRef({ peer, messageId, conversationId });
  live.current = { peer, messageId, conversationId };
  if (!peer || !botId || !conversationId || !messageId) return;
  const tasks = saved?.peer === peer && saved.messageId === messageId ? saved.tasks : [];
  return (text) => {
    const intent = dispatchIntent(text, botName, tasks);
    if (!intent) return;
    return {
      protective: intent.action === "stop" || intent.action === "pause",
      resumes: intent.action === "resume",
      run: (current) =>
        controlFromSpeech(
          peer,
          { botId, conversationId },
          tasks,
          intent,
          () =>
            current() &&
            live.current.peer === peer &&
            live.current.conversationId === conversationId &&
            live.current.messageId === messageId,
          t,
        ),
    };
  };
}
