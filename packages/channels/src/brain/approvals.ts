import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import { ApprovalSchema } from "@pibot/protocol-base";
import { z } from "zod";
import type { ChannelConversationRecord } from "../store/index.ts";
import type { ActionPress, ChannelConnection, OutboundMessage } from "./adapters/types.ts";
import type { ChannelKernelPort, ChannelLog, ChannelRepos } from "./context.ts";
import type { ChannelDirectory } from "./directory.ts";
import type { OutboundQueue } from "./outbound.ts";

const Fact = z.object({ kind: z.string(), value: z.string() });
const Text = z.object({ title: z.string(), lead: z.string().optional(), facts: z.array(Fact) });
/** Only what the card shows and how it may be answered; everything else stays in Pi Bot. */
const Approval = z.object({
  id: z.string(),
  botId: z.string(),
  conversationId: z.string().nullable().optional(),
  title: z.string(),
  facts: z.array(Fact),
  explanation: ApprovalSchema.shape.explanation,
  localized: z.object({ zh: Text, en: Text }).optional(),
  expiresAt: z.string(),
  computer: z.unknown().optional(),
  login: z.unknown().optional(),
  draft: z.unknown().optional(),
  connectorConsent: z.unknown().optional(),
  modelOptions: z.array(z.unknown()).optional(),
  secretUses: z.array(z.unknown()).optional(),
  rememberOnly: z.string().optional(),
  pibotConfirmation: z.literal(true).optional(),
  status: z.string(),
});
type Approval = z.infer<typeof Approval>;
const Resolved = z.object({ id: z.string(), status: z.string() });
const CHOICES = { o: "once", r: "round", d: "deny" } as const;
type ApprovalChoice = (typeof CHOICES)[keyof typeof CHOICES];
/** Remind this long before the approval pauses (approvals pause after 10 minutes). */
const DEFAULT_REMIND_BEFORE_MS = 2 * 60 * 1000;

/**
 * Approval cards in the owner's private chats (spec §6a). Only the owner, in a private chat, can
 * answer; steps that need this computer (keys, unlocking, taking over the browser, reviewing a
 * draft, choosing a model) are announced with "open in Pi Bot" instead of buttons.
 */
export class ApprovalCards {
  private readonly reminders = new Map<string, ReturnType<typeof setTimeout>>();
  /** Each approval gets at most one approaching-pause reminder, even on duplicate events. */
  private readonly remindedIds = new Set<string>();
  /** Where an approval was answered from, for the other cards' "handled on …" line. */
  private readonly answeredHere = new Map<string, string>();
  /** Card text for editing in this process. The button's scope is stored with the delivery. */
  private readonly open = new Map<string, string>();
  private readonly posting = new Map<string, Promise<void>>();
  constructor(
    private readonly repos: ChannelRepos,
    private readonly kernel: ChannelKernelPort,
    private readonly directory: ChannelDirectory,
    private readonly connection: (accountId: string) => ChannelConnection | undefined,
    private readonly outbound: OutboundQueue,
    private readonly platformName: (accountId: string) => string,
    private readonly language: () => "zh" | "en",
    private readonly log: ChannelLog,
    private readonly signal: AbortSignal,
    /** The decision itself is audited by the kernel; this records that it came from IM. */
    private readonly answered: (
      accountId: string,
      approvalId: string,
      decision: ApprovalChoice,
    ) => void,
    private readonly remindBeforeMs = DEFAULT_REMIND_BEFORE_MS,
  ) {}
  private t() {
    return this.language() === "zh" ? channelsZh : channelsEn;
  }
  /** Explicit targets, else the owner's most recently used private chat. */
  targets(): ChannelConversationRecord[] {
    const settings = this.repos.settings.notify();
    const owners = this.repos.conversations.ownerDms();
    if (settings.targets.length) return owners.filter((c) => settings.targets.includes(c.id));
    return owners.slice(0, 1);
  }

  async requested(payload: unknown) {
    const settings = this.repos.settings.notify();
    if (!settings.approvals || !settings.events.approval) return;
    const parsed = Approval.safeParse(payload);
    if (!parsed.success || parsed.data.status !== "pending") return;
    const approval = parsed.data;
    if (this.posting.has(approval.id) || this.open.has(approval.id)) return;
    const posting = this.post(approval);
    this.posting.set(approval.id, posting);
    try {
      await posting;
    } catch {
      this.log.warn({ module: "channels.approvals", code: "internal" });
    } finally {
      this.posting.delete(approval.id);
    }
  }

