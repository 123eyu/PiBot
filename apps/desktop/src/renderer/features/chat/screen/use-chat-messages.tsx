import {
  type ChatAdditionMode,
  chatReplyTo,
  type Message,
  slashHelpRequest,
} from "@pibot/protocol";
import { useNavigation } from "@pibot/renderer-kit";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  OFFLINE_SEND_SETTLED,
  type OfflineReceipt,
  useOfflineSends,
} from "../../global-state/offline-sends.tsx";
import { useSpokenDraft } from "../composer/composer-drafts.tsx";
import { AdditionStatus } from "../composer/SendOptions.tsx";
import { useMessageFocus } from "../messages/use-message-focus.ts";
import { useMessageScroll } from "../messages/use-message-scroll.ts";
import type { ConnectedChatProps } from "./chat-screen-model.ts";
import type { useChatState } from "./use-chat-state.tsx";

export function useChatMessages({
  visible,
  disconnected,
  view,
  consumeChatFocus,
  controller,
  state,
  text,
  setText,
  startupSend,
  draftOptions,
  clearDraftOptions,
  retryDraft,
  reply,
  setMediaError,
  draftMode,
  isDraft,
  activity,
  resetInputHistory,
  scroll,
  messageContent,
  atBottom,
  anchor,
  notices,
  sendingBlocked,
  waiting,
  model,
  attachments,
  catalog,
  activeModelOverride,
  draftId,
  draftKey,
}: ConnectedChatProps & ReturnType<typeof useChatState>) {
  const offline = useOfflineSends();
  const { navigate } = useNavigation();
  useEffect(() => {
    const reload = (event: Event) => {
      const route = (event as CustomEvent<OfflineReceipt>).detail;
      if (route.botId !== state.bot?.id) return;
      if (route.conversationId === state.conversationId) void controller.reload();
      else if (visible && draftId && route.draftId === draftId && route.conversationId)
        navigate({ name: "chat", botId: route.botId, topicId: route.conversationId });
    };
    window.addEventListener(OFFLINE_SEND_SETTLED, reload);
    return () => window.removeEventListener(OFFLINE_SEND_SETTLED, reload);
  }, [controller, draftId, navigate, state.bot?.id, state.conversationId, visible]);
  const retryCache = useRef(new Map<string, { text: string; ids: string[] } | undefined>());
  const retries = useMemo(() => {
    const result = new Map<string, { text: string; ids: string[] } | undefined>();
    const users = new Map(
      state.messages
        .filter((message) => message.role === "user")
        .map((message) => [message.id, message]),
    );
    let previousUser: { text: string; ids: string[] } | undefined;
    for (const message of state.messages) {
      if (message.role === "user")
        previousUser = {
          text: message.content,
          ids: message.attachments?.map((item) => item.id) ?? [],
        };
      else {
        const inputId = chatReplyTo(message);
        const input = inputId ? users.get(inputId) : undefined;
        const owned =
          input && input.conversationId === message.conversationId && input.runId === message.runId;
        result.set(
          message.id,
          inputId
            ? owned
              ? {
                  text: input.content,
                  ids: input.attachments?.map((item) => item.id) ?? [],
                }
              : undefined
            : previousUser,
        );
      }
    }
    // Reuse unchanged entries so a streaming delta does not hand every message a new ids array.
    const previous = retryCache.current;
    for (const [id, entry] of result) {
      const old = previous.get(id);
      if (
        entry &&
        old &&
        old.text === entry.text &&
        old.ids.length === entry.ids.length &&
        old.ids.every((value, index) => value === entry.ids[index])
      )
        result.set(id, old);
    }
    retryCache.current = result;
    return result;
  }, [state.messages]);
  // Element identity per message object: deltas keep other messages' references, so memo holds.
  const footers = useRef(new WeakMap<Message, ReactNode>());
  const userFooter = (message: Message) => {
    if (!state.historyReady) return undefined;
    let footer = footers.current.get(message);
    if (!footer) {
      footer = (
        <AdditionStatus
          message={message}
          {...(state.bot
            ? {
                target: {
                  kind: "dm" as const,
                  botId: state.bot.id,
                  agent: state.bot.kind === "agent",
                },
              }
            : {})}
        />
      );
      footers.current.set(message, footer);
    }
    return footer;
  };

  const messageFocus = useMessageFocus({
    controller,
    focus: view.focus,
    consume: consumeChatFocus,
    scroll,
    atBottom,
    anchor,
  });
  const messageScroll = useMessageScroll({
    identity: controller,
    active: visible,
    pending: messageFocus.pending,
    holdPosition: messageFocus.holdPosition,
    scroll,
    content: messageContent,
    atBottom,
    anchor,
    messageIds: state.messages.map((message) => message.id),
    streaming: state.messages.at(-1)?.status === "streaming",
    cancelFocus: messageFocus.cancel,
  });
  // Message commits change DOM height even though the effect only reads the scroll container.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resize after history and delta commits
  useLayoutEffect(() => {
    const container = scroll.current;
    if (!container || !visible || messageFocus.pending) return;
    if (anchor.current && !state.loadingMore) {
      container.scrollTop = anchor.current.top + container.scrollHeight - anchor.current.height;
      anchor.current = undefined;
    } else if (!anchor.current && atBottom.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [
    state.messages,
    state.loading,
    state.loadingMore,
    activity.state,
    notices,
    messageFocus.pending,
    visible,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: These state setters and refs retain their original hook identity across this extraction.
  const send = useCallback(
    async (
      value: string,
      ids?: string[],
      mode: ChatAdditionMode = "steer",
      explicitSend = false,
    ) => {
      const inputs = ids ? [] : attachments.drafts.map((item) => item.input);
      const attachmentIds = ids ?? retryDraft.attachments.map((item) => item.id);
      if (
        sendingBlocked ||
        state.loading ||
        attachments.reading ||
        (!value.trim() && !inputs.length && !attachmentIds.length)
      )
        return false;
      if (state.bot?.category === "image" && !ids && inputs.length) {
        if (inputs.some((input) => input.kind !== "image")) {
          setMediaError("media.imageOnly");
          return false;
        }
        const mode = inputs.length ? "image-to-image" : "text-to-image";
        if (!model || !("modes" in model) || !model.modes.includes(mode)) {
          setMediaError("media.modeMismatch");
          return false;
        }
      }
      setMediaError(undefined);
      messageFocus.cancel();
      atBottom.current = true;
      const bot = state.bot;
      const provider = catalog.providers.find(
        (item) => item.id === (activeModelOverride?.provider ?? bot?.modelProvider),
      );
      const queues =
        offline &&
        (!offline.online || !navigator.onLine) &&
        bot &&
        bot.kind !== "agent" &&
        !!model &&
        provider?.group !== "local" &&
        !slashHelpRequest(value);
      if (queues && !explicitSend) return false;
      let accepted: boolean;
      if (queues && (state.conversationId || isDraft)) {
        accepted = await offline.enqueue(
          bot.name,
          {
            botId: bot.id,
            ...(isDraft
              ? {
                  newTopic: true,
                  initialMode: draftMode,
                  ...(state.draftWorkplace ? { workplace: state.draftWorkplace } : {}),
                  ...(draftOptions ? { draftOptions } : {}),
                }
              : { topicId: state.conversationId }),
            text: value,
            ...(inputs.length ? { attachments: inputs } : {}),
            ...(attachmentIds.length ? { attachmentIds } : {}),
            ...(!ids && reply?.draft ? { replyToMessageId: reply.draft.message.id } : {}),
          },
          isDraft ? { draftId } : undefined,
        );
      } else
        accepted = await controller.send(
          value,
          inputs,
          attachmentIds.length ? attachmentIds : undefined,
          // ACP agents cannot take input mid-turn; a plain Enter waits for the turn to end.
          waiting ? "queue" : state.bot?.kind === "agent" && mode === "steer" ? "followUp" : mode,
          isDraft ? draftMode : undefined,
          ids ? undefined : reply?.draft?.message.id,
          isDraft ? draftOptions : undefined,
        );
      if (accepted) {
        resetInputHistory();
        if (!ids) {
          attachments.clear();
          retryDraft.clear();
          if (reply?.draft) reply.clear(reply.draft.message.id);
          setText((current) => (current === value ? "" : current));
          clearDraftOptions();
        }
      }
      return accepted;
    },
    [
      sendingBlocked,
      activeModelOverride,
      catalog.providers,
      offline,
      state.conversationId,
      state.draftWorkplace,
      waiting,
      isDraft,
      draftId,
      draftMode,
      draftOptions,
      clearDraftOptions,
      state.bot,
      model,
      state.loading,
      controller,
      attachments,
      retryDraft,
      resetInputHistory,
      setText,
      reply,
      messageFocus.cancel,
    ],
  );
  const spokenDraft = useSpokenDraft();
  /** Sends the refused message again. A spoken one takes nothing along that is only drafted. */
  const resend = async () => {
    const { retryText, retrySpoken } = state;
    if (retryText === undefined) return;
    if (!retrySpoken) await send(retryText);
    // Its words had been put into the composer.
    else if (await send(retryText, [])) spokenDraft.takeOut(draftKey, retryText);
  };
  useEffect(() => {
    if (startupSend.queued === undefined) return;
    if (disconnected || state.historyError || state.metadataError) {
      startupSend.cancel();
      return;
    }
    if (sendingBlocked || state.loading || attachments.reading) return;
    // Consume synchronously before send() so a queued startup Enter can never fire twice.
    const pending = startupSend.take();
    if (pending && pending === text && pending.trim())
      void send(pending, undefined, undefined, true);
  }, [
    startupSend,
    disconnected,
    state.historyError,
    state.metadataError,
    sendingBlocked,
    state.loading,
    attachments.reading,
    text,
    send,
  ]);
  return { retries, userFooter, messageFocus, messageScroll, send, resend };
}
