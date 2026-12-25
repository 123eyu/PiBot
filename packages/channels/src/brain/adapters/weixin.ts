import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ChannelCredentials } from "@pibot/channels-contract";
import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import { z } from "zod";
import {
  type ChannelAdapter,
  type ChannelAdapterCapabilities,
  type ChannelAdapterOptions,
  type ChannelConnection,
  ChannelError,
  type OutboundMessage,
} from "./types.ts";
import { weixinRequest, weixinResult } from "./weixin-api.ts";

const REQUEST_TIMEOUT_MS = 15_000;
const START_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 1500;
/** The server holds a poll about this long and may name another time in its answer. */
const DEFAULT_POLL_MS = 35_000;
const POLL_MARGIN_MS = 10_000;
/** Longest text the platform takes; replies are split earlier to leave room for a Bot's name. */
const MAX_MESSAGE = 4000;
const MAX_TEXT = 3800;
const TYPING_TICKET_MS = 60 * 60 * 1000;

export const WEIXIN_CAPABILITIES: ChannelAdapterCapabilities = {
  streaming: "none",
  topics: false,
  buttons: false,
  identityPerMessage: "prefix",
  suggestions: "none",
  groups: false,
  repliesOnly: true,
  ownerBySignIn: true,
};

const ItemSchema = z.object({
  type: z.number().optional(),
  text_item: z.object({ text: z.string().optional() }).optional(),
  /** The platform's own transcript; the recording itself is not fetched. */
  voice_item: z.object({ text: z.string().optional() }).optional(),
});
const MessageSchema = z.object({
  message_id: z.union([z.number(), z.string()]).optional(),
  seq: z.union([z.number(), z.string()]).optional(),
  client_id: z.string().optional(),
  create_time_ms: z.number().optional(),
  from_user_id: z.string().optional(),
  group_id: z.string().optional(),
  message_type: z.number().optional(),
  item_list: z.array(ItemSchema).optional(),
  context_token: z.string().optional(),
});
type Message = z.infer<typeof MessageSchema>;
const FROM_PERSON = 1;
const TEXT = 1;
const VOICE = 3;
/** Several pictures sent together are explained once, not once each. */
const EXPLAIN_QUIET_MS = 10_000;

/** Message ids can exceed what a number holds exactly, so more than the id tells two apart. */
function messageId(message: Message, text: string) {
  const { message_id, seq, client_id, create_time_ms } = message;
  return createHash("sha256")
    .update(JSON.stringify([message_id, seq, client_id, create_time_ms, text]))
    .digest("hex")
    .slice(0, 40);
}

function readable(message: Message) {
  const lines: string[] = [];
  let unread = false;
  for (const item of message.item_list ?? []) {
    const line =
      item.type === TEXT
        ? item.text_item?.text
        : item.type === VOICE
          ? item.voice_item?.text
          : undefined;
    if (line?.trim()) lines.push(line.trim());
    else if (item.type !== undefined && item.type !== TEXT) unread = true;
  }
  return { text: lines.join("\n"), unread };
}

/**
 * A Bot's reply without the markup people would see as noise. Code stays as written (unless its
 * block is split over two messages), and so do names and paths: `__init__.py` or `src/**` must
 * not lose a character.
 */