  private async post(approval: Approval) {
    const allowRun = !!(
      approval.conversationId &&
      !this.localOnly(approval) &&
      approval.explanation?.some((step) => step.code === "run_allowable")
    );
    const message = await this.card(approval, allowRun);
    this.open.set(approval.id, message.markdown);
    // Approvals pause after minutes; a long outage could otherwise grow this without bound.
    if (this.open.size > 200) this.open.delete(this.open.keys().next().value as string);
    for (const chat of this.targets()) {
      // Approval cards only ever go to the owner's private chats, never into an IM group.
      if (chat.kind !== "dm") continue;
      const connection = this.connection(chat.accountId);
      if (!connection) continue;
      try {
        await this.outbound.enqueue(this.lane(chat), this.signal, async () => {
          if (
            this.connection(chat.accountId) !== connection ||
            this.repos.people.owner(chat.accountId)?.id !== chat.personId ||
            Date.parse(approval.expiresAt) <= Date.now()
          )
            return;
          const id = await connection.send(chat.platformChatId, message, this.signal);
          if (this.connection(chat.accountId) !== connection) return;
          this.repos.conversations.addApprovalCard({
            approvalId: approval.id,
            channelConversationId: chat.id,
            platformMessageId: id,
            pibotConversationId: approval.conversationId ?? null,
            allowRun,
            canAnswer: !this.localOnly(approval),
          });
        });
      } catch (error) {
        this.log.warn({
          module: "channels.approvals",
          code: (error as { failure?: string }).failure ?? "internal",
        });
      }
    }
    const remindIn = Date.parse(approval.expiresAt) - Date.now() - this.remindBeforeMs;
    if (remindIn > 0 && !this.reminders.has(approval.id) && !this.remindedIds.has(approval.id)) {
      const timer = setTimeout(() => void this.remind(approval), remindIn);
      timer.unref?.();
      this.reminders.set(approval.id, timer);
    }
  }

  private localOnly(approval: Approval) {
    return !!(
      approval.computer ||
      approval.login ||
      approval.draft ||
      approval.connectorConsent ||
      approval.modelOptions?.length ||
      approval.secretUses?.length ||
      approval.rememberOnly ||
      approval.pibotConfirmation
    );
  }
  private lane(chat: ChannelConversationRecord) {
    return `${chat.accountId}:${chat.platformChatId}`;
  }
  private async card(approval: Approval, allowRun: boolean): Promise<OutboundMessage> {
    const t = this.t();
    const bot =
      (await this.directory.name({ kind: "bot", botId: approval.botId }, this.signal)) ?? "Pi";
    const text = approval.localized?.[this.language()] ?? {
      title: approval.title,
      facts: approval.facts,
    };
    const lines = [
      `**${t["channels.im.approval.title"].replace("{bot}", bot)}**`,
      text.title,
      ...(text.lead ? [text.lead] : []),
      ...text.facts.slice(0, 6).map((f) => `• ${f.value.slice(0, 300)}`),
    ];
    if (this.localOnly(approval))
      return {
        markdown: [...lines, "", t["channels.im.approval.localOnly"]].join("\n"),
        card: { kind: "approval", title: text.title, status: "info" },
      };
    return {
      markdown: lines.join("\n"),
      card: { kind: "approval", title: text.title, status: "pending" },
      buttons: [
        [
          { label: t["channels.im.approval.once"], data: `a:${approval.id}:o` },
          ...(allowRun
            ? [{ label: t["channels.im.approval.round"], data: `a:${approval.id}:r` }]
            : []),
        ],
        [{ label: t["channels.im.approval.deny"], data: `a:${approval.id}:d` }],
      ],
    };
  }

