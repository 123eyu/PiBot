import type { ChannelTarget } from "@pibot/channels-contract";
import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import type { ChannelAccountRecord, ChannelPersonRecord } from "../store/index.ts";
import type { ChannelConnection, InboundMessage } from "./adapters/types.ts";
import type { ChannelChatPort, ChannelLog, ChannelRepos } from "./context.ts";
import type { ReplyDelivery } from "./delivery.ts";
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
    // A run admitted during reconnect must not adopt the identity of the replacement bot.
    const platformAccountId =
      this.connection(account.id)?.platformAccountId ??
      this.repos.accounts.get(account.id)?.platformAccountId ??
      null;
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
      topic:
        person.role === "authorized"
          ? this.repos.replyRoutes.guestTarget({
              channelConversationId: conversation.id,
              personId: person.id,
              topic: m.topic,
            })
          : this.repos.conversations.topicTarget(conversation.id, m.topic),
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
      platformAccountId,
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
    platformAccountId: string | null,
  ) {
    const display = {
      inputOrigin: "channel" as const,
      channel: {
        platform: account.platform,
        role: person.role,
        ...(person.role === "authorized" ? { senderName: person.displayName } : {}),
      },
    };
    const scope = {
      channelConversationId,
      personId: person.id,
      topic: m.topic,
    };
    this.connection(account.id)?.typing?.(m.chatId, m.topic);
    try {
      const authorized = person.role === "authorized";
      const own = person.role === "owner" && kind === "dm" && !m.topic;
      const existing =
        !authorized &&
        !own &&
        this.repos.conversations.thread(channelConversationId, m.topic, target);
      const result =
        target.kind === "group"
          ? await this.chat.toGroup({
              groupId: target.groupId,
              text,
              display,
              ...(authorized ? { guest: scope } : {}),
            })
          : await this.chat.toBot({
              botId: target.botId,
              text,
              display,
              ...(authorized
                ? { guest: scope }
                : own
                  ? {}
                  : existing
                    ? { topicId: existing }
                    : { newTopic: true }),
            });
      if (!authorized && result.conversationId)
        this.repos.conversations.setThread(
          channelConversationId,
          m.topic,
          target,
          result.conversationId,
          person.id,
        );
      this.delivery.trackRequest(result.userMessageId, result.runId, {
        ...scope,
        platformMessageId: m.messageId,
        platformAccountId,
        target,
        ...(kind === "dm" && target.kind === "bot" && sameTarget(target, pi)
          ? { unlabelledBotId: target.botId }
          : {}),
      });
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
    if (!this.repos.people.claimPairingReply(account.id, m.sender.id)) return;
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
