import type { ChannelTarget } from "@pibot/channels-contract";
import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import { splitText } from "./adapters/markdown.ts";
import { type ChannelConnection, ChannelError } from "./adapters/types.ts";
import type { ChannelKernelEvent, ChannelLog, ChannelRepos } from "./context.ts";
import type { OutboundQueue } from "./outbound.ts";

/** One edit or draft update per second keeps well inside every platform's rate limits. */
const EDIT_INTERVAL_MS = 1000;
/** A watched group or dispatched Bot conversation keeps answering in IM for this long. */
const CONVERSATION_WATCH_MS = 2 * 60 * 60 * 1000;
/** Events of a run whose `chat.send` has not returned yet are held this long. */
const EARLY_MS = 10_000;

export interface ReplyRoute {
  accountId: string;
  channelConversationId: string;
  chatId: string;
  topic: string;
  /** The person's message, so the first reply quotes it in busy group chats. */
  replyTo?: string;
  pibotConversationId?: string;
}
interface Bubble {
  messageId: string;
  text: string;
  sent: string[];
  shown: string[];
  drafting: boolean;
  lastDraft?: string;
  timer?: ReturnType<typeof setTimeout>;
  chain: Promise<void>;
}
interface Delivery {
  route: ReplyRoute;
  /** Shown before replies; undefined for Pi in its own private chat. */
  label: (botId: string) => string | undefined;
  bubbles: Map<string, Bubble>;
  target: ChannelTarget;
  first: boolean;
}

export class ReplyDelivery {
  private readonly runs = new Map<string, Delivery>();
  private readonly conversations = new Map<string, { delivery: Delivery; until: number }>();
  private readonly piMessages = new Map<string, { route: ReplyRoute; at: number }>();
  private readonly early = new Map<string, { at: number; events: ChannelKernelEvent[] }>();
  constructor(
    private readonly repos: ChannelRepos,
    private readonly connection: (accountId: string) => ChannelConnection | undefined,
    private readonly outbound: OutboundQueue,
    private readonly language: () => "zh" | "en",
    private readonly log: ChannelLog,
    private readonly signal: AbortSignal,
    private readonly onSent?: (info: {
      accountId: string;
      channelConversationId: string;
      botId: string;
      length: number;
    }) => void,
    private readonly onChannelRun?: (runId: string) => void,
  ) {}

  /** A run started from an IM message; its reply goes back there. */
  trackRun(
    runId: string,
    route: ReplyRoute,
    target: ChannelTarget,
    label: (botId: string) => string | undefined,
  ) {
    const delivery: Delivery = { route, label, bubbles: new Map(), target, first: true };
    this.runs.set(runId, delivery);
    const held = this.early.get(runId);
    this.early.delete(runId);
    for (const event of held?.events ?? []) this.handle(event);
  }

  /** Remembers Pi's assistant message id so any Bot or group Pi dispatches replies directly to IM. */
  trackPiMessage(messageId: string, route: ReplyRoute) {
    const now = Date.now();
    for (const [id, entry] of this.piMessages)
      if (now - entry.at > CONVERSATION_WATCH_MS) this.piMessages.delete(id);
    if (this.piMessages.size > 200)
      this.piMessages.delete(this.piMessages.keys().next().value as string);
    this.piMessages.set(messageId, { route, at: now });
  }

  piMessageRoute(messageId: string): ReplyRoute | undefined {
    const entry = this.piMessages.get(messageId);
    if (!entry) return undefined;
    if (Date.now() - entry.at > CONVERSATION_WATCH_MS) {
      this.piMessages.delete(messageId);
      return undefined;
    }
    return entry.route;
  }

