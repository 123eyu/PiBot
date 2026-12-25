import { randomInt } from "node:crypto";
import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import type { ChannelAccountRecord, ChannelPersonRecord } from "../store/index.ts";
import type { ChannelConnection, InboundMessage } from "./adapters/types.ts";
import type { ChannelLog } from "./context.ts";
import type { OutboundQueue } from "./outbound.ts";

/** No 0/O/1/I, as in pairing codes. */
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";
/** A used code stays unavailable this long: a late or repeated message may still carry it. */
const KEEP_CLOSED_MS = 24 * 60 * 60 * 1000;
/** A number on its own soon after a card closed was most likely meant for that card. */
const RECENT_MS = 10 * 60 * 1000;

export type CodedCardKind = "approval" | "question" | "picker";
export interface CodedCard {
  accountId: string;
  chatId: string;
  code: string;
  kind: CodedCardKind;
  /** What the card is about, in the words it showed. */
  title: string;
  /** The approval id, question token or picker token. */
  ref: string;
  expiresAt: number;
  closedAt?: number;
}
/** Answers one card; returns the line to send back, if any. */
export type CodedAnswer = (
  account: ChannelAccountRecord,
  person: ChannelPersonRecord,
  m: InboundMessage,
  card: CodedCard,
  number: number,
) => Promise<string | undefined>;

/**
 * "1 K7": a number and a code; empty when the text is only one of the two. Full-width characters,
 * lower case and a missing or extra space are all fine.
 */
export function parseCodeReply(text: string): { number?: number; code?: string } | undefined {
  const plain = text.normalize("NFKC").trim().toUpperCase();
  const both = /^(\d{1,2})[\s.,、:]*([A-Z])\s?(\d)$/.exec(plain);
  if (both) return { number: Number(both[1]), code: `${both[2]}${both[3]}` };
  return /^(\d+|[A-Z]\d|[A-Z]\d\s*\d{1,2})$/.test(plain) ? {} : undefined;
}

/** The number when the text is nothing else, full-width digits included. */
export function bareNumber(text: string): number | undefined {
  const plain = text.normalize("NFKC").trim();
  return /^\d+$/.test(plain) ? Number(plain) : undefined;
}

/**
 * Cards on platforms without buttons are answered with the option's number and the card's own
 * code. The code shows that the person saw this card, so a number meant for something else (another
 * card, a Bot's "1 or 2?") never answers it. Codes live in memory: after a restart an open card is
 * answered in Pi Bot.
 */
export class CardCodes {
  private readonly cards = new Map<string, CodedCard>();
  constructor(
    private readonly outbound: OutboundQueue,
    private readonly connection: (accountId: string) => ChannelConnection | undefined,
    private readonly answers: Record<CodedCardKind, CodedAnswer>,
    private readonly language: () => "zh" | "en",
    private readonly log: ChannelLog,
    private readonly signal: AbortSignal,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private t() {
    return this.language() === "zh" ? channelsZh : channelsEn;
  }
  private key(card: Pick<CodedCard, "accountId" | "chatId" | "code">) {
    return `${card.accountId}:${card.chatId}:${card.code}`;
  }
  private closedAt(card: CodedCard) {
    return card.closedAt ?? (card.expiresAt <= this.now() ? card.expiresAt : undefined);
  }

  /** Undefined when every code is in use in this chat; the card is then answered in Pi Bot. */
  issue(input: Omit<CodedCard, "code" | "closedAt">): CodedCard | undefined {
    for (const [key, card] of this.cards)
      if ((this.closedAt(card) ?? Number.POSITIVE_INFINITY) < this.now() - KEEP_CLOSED_MS)
        this.cards.delete(key);
    const free = [...LETTERS]
      .flatMap((letter) => [...DIGITS].map((digit) => letter + digit))
      .filter((code) => !this.cards.has(this.key({ ...input, code })));
    if (!free.length) return undefined;
    const card = { ...input, code: free[randomInt(free.length)] as string };
    this.cards.set(this.key(card), card);
    return card;
  }
  close(card: CodedCard) {
    card.closedAt ??= this.now();
  }
  closeRef(kind: CodedCardKind, ref: string) {
    for (const card of this.cards.values())
      if (card.kind === kind && card.ref === ref) this.close(card);
  }
  /** The card of this approval, question or picker that can still be answered in this chat. */
  live(kind: CodedCardKind, accountId: string, chatId: string, ref?: string) {
    return [...this.cards.values()].find(
      (card) =>
        card.kind === kind &&
        card.accountId === accountId &&
        card.chatId === chatId &&
        (ref === undefined || card.ref === ref) &&
        this.closedAt(card) === undefined,
    );
  }
  /** The card's last line, written by the app and never by a Bot. */
  hint(card: CodedCard) {
    return this.t()
      ["channels.im.code.hint"].replace("{example}", `1 ${card.code}`)
      .replace("{code}", card.code);
  }

  /** True when the message was an answer to a card, or an attempt at one: it never reaches a Bot. */
  async tryReply(
    account: ChannelAccountRecord,
    person: ChannelPersonRecord,
    m: InboundMessage,
  ): Promise<boolean> {
    const reply = m.command ? undefined : parseCodeReply(m.text);
    if (!reply) return false;
    const t = this.t();
    const { number, code } = reply;
    if (number === undefined || code === undefined) {
      const now = this.now();
      const recent = [...this.cards.values()].some(
        (card) =>
          card.accountId === account.id &&
          card.chatId === m.chatId &&
          (this.closedAt(card) ?? now) > now - RECENT_MS,
      );
      if (recent) this.say(account.id, m, t["channels.im.code.needed"]);
      return recent;
    }
    const card = this.cards.get(this.key({ accountId: account.id, chatId: m.chatId, code }));
    const line =
      card && this.closedAt(card) === undefined
        ? await this.answers[card.kind](account, person, m, card, number)
        : t["channels.im.code.unknown"].replace("{code}", code);
    if (line) this.say(account.id, m, line);
    return true;
  }

  private say(accountId: string, m: InboundMessage, markdown: string) {
    const connection = this.connection(accountId);
    if (!connection) return;
    void this.outbound
      .enqueue(`${accountId}:${m.chatId}`, this.signal, () =>
        connection.send(
          m.chatId,
          { markdown, ...(m.topic ? { topic: m.topic } : {}) },
          this.signal,
        ),
      )
      .catch((error: { failure?: string }) =>
        this.log.warn({ module: "channels.codes", code: error?.failure ?? "internal" }),
      );
  }

  dispose() {
    this.cards.clear();
  }
}
