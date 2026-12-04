import type { ChannelNotifyEvent, ChannelNotifySettings } from "@pibot/channels-contract";
import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import type { ChannelConversationRecord } from "../store/index.ts";
import { splitText } from "./adapters/markdown.ts";
import type { ChannelConnection } from "./adapters/types.ts";
import type { ChannelKernelEvent, ChannelLog, ChannelRepos } from "./context.ts";
import type { ChannelDirectory } from "./directory.ts";
import type { OutboundQueue } from "./outbound.ts";

/** "Reply finished" for one conversation at most this often; later ones fold into the next. */
const MERGE_MS = 30_000;
const SUMMARY_CHARS = 200;
const QUEUE_LIMIT = 50;

export const inQuiet = (quiet: ChannelNotifySettings["quiet"], now = new Date()) => {
  if (!quiet) return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  return quiet.from <= quiet.to
    ? minute >= quiet.from && minute < quiet.to
    : minute >= quiet.from || minute < quiet.to;
};

/**
 * Notices about work that did not start in a messaging app (spec §6a). Runs started from IM are
 * answered in IM itself, so they never produce a notice; neither does the conversation open on
 * the desktop.
 */
export class Notices {
  private readonly summaries = new Map<string, string>();
  private readonly lastSent = new Map<string, number>();
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();
  private quietQueue: string[] = [];
  private quietTimer?: ReturnType<typeof setInterval>;
  constructor(
    private readonly repos: ChannelRepos,
    private readonly directory: ChannelDirectory,
    private readonly connection: (accountId: string) => ChannelConnection | undefined,
    private readonly outbound: OutboundQueue,
    private readonly targets: () => ChannelConversationRecord[],
    private readonly fromChannel: (runId: string) => boolean,
    private readonly opened: () => string | undefined,
    private readonly language: () => "zh" | "en",
    private readonly log: ChannelLog,
    private readonly signal: AbortSignal,
  ) {
    this.quietTimer = setInterval(() => this.flushQuiet(), 60_000);
  }

  handle(event: ChannelKernelEvent) {
    const p = event.payload as {
      runId?: string;
      botId?: string;
      conversationId?: string;
      groupId?: string;
      text?: string;
      code?: string;
    };
    if (!p.runId || !p.botId || this.fromChannel(p.runId)) return;
    if (event.method === "chat.delta") {
      // Runs that never finish (crash, restart) must not pile up here.
      if (this.summaries.size > 500)
        this.summaries.delete(this.summaries.keys().next().value as string);
      const so = this.summaries.get(p.runId) ?? "";
      if (so.length < SUMMARY_CHARS)
        this.summaries.set(p.runId, (so + (p.text ?? "")).slice(0, SUMMARY_CHARS));
      return;
    }
    if (event.method !== "chat.done" && event.method !== "chat.error") return;
    const summary = this.summaries.get(p.runId);
    this.summaries.delete(p.runId);
    // A person stopping their own run is not news; group members' inner turns are not either.
    if (event.method === "chat.error" && p.code === "aborted") return;
    if (p.groupId || !p.conversationId || p.conversationId === this.opened()) return;
    const kind: ChannelNotifyEvent = event.method === "chat.done" ? "reply_done" : "run_failed";
    this.schedule(kind, p.botId, p.conversationId, summary);
  }

  private schedule(
    kind: ChannelNotifyEvent,
    botId: string,
    conversationId: string,
    summary?: string,
  ) {
    const settings = this.repos.settings.notify();
    if (!settings.events[kind]) return;
    const key = `${kind}:${conversationId}`;
    const wait = (this.lastSent.get(key) ?? 0) + MERGE_MS - Date.now();
    clearTimeout(this.pending.get(key));
    const send = () => {
      this.pending.delete(key);
      this.lastSent.set(key, Date.now());
      void this.compose(kind, botId, settings.summaries ? summary : undefined).then((text) =>
        this.deliver(text),
      );
    };
    if (wait <= 0) send();
    else this.pending.set(key, setTimeout(send, wait));
  }
  private async compose(kind: ChannelNotifyEvent, botId: string, summary?: string) {
    const t = this.language() === "zh" ? channelsZh : channelsEn;
    const bot =
      (await this.directory.name({ kind: "bot", botId }, this.signal).catch(() => undefined)) ??
      "Pi";
    const key =
      kind === "run_failed" ? "channels.im.notice.run_failed" : "channels.im.notice.reply_done";
    const head = t[key].replace("{bot}", bot);
    return summary?.trim()
      ? `${head}\n${summary.trim()}${summary.length >= SUMMARY_CHARS ? "…" : ""}`
      : head;
  }
  private deliver(text: string) {
    if (inQuiet(this.repos.settings.notify().quiet)) {
      if (this.quietQueue.length < QUEUE_LIMIT) this.quietQueue.push(text);
      return;
    }
    this.send(text);
  }
  private flushQuiet() {
    if (!this.quietQueue.length || inQuiet(this.repos.settings.notify().quiet)) return;
    const merged = this.quietQueue.join("\n\n");
    this.quietQueue = [];
    this.send(merged);
  }
  private send(text: string) {
    for (const chat of this.targets()) {
      const connection = this.connection(chat.accountId);
      if (!connection) continue;
      for (const markdown of splitText(text, connection.maxText)) {
        void this.outbound
          .enqueue(`${chat.accountId}:${chat.platformChatId}`, this.signal, async () => {
            if (
              this.connection(chat.accountId) !== connection ||
              this.repos.people.owner(chat.accountId)?.id !== chat.personId
            )
              return;
            await connection.send(
              chat.platformChatId,
              { markdown, card: { kind: "notice" } },
              this.signal,
            );
          })
          .catch((error: { failure?: string }) =>
            this.log.warn({ module: "channels.notices", code: error?.failure ?? "internal" }),
          );
      }
    }
  }
  dispose() {
    clearInterval(this.quietTimer);
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.summaries.clear();
  }
}