export function replyToPlain(markdown: string): string {
  let fenced = false;
  const lines: string[] = [];
  for (const line of markdown.split("\n")) {
    if (/^\s*```[^`]*$/.test(line)) {
      fenced = !fenced;
      continue;
    }
    lines.push(
      fenced
        ? line
        : line
            .replace(/^#{1,6}\s+/, "")
            .replace(/^(\s*)[-*+]\s+/, "$1• ")
            .split(/(`[^`]+`)/)
            .map((part, index) =>
              index % 2
                ? part
                : part
                    .replace(/(?<![\w/*])\*\*(?=[^\s*/])([^*]+)(?<=[^\s*/])\*\*(?![\w/*])/g, "$1")
                    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)"),
            )
            .join(""),
    );
  }
  return lines.join("\n");
}

/** Everything the app writes itself, cards above all, is shown exactly as it is. */
function shown(message: OutboundMessage): string {
  const { card, markdown } = message;
  if (card?.kind === "reply") return replyToPlain(markdown);
  // The answer to a switch has its heading apart from the text.
  return card?.kind === "picker" && card.status === "info" && card.title
    ? `${card.title}\n\n${markdown}`
    : markdown;
}

export function weixinAdapter(): ChannelAdapter {
  return {
    platform: "weixin",
    capabilities: WEIXIN_CAPABILITIES,
    async connect(credentials: ChannelCredentials, handlers, options: ChannelAdapterOptions) {
      if (credentials.platform !== "weixin") throw new ChannelError("internal");
      const { token, botId, userId, signedInAt } = credentials;
      const base = (options.apiBaseUrl ?? credentials.baseUrl).replace(/\/+$/, "");
      const closing = new AbortController();
      const signal = AbortSignal.any([options.signal, closing.signal]);
      let ended = false;
      /** Every answer needs the token of the person's latest message. In memory only. */
      let context: string | undefined;
      let ticket: { value: string; at: number } | undefined;

      const call = async (
        name: string,
        body: Record<string, unknown>,
        callSignal: AbortSignal,
        timeoutMs = REQUEST_TIMEOUT_MS,
      ) =>
        (
          await weixinRequest({
            fetch: options.fetch,
            base,
            path: `/ilink/bot/${name}`,
            body,
            token,
            signal: callSignal,
            timeoutMs,
            ...(options.appVersion ? { appVersion: options.appVersion } : {}),
          })
        ).data;
      const signInEnded = () => {
        if (!ended) handlers.status({ connected: false, failure: "session_expired" });
        ended = true;
      };
      const copy = () => (handlers.language?.() === "en" ? channelsEn : channelsZh);

      const sendText = async (text: string, sendSignal: AbortSignal) => {
        if (ended) throw new ChannelError("session_expired");
        // Never cut here, and never start a chat: the platform only takes answers.
        if (!context || text.length > MAX_MESSAGE) throw new ChannelError("unsupported");
        const id = randomUUID();
        const answer = await call(
          "sendmessage",
          {
            msg: {
              from_user_id: "",
              to_user_id: userId,
              client_id: id,
              message_type: 2,
              message_state: 2,
              context_token: context,
              item_list: [{ type: TEXT, text_item: { text } }],
            },
          },
          AbortSignal.any([signal, sendSignal]),
        );
        const result = weixinResult(answer);
        if (result === "ended") {
          signInEnded();
          throw new ChannelError("session_expired");
        }
        if (result === "refused") throw new ChannelError("unsupported");
        // Accepted by the platform; it never says whether the message was delivered.
        return id;
      };
      const say = (key: "channels.im.weixin.textOnly" | "channels.im.weixin.lost") =>
        sendText(copy()[key], signal).catch(() => {
          // A courtesy line; the person can still write again.
        });

      let explainedAt = 0;
      const receive = async (raw: unknown) => {
        const parsed = MessageSchema.safeParse(raw);
        if (!parsed.success) return;
        const message = parsed.data;
        // One to one, and only the person who scanned: everyone else gets no answer at all.
        if (message.from_user_id !== userId || message.group_id) return;
        if (message.message_type !== undefined && message.message_type !== FROM_PERSON) return;
        // Written before this sign-in: it was for the connection before it, or for nobody.
        if (message.create_time_ms !== undefined && message.create_time_ms < signedInAt) return;
        if (message.context_token) context = message.context_token;
        const { text, unread } = readable(message);
        if (unread) {
          const quiet = Date.now() - explainedAt < EXPLAIN_QUIET_MS;
          explainedAt = Date.now();
          if (!quiet) await say("channels.im.weixin.textOnly");
        }
        if (!text) return;
        try {
          await handlers.message({
            chatId: userId,
            chatKind: "dm",
            chatTitle: "WeChat",
            messageId: messageId(message, text),
            topic: "",
            sender: { id: userId, name: userId, isBot: false },
            text,
            addressed: true,
          });
        } catch {
          // Part of it may have been done, so it is never tried again: the person is told instead,
          // and it doesn't hold back what comes after it.
          if (!signal.aborted) await say("channels.im.weixin.lost");
        }
      };

      const poll = async () => {
        let cursor = options.cursor ?? "";
        let holdMs = DEFAULT_POLL_MS;
        let backoff = 1000;
        let reported: string | undefined;
        while (!signal.aborted && !ended) {
          try {
            const answer = await call(
              "getupdates",
              { get_updates_buf: cursor },
              signal,
              holdMs + POLL_MARGIN_MS,
            );
            const result = weixinResult(answer);
            if (result === "ended") return signInEnded();
            if (result === "refused") throw new ChannelError("platform_unavailable");
            const hold = Number(answer.longpolling_timeout_ms);
            if (hold > 0) holdMs = Math.min(Math.max(hold, 1000), 120_000);
            for (const message of Array.isArray(answer.msgs) ? answer.msgs : []) {
              if (signal.aborted) return;
              await receive(message);
            }
            if (signal.aborted) return;
            // Only after the whole batch: what a crash left out comes again, and messages already
            // taken are recognised by their id.
            const next = answer.get_updates_buf;
            if (typeof next === "string" && next && next !== cursor) {
              handlers.cursor(next);
              cursor = next;
            }
            if (reported !== "ok" && !ended) handlers.status({ connected: true });
            reported = "ok";
            backoff = 1000;
          } catch (error) {
            if (signal.aborted) return;
            const code = error instanceof ChannelError ? error.failure : "internal";
            if (reported !== code) handlers.status({ connected: false, failure: code });
            reported = code;
            await delay(backoff, undefined, { signal }).catch(() => {});
            backoff = Math.min(backoff * 2, 60_000);
          }
        }
      };

      // Also the check that the sign-in still holds, before anything is shown as connected.
      if (weixinResult(await call("msg/notifystart", {}, signal, START_TIMEOUT_MS)) === "ended")
        throw new ChannelError("session_expired");

      let polling: Promise<void> | undefined;
      const connection: ChannelConnection = {
        platform: "weixin",
        label: null,
        platformAccountId: botId,
        maxText: MAX_TEXT,
        capabilities: WEIXIN_CAPABILITIES,
        start() {
          if (!signal.aborted) polling ??= poll();
        },
        async send(chatId, message, sendSignal) {
          if (chatId !== userId) throw new ChannelError("unsupported");
          const name = (message.sender?.name ?? message.label)?.trim();
          const text = shown(message).trim();
          return sendText(name ? `【${name}】\n${text}` : text, sendSignal);
        },
        async edit() {
          throw new ChannelError("unsupported");
        },
        typing() {
          const current = context;
          if (!current || ended) return;
          void (async () => {
            if (!ticket || Date.now() - ticket.at > TYPING_TICKET_MS) {
              const config = await call(
                "getconfig",
                { ilink_user_id: userId, context_token: current },
                signal,
              );
              if (typeof config.typing_ticket !== "string" || !config.typing_ticket) return;
              ticket = { value: config.typing_ticket, at: Date.now() };
            }
            await call(
              "sendtyping",
              { ilink_user_id: userId, typing_ticket: ticket.value, status: 1 },
              signal,
            );
          })().catch(() => {
            // Only a hint; the reply itself follows.
          });
        },
        async close() {
          const first = !closing.signal.aborted;
          closing.abort();
          await polling;
          if (first && !ended)
            await call(
              "msg/notifystop",
              {},
              AbortSignal.timeout(STOP_TIMEOUT_MS),
              STOP_TIMEOUT_MS,
            ).catch(() => {
              // The platform notices by itself that nobody polls any more.
            });
        },
      };
      return connection;
    },
  };
}