  /** Returns true when the press was an approval button (answered or refused). */
  async press(accountId: string, press: ActionPress): Promise<boolean> {
    const match = /^a:([0-9a-f-]{36}):([ord])$/.exec(press.data);
    if (!match) return false;
    const [, id = "", key = "o"] = match;
    const t = this.t();
    const owner = this.repos.people.find(accountId, press.sender.id);
    const card = this.repos.conversations
      .approvalCards(id)
      .find(
        (c) =>
          c.conversation.accountId === accountId &&
          c.conversation.kind === "dm" &&
          c.conversation.status === "active" &&
          c.conversation.personId === owner?.id &&
          c.conversation.platformChatId === press.chatId &&
          c.messageId === press.messageId,
      );
    if (press.chatKind !== "dm" || owner?.role !== "owner" || !card) {
      await press.ack(t["channels.im.approval.ownerOnly"]);
      return true;
    }
    const choice = CHOICES[key as keyof typeof CHOICES];
    const conversationId = card.pibotConversationId;
    if (!card.canAnswer || (choice === "round" && (!card.allowRun || !conversationId))) {
      await press.ack(t["channels.im.approval.expired"]);
      return true;
    }
    this.answeredHere.set(id, this.platformName(accountId));
    try {
      await this.kernel.dispatch(
        "approvals.resolve",
        {
          id,
          decision: choice === "deny" ? "deny" : "allow",
          remember: false,
          ...(conversationId ? { conversationId } : {}),
          ...(choice === "round" ? { allowRun: true } : {}),
        },
        { deviceId: `channel:${accountId}`, signal: this.signal },
      );
      this.answered(accountId, id, choice);
      await press.ack();
    } catch {
      // Already answered elsewhere, paused or gone: the card is refreshed by `approval.resolved`.
      this.answeredHere.delete(id);
      await press.ack(t["channels.im.approval.expired"]);
    }
    return true;
  }
  async resolved(payload: unknown) {
    const parsed = Resolved.safeParse(payload);
    if (!parsed.success) return;
    const { id, status } = parsed.data;
    // A decision can arrive while the platform is still issuing the card's message ID.
    await this.posting.get(id)?.catch(() => undefined);
    clearTimeout(this.reminders.get(id));
    this.reminders.delete(id);
    const t = this.t();
    const decision =
      status === "allowed"
        ? t["channels.im.decision.allow"]
        : status === "denied"
          ? t["channels.im.decision.deny"]
          : t["channels.im.decision.expired"];
    const place = this.answeredHere.get(id);
    this.answeredHere.delete(id);
    const original = this.open.get(id);
    this.open.delete(id);
    const line = place
      ? t["channels.im.approval.resolved"].replace("{place}", place).replace("{decision}", decision)
      : t["channels.im.approval.done"].replace("{decision}", decision);
    for (const card of this.repos.conversations.approvalCards(id)) {
      const connection = this.connection(card.conversation.accountId);
      // Removing the buttons is what matters; the original text stays above the status line.
      if (!connection) continue;
      await this.outbound
        .enqueue(this.lane(card.conversation), this.signal, async () => {
          if (
            this.connection(card.conversation.accountId) !== connection ||
            this.repos.people.owner(card.conversation.accountId)?.id !== card.conversation.personId
          )
            return;
          await connection.edit(
            card.conversation.platformChatId,
            card.messageId,
            {
              markdown: original ? `${original}\n\n${line}` : line,
              buttons: [],
              card: { kind: "approval", status: "resolved" },
            },
            this.signal,
          );
        })
        .catch(() => {
          // The card may be too old to edit; the decision itself is already recorded.
        });
    }
    this.repos.conversations.removeApprovalCards(id);
  }

  private async remind(approval: Approval) {
    this.reminders.delete(approval.id);
    if (this.remindedIds.has(approval.id)) return;
    this.remindedIds.add(approval.id);
    if (this.remindedIds.size > 500)
      this.remindedIds.delete(this.remindedIds.values().next().value as string);
    const cards = this.repos.conversations
      .approvalCards(approval.id)
      .filter((c) => c.conversation.kind === "dm");
    if (!cards.length) return;
    const bot =
      (await this.directory.name({ kind: "bot", botId: approval.botId }, this.signal)) ?? "Pi";
    const text = this.t()["channels.im.approval.reminder"].replace("{bot}", bot);
    for (const card of cards) {
      const connection = this.connection(card.conversation.accountId);
      if (!connection) continue;
      await this.outbound
        .enqueue(this.lane(card.conversation), this.signal, async () => {
          if (
            this.connection(card.conversation.accountId) !== connection ||
            this.repos.people.owner(card.conversation.accountId)?.id !== card.conversation.personId
          )
            return;
          await connection.send(
            card.conversation.platformChatId,
            { markdown: text, replyTo: card.messageId },
            this.signal,
          );
        })
        .catch(() => {
          // A reminder is a courtesy; the card above still works.
        });
    }
  }
  dispose() {
    for (const timer of this.reminders.values()) clearTimeout(timer);
    this.reminders.clear();
    this.remindedIds.clear();
  }
}
