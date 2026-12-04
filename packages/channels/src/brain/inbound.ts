import type { ChannelTarget } from "@pibot/channels-contract";
import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import type { ChannelAccountRecord, ChannelPersonRecord } from "../store/index.ts";
import type { ChannelConnection, InboundMessage } from "./adapters/types.ts";
import type { ChannelChatPort, ChannelLog, ChannelRepos } from "./context.ts";
import type { ReplyDelivery, ReplyRoute } from "./delivery.ts";
import type { ChannelDirectory } from "./directory.ts";
import type { OutboundQueue } from "./outbound.ts";
import { route, sameTarget } from "./router.ts";

/** RpcError codes the person can act on; anything else is "try again". */
const INTERACTIVE_CLOSED = -32001;

/**
 * One message from a messaging app: who sent it, may they, where does it go (program rules,
 * never the model), and hand it to the same admission as a message typed in Pi Bot.
 */
export class InboundHandler {
  constructor(
    private readonly repos: ChannelRepos,
    private readonly directory: ChannelDirectory,
    private readonly chat: ChannelChatPort,
    private readonly delivery: ReplyDelivery,
    private readonly outbound: OutboundQueue,
    private readonly connection: (accountId: string) => ChannelConnection | undefined,
    private readonly changed: () => void,
    private readonly log: ChannelLog,
    private readonly signal: AbortSignal,
  ) {}
  private t() {
    return this.chat.language() === "zh" ? channelsZh : channelsEn;
  }
  private reply(account: ChannelAccountRecord, m: InboundMessage, markdown: string) {
    const conn = this.connection(account.id);
    if (!conn) return;
    void this.outbound
      .enqueue(`${account.id}:${m.chatId}`, this.signal, () =>
        conn.send(
          m.chatId,
          {
            markdown,
            ...(m.topic ? { topic: m.topic } : {}),
            ...(m.chatKind === "group" ? { replyTo: m.messageId } : {}),
          },
          this.signal,
        ),
      )
      .catch((error: { failure?: string }) =>
        this.log.warn({ module: "channels.inbound", code: error?.failure ?? "internal" }),
      );
  }

  async handle(account: ChannelAccountRecord, m: InboundMessage) {
    // Never answer other bots: two assistants in one group would talk forever.
    if (m.sender.isBot) return;
    if (m.chatKind === "group" && !m.addressed) return;
    const person = this.repos.people.find(account.id, m.sender.id);
    if (!person) return this.stranger(account, m);
    const conversation = this.repos.conversations.ensure({
      accountId: account.id,
      platformChatId: m.chatId,
      kind: m.chatKind,
      title: m.chatTitle,
      personId: m.chatKind === "dm" ? person.id : null,
    });
    if (conversation.status === "blocked") return;
    if (
      !this.repos.conversations.recordMessage(conversation.id, m.messageId, {
        direction: "in",
        pibotConversationId: null,
        runId: null,
        target: null,
      })
    )
      return;
    const t = this.t();
    if (conversation.kind === "group" && conversation.status === "pending")
      return this.reply(account, m, t["channels.im.groupPending"]);
    if (m.command && ["start", "help"].includes(m.command.name) && !m.command.args)
      return this.reply(account, m, t["channels.im.hello"]);

    const directory = await this.directory.forPerson(person, this.signal);
    const quoted = m.replyTo
      ? (this.repos.conversations.message(conversation.id, m.replyTo)?.target ?? null)
      : null;
    const decided = route({
      text: m.text,
      ...(m.command ? { command: m.command } : {}),
      quoted,
      topic: this.repos.conversations.topicTarget(conversation.id, m.topic),
      fallback: conversation.target,
      directory,
    });
    if (decided.kind === "not_found")
      return this.reply(account, m, t["channels.im.notFound"].replace("{name}", decided.name));
    if (decided.kind === "choose") {
      // Interactive picker cards arrive with candidate menus; a numbered list works everywhere.
      const list = decided.options.map((o, i) => `${i + 1}. ${o.name}`).join("\n");
      return this.reply(
        account,
        m,
        `${t["channels.im.ambiguous"].replace("{name}", decided.name)}\n${list}`,
      );
    }
    const target = decided.target;
    const name = (await this.directory.name(target, this.signal)) ?? "Pi";
    if (!this.allowed(person, target, directory.pi.target))
      return this.reply(account, m, t["channels.im.notAllowed"].replace("{name}", name));
    if (!decided.text) return this.reply(account, m, t["channels.im.hello"]);
    await this.send(
      account,
      m,
      person,
      conversation.id,
      conversation.kind,
      target,
      decided.text,
      name,
      directory.pi.target,
    );
  }

