import type { PiDispatchTarget } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { controlFromSpeech, dispatchIntent } from "./dispatch-speech.ts";

type Peer = NonNullable<ReturnType<typeof useRpc>["peer"]>;
export type DispatchSpeech = (text: string) =>
  | {
      protective: boolean;
      resumes: boolean;
      fragment?: boolean;
      run: (current: () => boolean) => Promise<string>;
    }
  | undefined;

/** Cache only the order already shown in the current chat, never the result of an action. */
export function useDispatchSpeech(
  botId: string | undefined,
  conversationId: string | undefined,
  messageId: string | undefined,
  botName: string,
  onSnapshot?: (items: PiDispatchTarget[]) => void,
  onRead?: (item: PiDispatchTarget) => void,
): DispatchSpeech | undefined {
  const { peer } = useRpc();
  const t = useT();
  const [saved, save] = useState<{ peer: Peer; messageId: string; tasks: PiDispatchTarget[] }>();
  const report = useEffectEvent((tasks: PiDispatchTarget[]) => onSnapshot?.(tasks));
  useEffect(() => {
    if (!peer || !botId || !conversationId || !messageId) return;
    let generation = 0;
    const refresh = () => {
      const own = ++generation;
      void peer.call("teams.dispatchBatch", { botId, conversationId }).then(
        (tasks) => {
          if (own !== generation) return;
          if (!tasks.every((item) => item.messageId === messageId)) {
            save(undefined);
            report([]);
            return;
          }
          save({ peer, messageId, tasks });
          report(tasks);
        },
        () => {
          if (own === generation) {
            save(undefined);
            report([]);
          }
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
      fragment:
        intent.action === "revisionHint" ||
        (intent.action === "clarify" &&
          /第[一二三两123](?:项|件|个|条)(?:任务|事|工作)?[。！.!\s]*$/u.test(text)),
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
          onRead,
        ),
    };
  };
}