  /** Follows a Pi Bot conversation (group or dispatched Bot topic) so its replies go straight to IM. */
  watchConversation(
    pibotConversationId: string,
    route: ReplyRoute,
    target: ChannelTarget,
    label: (botId: string) => string | undefined,
  ) {
    const existing = this.conversations.get(pibotConversationId);
    const delivery = existing?.delivery ?? {
      route,
      label,
      bubbles: new Map(),
      target,
      first: true,
    };
    delivery.route = route;
    this.conversations.set(pibotConversationId, {
      delivery,
      until: Date.now() + CONVERSATION_WATCH_MS,
    });
    // Replay any early events that arrived for this conversation before the watch registered.
    for (const [runId, held] of [...this.early.entries()]) {
      const matches = held.events.some(
        (e) =>
          (e.payload as { conversationId?: string } | undefined)?.conversationId ===
          pibotConversationId,
      );
      if (!matches) continue;
      this.early.delete(runId);
      this.onChannelRun?.(runId);
      for (const event of held.events) this.handle(event);
    }
  }

  /** Group conversations answer with several Bots and runs; follow the whole conversation. */
  watchGroup(
    pibotConversationId: string,
    route: ReplyRoute,
    target: ChannelTarget,
    label: (botId: string) => string | undefined,
  ) {
    this.watchConversation(pibotConversationId, route, target, label);
  }

  handle(event: ChannelKernelEvent) {
    if (
      event.method !== "chat.delta" &&
      event.method !== "chat.done" &&
      event.method !== "chat.error"
    )
      return;
    const payload = event.payload as {
      runId?: string;
      botId?: string;
      conversationId?: string;
      groupId?: string;
      messageId?: string;
      text?: string;
      code?: string;
    };
    if (!payload.runId || !payload.messageId) return;
    const delivery = this.deliveryFor(payload.runId, payload.conversationId);
    if (!delivery) {
      this.holdEarly(payload.runId, event);
      return;
    }
    this.onChannelRun?.(payload.runId);
    const bubble = this.bubble(delivery, payload.messageId);
    if (event.method === "chat.delta") {
      bubble.text += payload.text ?? "";
      bubble.timer ??= setTimeout(() => {
        bubble.timer = undefined;
        this.flush(delivery, payload.botId ?? "", bubble, false);
      }, EDIT_INTERVAL_MS);
      return;
    }
    if (event.method === "chat.error" && payload.code !== "aborted") {
      const t = this.language() === "zh" ? channelsZh : channelsEn;
      const name = delivery.label(payload.botId ?? "") ?? "Pi";
      bubble.text += `${bubble.text ? "\n\n" : ""}${t["channels.im.notice.run_failed"].replace("{bot}", name)}`;
    }
    clearTimeout(bubble.timer);
    bubble.timer = undefined;
    this.flush(delivery, payload.botId ?? "", bubble, true);
    if (!payload.groupId) this.runs.delete(payload.runId);
  }

