import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import { approvalFactText } from "@pibot/client-core";
import { createTranslator } from "@pibot/i18n";
import { ApprovalFactSchema, ApprovalSchema, CONVERSATION_PHONE } from "@pibot/protocol-base";
import { z } from "zod";
import {
  type ChannelConversationRecord,
  type ChannelPersonRecord,
  knownChannelName,
} from "../store/index.ts";
import {
  type ActionPress,
  type ChannelConnection,
  type InboundMessage,
  type OutboundMessage,
  wasRefused,
} from "./adapters/types.ts";
import { pendingApprovalIds } from "./approval-pending.ts";
import {
  offersRemember,
  RememberFields,
  rememberHint,
  rememberLabel,
} from "./approval-remember.ts";
import type { CardCodes, CodedCard } from "./card-codes.ts";
import type { ChannelKernelPort, ChannelLog, ChannelRepos } from "./context.ts";
import type { ChannelDirectory } from "./directory.ts";
import type { OutboundQueue } from "./outbound.ts";

// The protocol's own fact shape, so the desktop's wording rules see every field they read.
const Fact = ApprovalFactSchema;
const Text = z.object({ title: z.string(), lead: z.string().optional(), facts: z.array(Fact) });
/** Only what the card shows and how it may be answered; everything else stays in Pi Bot. */
const Approval = RememberFields.extend({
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
  plainSummary: ApprovalSchema.shape.plainSummary,
  afterUntrustedSource: ApprovalSchema.shape.afterUntrustedSource,
  preflightItems: ApprovalSchema.shape.preflightItems,
  status: z.string(),
});
type Approval = z.infer<typeof Approval>;
type Option = [keyof typeof CHOICES, string];
const Resolved = z.object({ id: z.string(), status: z.string() });
const CHOICES = { o: "once", r: "round", a: "always", d: "deny" } as const;
/** The kernel's mark on a card that offers "allow operating this phone in this conversation". */
const offersPhone = (approval: Approval) =>
  approval.risk !== "danger" &&
  !!approval.explanation?.some((step) => step.code === CONVERSATION_PHONE);
