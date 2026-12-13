import type { Message, MethodParams } from "@pibot/protocol";
import { useNavigation, useRpc } from "@pibot/renderer-kit";
import { useLayoutEffect, useRef, useState } from "react";

type Input = MethodParams["chat.retryFromMessage"];
type Fork = NonNullable<Input["fork"]>;

export function useMessageFork(botId: string | undefined) {
  const { peer } = useRpc();
  const { navigate, view } = useNavigation();
  const pending = useRef<AbortController>(undefined);
  const [state, setState] = useState<{
    rowId: string;
    status: "working" | "failed" | "uncertain";
    request?: Input;
  }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: leaving the source ends local navigation ownership
  useLayoutEffect(() => {
    setState(undefined);
    return () => {
      pending.current?.abort();
      pending.current = undefined;
    };
  }, [peer, view.name, view.botId, view.topicId, view.groupId, view.threadId]);

  const open = (conversationId: string) =>
    navigate({ name: "chat", botId, topicId: conversationId });

  async function start(rowId: string, message: Message, fork: Fork) {
    if (!peer || !botId || pending.current || state?.status === "uncertain") return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setState({ rowId, status: "working" });
    let request: Input | undefined;
    try {
      const source = { botId, conversationId: message.conversationId, messageId: message.id, fork };
      const { hash } = await peer.call("chat.retryPreview", source, { signal, timeoutMs: 30_000 });
      request = { ...source, hash, confirmed: true, requestId: crypto.randomUUID() };
      const receipt = await peer.call("chat.retryFromMessage", request, {
        signal,
        timeoutMs: 185_000,
      });
      if (signal.aborted) return;
      if (receipt.state === "done" && receipt.conversationId) open(receipt.conversationId);
      else
        setState({ rowId, status: receipt.state === "failed" ? "failed" : "uncertain", request });
    } catch {
      if (!signal.aborted) setState({ rowId, status: request ? "uncertain" : "failed", request });
    } finally {
      if (pending.current === controller) pending.current = undefined;
    }
  }

  async function check() {
    if (!peer || pending.current || !state?.request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { botId, conversationId, messageId, requestId } = state.request;
    pending.current = controller;
    try {
      const receipt = await peer.call(
        "chat.retryStatus",
        { botId, conversationId, messageId, requestId },
        { signal, timeoutMs: 10_000 },
      );
      if (signal.aborted) return;
      if (receipt?.state === "done" && receipt.conversationId) open(receipt.conversationId);
      else if (receipt?.state === "failed") setState({ rowId: state.rowId, status: "failed" });
    } catch {
      // Keep the original uncertain receipt available for the next status check.
    } finally {
      if (pending.current === controller) pending.current = undefined;
    }
  }

  const dismiss = () => {
    if (state?.status !== "uncertain") return;
    pending.current?.abort();
    pending.current = undefined;
    setState(undefined);
  };
  return { start, check, dismiss, state, enabled: !!botId && !!peer };
}