  private deliveryFor(runId: string, conversationId: string | undefined) {
    const run = this.runs.get(runId);
    if (run) return run;
    if (!conversationId) return undefined;
    const watch = this.conversations.get(conversationId);
    if (!watch) return undefined;
    if (watch.until < Date.now()) {
      this.conversations.delete(conversationId);
      return undefined;
    }
    return watch.delivery;
  }
  private holdEarly(runId: string, event: ChannelKernelEvent) {
    const now = Date.now();
    for (const [id, held] of this.early) if (now - held.at > EARLY_MS) this.early.delete(id);
    // Only a handful of sends are ever in flight; this bounds memory if one never returns.
    if (this.early.size > 32) return;
    const held = this.early.get(runId) ?? { at: now, events: [] };
    if (held.events.length < 500) held.events.push(event);
    this.early.set(runId, held);
  }
  private bubble(delivery: Delivery, messageId: string) {
    let bubble = delivery.bubbles.get(messageId);
    if (!bubble) {
      bubble = {
        messageId,
        text: "",
        sent: [],
        shown: [],
        drafting: false,
        chain: Promise.resolve(),
      };
      delivery.bubbles.set(messageId, bubble);
      // Old bubbles of a long group conversation are finished; keep the map small.
      if (delivery.bubbles.size > 50) {
        const oldest = delivery.bubbles.keys().next().value;
        if (oldest !== undefined) delivery.bubbles.delete(oldest);
      }
    }
    return bubble;
  }
  /** Serialized per bubble and per chat: sends and edits never overtake each other. */
  private flush(delivery: Delivery, botId: string, bubble: Bubble, final: boolean) {
    const chatKey = `${delivery.route.accountId}:${delivery.route.chatId}`;
    bubble.chain = bubble.chain
      .then(async () => {
        const connection = this.connection(delivery.route.accountId);
        const trimmed = bubble.text.trim();
        if (!connection || !trimmed) return;
        const label = delivery.label(botId);
        const sender = label ? { botId, name: label } : undefined;
        const parts = splitText(trimmed, connection.maxText);

        // Native draft streaming (e.g. Telegram sendMessageDraft) for single-part in-flight updates.
        const streamFn = connection.stream;
        if (!final && parts.length === 1 && !bubble.sent.length && streamFn) {
          const draftText = parts[0] as string;
          if (bubble.lastDraft === draftText) return;
          const draft = await this.outbound.enqueue(chatKey, this.signal, () =>
            streamFn(
              delivery.route.chatId,
              bubble.messageId,
              {
                markdown: draftText,
                ...(label ? { label, sender } : {}),
                ...(delivery.route.topic ? { topic: delivery.route.topic } : {}),
                card: { kind: "reply" },
              },
              this.signal,
            ),
          );
          if (draft.supported) {
            bubble.drafting = true;
            bubble.lastDraft = draftText;
            if (draft.messageId && !bubble.sent[0]) bubble.sent[0] = draft.messageId;
            return;
          }
        }

        for (const [index, part] of parts.entries()) {
          if (bubble.shown[index] === part) continue;
          const message = {
            markdown: part,
            ...(label && index === 0 ? { label, sender } : {}),
            ...(delivery.route.topic ? { topic: delivery.route.topic } : {}),
            card: { kind: "reply" as const },
          };
          const existing = bubble.sent[index];
          if (existing) {
            await this.outbound.enqueue(chatKey, this.signal, () =>
              connection.edit(delivery.route.chatId, existing, message, this.signal),
            );
          } else {
            const quote = delivery.first ? delivery.route.replyTo : undefined;
            delivery.first = false;
            const sendPayload = { ...message, ...(quote ? { replyTo: quote } : {}) };
            const finishFn =
              final && bubble.drafting && index === 0 ? connection.finishStream : undefined;
            const id = await this.outbound.enqueue(chatKey, this.signal, () =>
              finishFn
                ? finishFn(delivery.route.chatId, bubble.messageId, sendPayload, this.signal)
                : connection.send(delivery.route.chatId, sendPayload, this.signal),
            );
            bubble.sent[index] = id;
            bubble.drafting = false;
            this.repos.conversations.recordMessage(delivery.route.channelConversationId, id, {
              direction: "out",
              pibotConversationId: delivery.route.pibotConversationId ?? null,
              runId: null,
              // Quoting any reply of a Bot or group goes back to that target.
              target: delivery.target,
            });
            this.onSent?.({
              accountId: delivery.route.accountId,
              channelConversationId: delivery.route.channelConversationId,
              botId,
              length: part.length,
            });
          }
          bubble.shown[index] = part;
        }
      })
      .catch((error: unknown) => {
        // The reply stays in Pi Bot; a failed IM copy is logged with its fixed code only.
        this.log.warn({
          module: "channels.delivery",
          code: error instanceof ChannelError ? error.failure : "internal",
        });
      });
  }
  dispose() {
    for (const delivery of [
      ...this.runs.values(),
      ...[...this.conversations.values()].map((g) => g.delivery),
    ])
      for (const bubble of delivery.bubbles.values()) clearTimeout(bubble.timer);
    this.runs.clear();
    this.conversations.clear();
    this.piMessages.clear();
    this.early.clear();
  }
}