type ApprovalChoice = (typeof CHOICES)[keyof typeof CHOICES];
/** Platforms without buttons answer by number and code (spec §6a): a number never changes meaning. */
const NUMBERS: Record<number, keyof typeof CHOICES> = { 1: "o", 2: "r", 3: "a", 0: "d" };
/** Stored as the card's message id where codes answer it: only the platform knows the real one. */
const codedId = (card: Pick<CodedCard, "code">) => `code:${card.code}`;
type CardRecord = ReturnType<ChannelRepos["conversations"]["approvalCards"]>[number];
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
  /** Cards whose wider answer is the conversation (operating a phone) instead of the round. */
  private readonly phoneCards = new Set<string>();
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
      decision: ApprovalChoice | "conversation",
    ) => void,
    private readonly codes: CardCodes,
    /** False for a chat that may only receive what belongs to a message written there. */
    private readonly takesNotices: (accountId: string) => boolean,
    private readonly remindBeforeMs = DEFAULT_REMIND_BEFORE_MS,
  ) {}
  private t() {
    return this.language() === "zh" ? channelsZh : channelsEn;
  }
  /** Explicit targets, else the owner's most recently used private chat. */
  targets(): ChannelConversationRecord[] {
    const settings = this.repos.settings.notify();
    const owners = this.repos.conversations
      .ownerDms()
      .filter((chat) => this.takesNotices(chat.accountId));
    if (settings.targets.length) return owners.filter((c) => settings.targets.includes(c.id));
    return owners.slice(0, 1);
  }
  /**
   * The chats above, plus the chat the task was started from when that one takes no notices: its
   * own tasks are all it ever hears about.
   */
  private destinations(approval: Approval) {
    const targets = this.targets();
    const route = approval.runId ? this.repos.replyRoutes.resolve(approval.runId) : undefined;
    const origin =
      route && !this.takesNotices(route.accountId)
        ? this.repos.conversations.get(route.channelConversationId)
        : undefined;
    return origin?.status === "active" &&
      origin.personId === this.repos.people.owner(origin.accountId)?.id
      ? [...targets, origin]
      : targets;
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
    const local = this.localOnly(approval);
    const isPreflight = !!approval.preflightItems?.length;
    const allowRun = !!(
      !isPreflight &&
      approval.conversationId &&
      !local &&
      approval.explanation?.some((step) => step.code === "run_allowable")
    );
    const remember = !isPreflight && !local && this.mayRemember(approval);
    const { lines, shortened } = await this.lines(approval, remember);
    const markdown = lines.join("\n");
    this.open.set(approval.id, markdown);
    if (allowRun && offersPhone(approval)) this.phoneCards.add(approval.id);
    if (this.phoneCards.size > 200)
      this.phoneCards.delete(this.phoneCards.values().next().value as string);
    // Approvals pause after minutes; a long outage could otherwise grow this without bound.
    if (this.open.size > 200) this.open.delete(this.open.keys().next().value as string);
    for (const chat of this.destinations(approval)) {
      // Approval cards only ever go to the owner's private chats, never into an IM group.
      if (chat.kind !== "dm") continue;
      const connection = this.connection(chat.accountId);
      if (!connection) continue;
      const coded = !connection.capabilities.buttons;
      const message = this.card(approval, lines, local, allowRun, remember);
      try {
        await this.outbound.enqueue(this.lane(chat), this.signal, async () => {
          if (
            this.connection(chat.accountId) !== connection ||
            this.repos.people.owner(chat.accountId)?.id !== chat.personId ||
            Date.parse(approval.expiresAt) <= Date.now()
          )
            return;
          if (coded)
            return this.sendCoded(connection, chat, approval, lines, shortened, {
              local,
              allowRun,
              remember,
            });
          const id = await connection.send(chat.platformChatId, message, this.signal);
          if (this.connection(chat.accountId) !== connection) return;
          this.repos.conversations.addApprovalCard({
            approvalId: approval.id,
            channelConversationId: chat.id,
            platformMessageId: id,
            pibotConversationId: approval.conversationId ?? null,
            allowRun,
            canAnswer: !local,
            canRemember: remember,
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

  /**
   * A card without buttons. It is recorded before it is sent, so a card that arrived although the
   * send seemed to fail can still be answered. What does not fit completely is answered in Pi Bot:
   * nobody approves something they were not shown.
   */
  private async sendCoded(
    connection: ChannelConnection,
    chat: ChannelConversationRecord,
    approval: Approval,
    lines: string[],
    shortened: boolean,
    offered: { local: boolean; allowRun: boolean; remember: boolean },
  ) {
    const t = this.t();
    const title = this.title(approval);
    // Without buttons the text is shown as it is: the app's own stars around the heading go.
    const text = [(lines[0] ?? "").slice(2, -2), ...lines.slice(1)].join("\n");
    let markdown = "";
    let card: CodedCard | undefined;
    if (!offered.local && !shortened) {
      card = this.codes.issue({
        accountId: chat.accountId,
        chatId: chat.platformChatId,
        kind: "approval",
        title,
        ref: approval.id,
        expiresAt: Date.parse(approval.expiresAt),
      });
      if (card) {
        const numberOf = (key: string) =>
          Object.entries(NUMBERS).find(([, choice]) => choice === key)?.[0];
        markdown = [
          text,
          ...(approval.preflightItems?.length ? ["", this.preflightHint()] : []),
          "",
          ...this.options(approval, offered.allowRun, offered.remember).map(
            ([key, label]) => `${numberOf(key)}. ${label}`,
          ),
          "",
          this.codes.hint(card),
        ].join("\n");
        if (markdown.length > connection.maxText) {
          this.codes.close(card);
          card = undefined;
        }
      }
    }
    if (!card) {
      const where =
        t[offered.local ? "channels.im.approval.localOnly" : "channels.im.code.tooLong"];
      const room = connection.maxText - where.length - 4;
      markdown = `${text.length > room ? `${text.slice(0, room)}…` : text}\n\n${where}`;
    }
    this.repos.conversations.addApprovalCard({
      approvalId: approval.id,
      channelConversationId: chat.id,
      platformMessageId: card ? codedId(card) : `code:${approval.id}`,
      pibotConversationId: approval.conversationId ?? null,
      allowRun: offered.allowRun,
      canAnswer: !!card,
      canRemember: offered.remember,
    });
    try {
      await connection.send(
        chat.platformChatId,
        { markdown, card: { kind: "approval", title, status: card ? "pending" : "info" } },
        this.signal,
      );
    } catch (error) {
      if (wasRefused(error)) {
        this.repos.conversations.removeApprovalCard(approval.id, chat.id);
        if (card) this.codes.close(card);
      }
      throw error;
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
  /**
   * "Always allow" only where the kernel says the card can be remembered, exactly as on the
   * desktop. An authorized contact's run is never rememberable (the policy and the kernel's
   * answer both refuse); the reply route is checked as well so a card can never suggest it.
   */
  private mayRemember(approval: Approval) {
    if (!offersRemember(approval)) return false;
    const route = approval.runId ? this.repos.replyRoutes.resolve(approval.runId) : undefined;
    return !route || this.repos.people.get(route.personId)?.role === "owner";
  }
  private lane(chat: ChannelConversationRecord) {
    return `${chat.accountId}:${chat.platformChatId}`;
  }
  /** The card's text, the same for every platform; resolving keeps it above the status line. */
  private async lines(approval: Approval, remember: boolean) {
    let shortened = false;
    const fit = (value: string, limit: number) => {
      if (value.length > limit) shortened = true;
      return value.slice(0, limit);
    };
    const t = this.t();
    const lang = this.language();
    const factText = createTranslator(lang);
    const bot =
      (await this.directory.name({ kind: "bot", botId: approval.botId }, this.signal)) ?? "Pi";
    const text = approval.localized?.[lang] ?? {
      title: approval.title,
      facts: approval.facts,
    };
    const untrustedLine = approval.afterUntrustedSource
      ? [
          lang === "zh"
            ? `⚠️ 刚刚读取了来自 ${approval.afterUntrustedSource} 的外部内容，本次操作需逐次确认。`
            : `⚠️ External content from ${approval.afterUntrustedSource} was just read; this action requires confirmation.`,
        ]
      : [];
    // A phone card words its own step and reason; the generic labels do not fit them.
    const phone = approval.category === "phone_control";
    const summaryLines = approval.plainSummary
      ? [
          ...(approval.plainSummary.targetLabel
            ? [
                phone
                  ? `• ${fit(approval.plainSummary.targetLabel[lang], 300)}`
                  : `• ${lang === "zh" ? "目标" : "Target"}: ${fit(approval.plainSummary.targetLabel[lang], 200)}`,
              ]
            : []),
          ...(approval.plainSummary.dataExposure
            ? [
                phone
                  ? `• ${fit(approval.plainSummary.dataExposure[lang], 300)}`
                  : `• ${lang === "zh" ? "影响" : "Impact"}: ${fit(approval.plainSummary.dataExposure[lang], 240)}`,
              ]
            : []),
          // An ordinary phone step (a tap, opening an app) is neither: claiming it misleads.
          ...(phone && approval.risk !== "danger"
            ? []
            : [
                `• ${
                  lang === "zh"
                    ? approval.plainSummary.undoable
                      ? "可撤销"
                      : "不可直接撤销"
                    : approval.plainSummary.undoable
                      ? "Undoable"
                      : "Not directly undoable"
                }`,
              ]),
          ...(approval.plainSummary.denyImpact
            ? [
                `• ${lang === "zh" ? "拒绝后" : "If denied"}: ${fit(approval.plainSummary.denyImpact[lang], 200)}`,
              ]
            : []),
        ]
      : [];
    const preflightKind = (kind: "domain" | "folder" | "outside_program") => {
      if (kind === "domain") return lang === "zh" ? "网站" : "Site";
      if (kind === "folder") return lang === "zh" ? "文件夹" : "Folder";
      return lang === "zh" ? "外部工具" : "Program";
    };
    const preflightLines = approval.preflightItems?.length
      ? approval.preflightItems
          .slice(0, 12)
          .map(
            (item) =>
              `• [${preflightKind(item.kind)}] ${fit(item.target, 120)} — ${fit(item.why, 160)}`,
          )
      : [];
    const factLines = preflightLines.length
      ? preflightLines
      : text.facts.slice(0, 6).map((f) => `• ${fit(approvalFactText(f, factText), 300)}`);
    if ((approval.preflightItems?.length ?? 0) > 12) shortened = true;
    if (!preflightLines.length && text.facts.length > 6) shortened = true;
    const lines = [
      `**${t["channels.im.approval.title"].replace("{bot}", bot)}**`,
      text.title,
      // Where the conversation answer is offered, say what it covers instead of the card's own lead.
      ...(offersPhone(approval) && !this.localOnly(approval)
        ? [
            `${factText("approval.phoneConversationHint")}${lang === "zh" ? "" : " "}${factText("approval.phoneConversationTakeBackElsewhere")}`,
          ]
        : text.lead
          ? [text.lead]
          : []),
      ...untrustedLine,
      ...summaryLines,
      // The desktop card's words for each fact: warning codes become plain text, unknown ones a
      // generic phrase, never the raw code.
      ...factLines,
      ...(remember ? ["", rememberHint(approval, lang)] : []),
    ];
    return { lines, shortened };
  }
  private title(approval: Approval) {
    return approval.localized?.[this.language()]?.title ?? approval.title;
  }
  private preflightHint() {
    return this.language() === "zh"
      ? "如需按项勾选，请在电脑端 Pi Bot 中打开。"
      : "Open on computer in Pi Bot to pick individual items.";
  }
  private options(approval: Approval, allowRun: boolean, remember: boolean): Option[] {
    const t = this.t();
    if (approval.preflightItems?.length)
      return [
        ["o", this.language() === "zh" ? "全部允许" : "Allow all"],
        ["d", t["channels.im.approval.deny"]],
      ];
    const round = offersPhone(approval)
      ? "channels.im.approval.phoneConversation"
      : "channels.im.approval.round";
    return [
      ["o", t["channels.im.approval.once"]],
      ...(allowRun ? [["r", t[round]] satisfies Option] : []),
      ...(remember ? [["a", rememberLabel(approval, this.language())] satisfies Option] : []),
      ["d", t["channels.im.approval.deny"]],
    ];
  }
  private card(
    approval: Approval,
    lines: string[],
    local: boolean,
    allowRun: boolean,
    remember: boolean,
  ): OutboundMessage {
    const t = this.t();
    const lang = this.language();
    const title = this.title(approval);
    if (local)
      return {
        markdown: [...lines, "", t["channels.im.approval.localOnly"]].join("\n"),
        card: { kind: "approval", title, status: "info" },
      };
    if (approval.preflightItems?.length) {
      const allowAllLabel = lang === "zh" ? "全部允许" : "Allow all";
      const openComputerLabel = lang === "zh" ? "在电脑上打开" : "Open on computer";
      return {
        markdown: [...lines, "", this.preflightHint()].join("\n"),
        card: { kind: "approval", title, status: "pending" },
        buttons: [
          [
            { label: allowAllLabel, data: `a:${approval.id}:o` },
            { label: openComputerLabel, data: `a:${approval.id}:l` },
          ],
          [{ label: t["channels.im.approval.deny"], data: `a:${approval.id}:d` }],
        ],
      };
    }
    const options = this.options(approval, allowRun, remember);
    const allow = options.filter(([key]) => key !== "d");
    return {
      markdown: lines.join("\n"),
      card: { kind: "approval", title, status: "pending" },
      buttons: [
        // Two per row keep long labels (the remembered scope's button) readable on phones.
        ...[0, 2].map((i) =>
          allow.slice(i, i + 2).map(([key, label]) => ({ label, data: `a:${approval.id}:${key}` })),
        ),
        [{ label: t["channels.im.approval.deny"], data: `a:${approval.id}:d` }],
      ].filter((row) => row.length),
    };
  }

  /** The card behind a press or reply, only for the owner in that private chat on that card. */
  private ownerCard(
    accountId: string,
    approvalId: string,
    sender: ChannelPersonRecord | undefined,
    chat: { kind: "dm" | "group"; id: string; messageId: string },
  ): CardRecord | undefined {
    if (chat.kind !== "dm" || sender?.role !== "owner") return undefined;
    return this.repos.conversations
      .approvalCards(approvalId)
      .find(
        (c) =>
          c.conversation.accountId === accountId &&
          c.conversation.kind === "dm" &&
          c.conversation.status === "active" &&
          c.conversation.personId === sender.id &&
          c.conversation.platformChatId === chat.id &&
          c.messageId === chat.messageId,
      );
  }

  /**
   * Answers with what the desktop card sends for the same choice. The text to show when it could
   * not: gone, or paused (a paused card resumes only on a one-time answer, as on the desktop).
   */
  private async answer(
    accountId: string,
    id: string,
    card: CardRecord,
    choice: ApprovalChoice,
  ): Promise<"channels.im.approval.expired" | "channels.im.approval.oneTimeOnly" | undefined> {
    const conversationId = card.pibotConversationId;
    if (
      !card.canAnswer ||
      (choice === "round" && (!card.allowRun || !conversationId)) ||
      (choice === "always" && !card.canRemember)
    )
      return "channels.im.approval.expired";
    this.answeredHere.set(id, this.platformName(accountId));
    const phone = this.phoneCards.has(id);
    const owner = this.repos.people.owner(accountId);
    try {
      await this.kernel.dispatch(
        "approvals.resolve",
        {
          id,
          decision: choice === "deny" ? "deny" : "allow",
          // The desktop's "Always allow": remember this card's own scope, nothing wider.
          remember: choice === "always",
          ...(conversationId ? { conversationId } : {}),
          ...(choice === "round" ? (phone ? { allowConversation: true } : { allowRun: true }) : {}),
        },
        {
          deviceId: `channel:${accountId}`,
          signal: this.signal,
          channelPlatform: this.repos.accounts.get(accountId)?.platform,
          channelLabel: owner
            ? knownChannelName(owner.platformUserId, owner.displayName)
            : undefined,
        },
      );
      this.answered(accountId, id, choice === "round" && phone ? "conversation" : choice);
      return undefined;
    } catch (error) {
      // Already answered elsewhere, paused or gone: the card is refreshed by `approval.resolved`.
      this.answeredHere.delete(id);
      return choice !== "once" &&
        choice !== "deny" &&
        error instanceof Error &&
        error.message.includes("one-time user decision")
        ? "channels.im.approval.oneTimeOnly"
        : "channels.im.approval.expired";
    }
  }

  /** Returns true when the press was an approval button (answered or refused). */
  async press(accountId: string, press: ActionPress): Promise<boolean> {
    const match = /^a:([0-9a-f-]{36}):([oradl])$/.exec(press.data);
    if (!match) return false;
    const [, id = "", key = "o"] = match;
    const t = this.t();
    const card = this.ownerCard(accountId, id, this.repos.people.find(accountId, press.sender.id), {
      kind: press.chatKind,
      id: press.chatId,
      messageId: press.messageId,
    });
    if (!card) {
      await press.ack(t["channels.im.approval.ownerOnly"]);
      return true;
    }
    if (key === "l") {
      await press.ack(
        this.language() === "zh"
          ? "请在电脑端 Pi Bot 中打开此审批卡片，按项勾选需要允许的内容。"
          : "Open this approval card in Pi Bot on your computer to pick individual items.",
      );
      return true;
    }
    const refused = await this.answer(accountId, id, card, CHOICES[key as keyof typeof CHOICES]);
    await press.ack(refused ? t[refused] : undefined);
    return true;
  }

  /**
   * "1 K7" from the owner in the private chat that got the card. The code is used up before the
   * decision is sent, so a repeated message can never answer twice.
   */
  async answerByCode(
    accountId: string,
    person: ChannelPersonRecord,
    m: InboundMessage,
    coded: CodedCard,
    number: number,
  ): Promise<string> {
    const t = this.t();
    if (person.role !== "owner") return t["channels.im.approval.ownerOnly"];
    const card = this.ownerCard(accountId, coded.ref, person, {
      kind: m.chatKind,
      id: m.chatId,
      messageId: codedId(coded),
    });
    if (!card?.canAnswer) return t["channels.im.code.unknown"].replace("{code}", coded.code);
    const key = NUMBERS[number];
    if (!key || (key === "r" && !card.allowRun) || (key === "a" && !card.canRemember))
      return t["channels.im.code.notOffered"].replace("{code}", coded.code);
    this.codes.close(coded);
    const choice = key === "r" && this.phoneCards.has(coded.ref) ? "conversation" : CHOICES[key];
    const refused = await this.answer(accountId, coded.ref, card, CHOICES[key]);
    return refused
      ? t["channels.im.code.failed"]
      : t[`channels.im.code.done.${choice}`].replace("{title}", () => coded.title);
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
    this.phoneCards.delete(id);
    this.codes.closeRef("approval", id);
    const line = place
      ? t["channels.im.approval.resolved"].replace("{place}", place).replace("{decision}", decision)
      : t["channels.im.approval.done"].replace("{decision}", decision);
    for (const card of this.repos.conversations.approvalCards(id)) {
      const connection = this.connection(card.conversation.accountId);
      // Removing the buttons is what matters; the original text stays above the status line.
      // Without buttons the code is closed already, and nothing more is sent.
      if (!connection?.capabilities.buttons) continue;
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

  /**
   * After a restart the kernel expires the approvals no run waits on any more without an
   * `approval.resolved` event. When an account connects, its cards for approvals the kernel no
   * longer has pending lose their buttons and say they expired, as resolved cards do; a platform
   * that cannot edit gets nothing extra. Cards sent after the sweep began are left alone.
   */
  async sweep(accountId: string) {
    const startedAt = new Date().toISOString();
    const cards = this.repos.conversations
      .approvalCardsForAccount(accountId)
      .filter(
        (card) =>
          card.createdAt < startedAt &&
          !this.open.has(card.approvalId) &&
          !this.posting.has(card.approvalId),
      );
    if (!cards.length) return;
    let pending: Set<string> | undefined;
    try {
      pending = await pendingApprovalIds(this.kernel, accountId, this.signal);
    } catch {
      // The kernel loopback may not answer yet; the next connect sweeps again.
      this.log.warn({ module: "channels.approvals", code: "sweep_unavailable" });
      return;
    }
    if (!pending) return;
    const line = this.t()["channels.im.approval.expired"];
    for (const card of cards) {
      if (pending.has(card.approvalId) || this.open.has(card.approvalId)) continue;
      const connection = this.connection(accountId);
      // Disconnected again: keep the record so the next connect edits it.
      if (!connection) return;
      if (!connection.capabilities.buttons) {
        this.repos.conversations.removeApprovalCard(card.approvalId, card.conversation.id);
        continue;
      }
      await this.outbound
        .enqueue(this.lane(card.conversation), this.signal, async () => {
          if (this.connection(accountId) !== connection) return;
          await connection.edit(
            card.conversation.platformChatId,
            card.messageId,
            { markdown: line, buttons: [], card: { kind: "approval", status: "resolved" } },
            this.signal,
          );
        })
        .catch(() => {
          // Too old or not editable on this platform: nothing extra is sent.
        });
      this.repos.conversations.removeApprovalCard(card.approvalId, card.conversation.id);
    }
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
          const { accountId, platformChatId } = card.conversation;
          if (connection.capabilities.buttons) {
            await connection.send(
              platformChatId,
              { markdown: text, replyTo: card.messageId },
              this.signal,
            );
            return;
          }
          // No platform id to quote here: the reminder names the card's code itself.
          const coded = this.codes.live("approval", accountId, platformChatId, approval.id);
          const how = coded ? this.codes.hint(coded) : this.t()["channels.im.approval.localOnly"];
          await connection.send(platformChatId, { markdown: `${text}\n${how}` }, this.signal);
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