  private allowed(person: ChannelPersonRecord, target: ChannelTarget, pi: ChannelTarget) {
    return (
      person.allowed === null ||
      sameTarget(target, pi) ||
      person.allowed.some((a) => sameTarget(a, target))
    );
  }

  private async send(
    account: ChannelAccountRecord,
    m: InboundMessage,
    person: ChannelPersonRecord,
    channelConversationId: string,
    kind: "dm" | "group",
    target: ChannelTarget,
    text: string,
    name: string,
    pi: ChannelTarget,
  ) {
    const display = {
      inputOrigin: "channel" as const,
      channel: {
        platform: account.platform,
        role: person.role,
        ...(person.role === "authorized" ? { senderName: person.displayName } : {}),
      },
    };
    const routeBack: ReplyRoute = {
      accountId: account.id,
      channelConversationId,
      chatId: m.chatId,
      topic: m.topic,
      ...(kind === "group" ? { replyTo: m.messageId } : {}),
    };
    // Pi in its own private chat speaks unlabelled; everyone else says who is talking.
    const label = (botId: string) =>
      kind === "dm" && sameTarget(target, pi) && sameTarget({ kind: "bot", botId }, pi)
        ? undefined
        : (this.directory.botName(botId) ?? name);
    this.connection(account.id)?.typing?.(m.chatId, m.topic);
    try {
      if (target.kind === "group") {
        const result = await this.chat.toGroup({ groupId: target.groupId, text, display });
        const conversationId = result.conversationId;
        if (conversationId) {
          this.repos.conversations.setThread(
            channelConversationId,
            m.topic,
            target,
            conversationId,
            person.id,
          );
          this.delivery.watchGroup(
            conversationId,
            { ...routeBack, pibotConversationId: conversationId },
            target,
            label,
          );
        }
        return;
      }
      const existing = this.repos.conversations.thread(channelConversationId, m.topic, target);
      // The owner's private chat follows the Bot's current topic, like the desktop; anyone else,
      // and every platform topic, keeps a conversation of its own.
      const own = person.role === "owner" && kind === "dm" && !m.topic;
      const result = await this.chat.toBot({
        botId: target.botId,
        text,
        display,
        ...(own ? {} : existing ? { topicId: existing } : { newTopic: true }),
      });
      if (result.conversationId)
        this.repos.conversations.setThread(
          channelConversationId,
          m.topic,
          target,
          result.conversationId,
          person.id,
        );
      const replyRoute: ReplyRoute = {
        ...routeBack,
        ...(result.conversationId ? { pibotConversationId: result.conversationId } : {}),
      };
      this.delivery.trackRun(result.runId, replyRoute, target, label);
      // If Pi dispatches work via send_to_bot / send_to_group, deliver the receiver's reply here.
      if (sameTarget(target, pi) && result.assistantMessageId)
        this.delivery.trackPiMessage(result.assistantMessageId, replyRoute);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const t = this.t();
      this.log.warn({
        module: "channels.inbound",
        code: typeof code === "number" ? code : "internal",
      });
      this.reply(
        account,
        m,
        code === INTERACTIVE_CLOSED
          ? t["channels.im.offline"]
          : t["channels.im.failed"].replace("{name}", name),
      );
    }
  }

  /** Someone not paired yet: in a private chat they get a code the owner confirms on the computer. */
  private stranger(account: ChannelAccountRecord, m: InboundMessage) {
    const t = this.t();
    if (m.chatKind !== "dm") return this.reply(account, m, t["channels.im.needsOwner"]);
    const request = this.repos.people.requestPairing({
      accountId: account.id,
      platformUserId: m.sender.id,
      platformChatId: m.chatId,
      displayName: m.sender.name,
    });
    if (request === "full") return this.reply(account, m, t["channels.im.needsOwner"]);
    if (request.created) this.changed();
    const text =
      request.request.role === "owner" ? t["channels.im.pairingOwner"] : t["channels.im.pairing"];
    this.reply(account, m, text.replace("{code}", request.request.code));
  }
}
