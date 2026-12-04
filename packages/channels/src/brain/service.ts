import {
  type ChannelAccount,
  type ChannelCredentials,
  ChannelCredentialsSchema,
  type ChannelFailure,
  type ChannelPlatform,
  type ChannelTarget,
} from "@pibot/channels-contract";
import { channelsEn, channelsZh } from "@pibot/channels-contract/i18n";
import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import { z } from "zod";
import type { ChannelAccountRecord } from "../store/index.ts";
import { type ChannelAdapterRegistry, createAdapterRegistry } from "./adapters/registry.ts";
import {
  type ChannelAdapter,
  type ChannelConnection,
  ChannelError,
  type SuggestionQuery,
} from "./adapters/types.ts";
import { ApprovalCards } from "./approvals.ts";
import type { ChannelChatPort, ChannelKernelPort, ChannelLog, ChannelRepos } from "./context.ts";
import { ReplyDelivery } from "./delivery.ts";
import { ChannelDirectory } from "./directory.ts";
import { InboundHandler } from "./inbound.ts";
import { Notices } from "./notices.ts";
import { OutboundQueue } from "./outbound.ts";

const SECRET_SCOPE = "channel-credentials";
const CONNECT_TIMEOUT_MS = 20_000;
/** Reconnect after a dropped connection: 1 s doubling to a minute. */
const MAX_BACKOFF_MS = 60_000;

const DispatchItemSchema = z.object({
  id: z.string(),
  targetKind: z.enum(["bot", "group"]),
  targetId: z.string(),
  targetName: z.string(),
  targetConversationId: z.string().nullable(),
});

export interface ChannelSecrets {
  get(scope: string, name: string): Promise<string | undefined>;
  set(scope: string, name: string, value: string): Promise<void>;
  remove(scope: string, name: string): boolean;
}
export interface ChannelServiceDeps {
  repos: ChannelRepos;
  secrets: ChannelSecrets;
  kernel: ChannelKernelPort;
  chat: ChannelChatPort;
  adapters: ChannelAdapter[] | ChannelAdapterRegistry;
  fetch: typeof fetch;
  /** Optional API base URL override for local fake-server tests; never set in production. */
  apiBaseUrl?: string;
  log: ChannelLog;
  /** `channels.changed` to the desktop. */
  changed(platform?: ChannelPlatform): void;
  audit(event: { kind: string; platform: ChannelPlatform; detail?: Record<string, string> }): void;
}
interface Live {
  status: ChannelAccount["status"];
  failure: ChannelFailure | null;
  connectedAt: string | null;
  connection?: ChannelConnection;
  abort: AbortController;
  retry?: ReturnType<typeof setTimeout>;
  backoff: number;
}

export class ChannelsService {
  private readonly registry: ChannelAdapterRegistry;
  private readonly live = new Map<string, Live>();
  private readonly lifetime = new AbortController();
  private readonly outbound = new OutboundQueue();
  private readonly directory: ChannelDirectory;
  private readonly delivery: ReplyDelivery;
  private readonly approvals: ApprovalCards;
  private readonly notices: Notices;
  private readonly inbound: InboundHandler;
  private readonly channelRuns = new Set<string>();
  private readonly watchedDispatches = new Set<string>();
  private readonly chats = new Map<string, Promise<void>>();
  private off?: () => void;
  constructor(private readonly d: ChannelServiceDeps) {
    this.registry = Array.isArray(d.adapters) ? createAdapterRegistry(d.adapters) : d.adapters;
    const signal = this.lifetime.signal;
    const connection = (id: string) => this.live.get(id)?.connection;
    const language = () => d.chat.language();
    this.directory = new ChannelDirectory(d.kernel, () => d.repos.settings.aliases());
    this.delivery = new ReplyDelivery(
      d.repos,
      connection,
      this.outbound,
      language,
      d.log,
      signal,
      ({ accountId, channelConversationId, botId, length }) => {
        const platform = d.repos.accounts.get(accountId)?.platform;
        if (platform)
          d.audit({
            kind: "channels.sent",
            platform,
            detail: {
              conversationId: channelConversationId,
              botId,
              length: String(length),
            },
          });
      },
      (runId) => this.rememberRun(runId),
    );
    this.approvals = new ApprovalCards(
      d.repos,
      d.kernel,
      this.directory,
      connection,
      (id) => this.platformName(id),
      language,
      d.log,
      signal,
      (accountId, approvalId, decision) => {
        const platform = d.repos.accounts.get(accountId)?.platform;
        if (platform)
          d.audit({ kind: "channels.approval", platform, detail: { approvalId, decision } });
      },
    );
    this.notices = new Notices(
      d.repos,
      this.directory,
      connection,
      () => this.approvals.targets(),
      (runId) => this.channelRuns.has(runId),
      () => d.chat.openedConversationId(),
      language,
      d.log,
      signal,
    );
    this.inbound = new InboundHandler(
      d.repos,
      this.directory,
      {
        ...d.chat,
        // Remember IM-started runs so they never also produce a "reply finished" notice.
        toBot: async (input) => this.remember(await d.chat.toBot(input)),
        toGroup: async (input) => this.remember(await d.chat.toGroup(input)),
      },
      this.delivery,
      this.outbound,
      connection,
      () => d.changed(),
      d.log,
      signal,
    );
  }
  private rememberRun(runId: string) {
    this.channelRuns.add(runId);
    if (this.channelRuns.size > 1000)
      this.channelRuns.delete(this.channelRuns.values().next().value as string);
  }
  private remember<T extends { runId: string }>(result: T) {
    this.rememberRun(result.runId);
    return result;
  }
  private platformName(accountId: string) {
    const platform = this.d.repos.accounts.get(accountId)?.platform ?? "telegram";
    return (this.d.chat.language() === "zh" ? channelsZh : channelsEn)[
      `channels.platform.${platform}`
    ];
  }

  start() {
    this.off = this.d.kernel.subscribe((event) => {
      if (event.method.startsWith("bots.") || event.method.startsWith("groups."))
        this.directory.invalidate();
      if (event.method === "approval.requested") void this.approvals.requested(event.payload);
      else if (event.method === "approval.resolved") void this.approvals.resolved(event.payload);
      else if (event.method === "teams.dispatch.changed") void this.followDispatches(event.payload);
      else {
        this.delivery.handle(event);
        this.notices.handle(event);
      }
    });
    this.d.repos.conversations.pruneMessages();
    for (const account of this.d.repos.accounts.list())
      if (account.enabled) void this.open(account);
  }
  async stop() {
    this.off?.();
    this.lifetime.abort();
    await Promise.allSettled([...this.live.keys()].map((id) => this.close(id)));
    this.outbound.dispose();
    this.delivery.dispose();
    this.approvals.dispose();
    this.notices.dispose();
  }

  view(account: ChannelAccountRecord): ChannelAccount {
    const live = this.live.get(account.id);
    return {
      id: account.id,
      platform: account.platform,
      label: account.label,
      enabled: account.enabled,
      status: account.enabled ? (live?.status ?? "connecting") : "off",
      failure: account.enabled ? (live?.failure ?? null) : null,
      connectedAt: live?.connectedAt ?? null,
      createdAt: account.createdAt,
    };
  }
  list() {
    return { accounts: this.d.repos.accounts.list().map((a) => this.view(a)) };
  }

  /** Validates by connecting first; nothing is saved when the platform refuses the credentials. */
  async connect(credentials: ChannelCredentials, signal: AbortSignal): Promise<ChannelAccount> {
    const adapter = this.adapter(credentials.platform);
    const existing = this.d.repos.accounts.byPlatform(credentials.platform);
    if (existing) await this.close(existing.id);
    const probe = new AbortController();
    const abort = () => probe.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, CONNECT_TIMEOUT_MS);
    let connection: ChannelConnection;
    try {
      // A throwaway connection proves the credentials; the real one opens with the account id.
      connection = await adapter.connect(credentials, this.ignoring(), {
        fetch: this.d.fetch,
        signal: probe.signal,
        cursor: null,
        ...(this.d.apiBaseUrl ? { apiBaseUrl: this.d.apiBaseUrl } : {}),
      });
    } catch (error) {
      throw this.rpcFailure(error);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    await connection.close();
    const account = this.d.repos.accounts.upsert(credentials.platform, connection.label);
    await this.d.secrets.set(SECRET_SCOPE, account.id, JSON.stringify(credentials));
    this.d.audit({ kind: "channels.connected", platform: account.platform });
    void this.open(account);
    this.d.changed(account.platform);
    return this.view(account);
  }
  async setEnabled(id: string, enabled: boolean) {
    const account = this.require(id);
    this.d.repos.accounts.setEnabled(id, enabled);
    if (enabled) void this.open({ ...account, enabled });
    else await this.close(id);
    this.d.audit({
      kind: enabled ? "channels.enabled" : "channels.disabled",
      platform: account.platform,
    });
    this.d.changed(account.platform);
    return this.view({ ...account, enabled });
  }
  async remove(id: string) {
    const account = this.require(id);
    await this.close(id);
    this.d.secrets.remove(SECRET_SCOPE, id);
    this.d.repos.accounts.remove(id);
    this.d.audit({ kind: "channels.removed", platform: account.platform });
    this.d.changed(account.platform);
    return null;
  }
  /** The owner confirmed (or declined) someone's pairing code on the computer. */
  async resolvePairing(id: string, approve: boolean) {
    const request = this.d.repos.people.pairing(id);
    if (!request) throw new RpcError(RpcErrorCodes.invalidParams, "channel_pairing_gone");
    const person = this.d.repos.people.resolvePairing(id, approve);
    const account = this.require(request.accountId);
    this.d.audit({
      kind: approve ? "channels.person.added" : "channels.person.declined",
      platform: account.platform,
      ...(person ? { detail: { role: person.role } } : {}),
    });
    if (person) {
      // Ensure the paired person's DM exists immediately so approval/notification targets see it.
      this.d.repos.conversations.ensure({
        accountId: account.id,
        platformChatId: request.platformChatId,
        kind: "dm",
        title: request.displayName,
        personId: person.id,
      });
      const t = this.d.chat.language() === "zh" ? channelsZh : channelsEn;
      const conn = this.live.get(account.id)?.connection;
      if (conn)
        await this.outbound
          .enqueue(`${account.id}:${request.platformChatId}`, this.lifetime.signal, () =>
            conn.send(
              request.platformChatId,
              { markdown: t["channels.im.hello"] },
              this.lifetime.signal,
            ),
          )
          .catch(() => {
            // They see Pi answer their next message anyway.
          });
    }
    this.d.changed(account.platform);
    return null;
  }

  /** Watches Bots or groups dispatched by Pi on an IM-originated turn so replies go straight to IM. */
  private async followDispatches(payload: unknown) {
    const messageId = (payload as { messageId?: unknown } | undefined)?.messageId;
    if (typeof messageId !== "string") return;
    const route = this.delivery.piMessageRoute(messageId);
    if (!route) return;
    try {
      const list = z
        .array(DispatchItemSchema)
        .parse(
          await this.d.kernel.dispatch(
            "teams.dispatches",
            { messageId },
            { deviceId: "channels", signal: this.lifetime.signal },
          ),
        );
      for (const dispatch of list) {
        if (!dispatch.targetConversationId || this.watchedDispatches.has(dispatch.id)) continue;
        this.watchedDispatches.add(dispatch.id);
        if (this.watchedDispatches.size > 500)
          this.watchedDispatches.delete(this.watchedDispatches.values().next().value as string);
        const target: ChannelTarget =
          dispatch.targetKind === "bot"
            ? { kind: "bot", botId: dispatch.targetId }
            : { kind: "group", groupId: dispatch.targetId };
        this.delivery.watchConversation(
          dispatch.targetConversationId,
          { ...route, pibotConversationId: dispatch.targetConversationId },
          target,
          (botId) => this.directory.botName(botId) ?? dispatch.targetName,
        );
      }
    } catch {
      // Transient lookup error; subsequent dispatch updates will retry.
    }
  }

  private async suggest(accountId: string, query: SuggestionQuery) {
    const person = this.d.repos.people.find(accountId, query.sender.id);
    if (!person) return [];
    return this.directory.suggest(person, query.query, this.lifetime.signal);
  }

  private adapter(platform: ChannelPlatform) {
    const adapter = this.registry.get(platform);
    if (!adapter) throw new RpcError(RpcErrorCodes.invalidParams, "channel_unsupported");
    return adapter;
  }
  private require(id: string) {
    const account = this.d.repos.accounts.get(id);
    if (!account) throw new RpcError(RpcErrorCodes.invalidParams, "channel_unknown");
    return account;
  }
  private rpcFailure(error: unknown) {
    const failure = error instanceof ChannelError ? error.failure : "internal";
    if (failure === "internal") this.d.log.warn({ module: "channels", code: "connect_failed" });
    return new RpcError(RpcErrorCodes.invalidParams, `channel_${failure}`);
  }
  private ignoring() {
    return { message() {}, action() {}, status() {}, cursor() {} };
  }

  private async open(account: ChannelAccountRecord) {
    if (this.lifetime.signal.aborted) return;
    const previous = this.live.get(account.id);
    if (previous?.connection || previous?.status === "connecting") return;
    const live: Live = previous ?? {
      status: "connecting",
      failure: null,
      connectedAt: null,
      abort: new AbortController(),
      backoff: 1000,
    };
    live.status = "connecting";
    this.live.set(account.id, live);
    const fail = (failure: ChannelFailure) => {
      live.status = "error";
      live.failure = failure;
      this.d.changed(account.platform);
    };
    let credentials: ChannelCredentials;
    try {
      const saved = await this.d.secrets.get(SECRET_SCOPE, account.id);
      if (!saved) return fail("credentials_invalid");
      credentials = ChannelCredentialsSchema.parse(JSON.parse(saved));
    } catch {
      return fail("secrets_unavailable");
    }
    try {
      const connection = await this.adapter(account.platform).connect(
        credentials,
        {
          message: (m) => {
            const current = this.d.repos.accounts.get(account.id);
            if (!current?.enabled) return;
            // One chat at a time, in arrival order: two quick messages reach the Bot in order.
            const key = `${account.id}:${m.chatId}`;
            const next = (this.chats.get(key) ?? Promise.resolve())
              .then(() => this.inbound.handle(current, m))
              .catch(() => this.d.log.warn({ module: "channels.inbound", code: "internal" }));
            this.chats.set(key, next);
            void next.finally(() => {
              if (this.chats.get(key) === next) this.chats.delete(key);
            });
          },
          action: (press) => {
            void this.approvals.press(account.id, press).then((handled) => {
              if (!handled) void press.ack();
            });
          },
          suggest: (query) => this.suggest(account.id, query),
          status: (state) => {
            live.status = state.connected ? "connected" : "error";
            live.failure = state.connected ? null : state.failure;
            if (state.connected) live.connectedAt ??= new Date().toISOString();
            this.d.changed(account.platform);
          },
          cursor: (cursor) => this.d.repos.accounts.setCursor(account.id, cursor),
        },
        {
          fetch: this.d.fetch,
          signal: live.abort.signal,
          cursor: account.cursor,
          ...(this.d.apiBaseUrl ? { apiBaseUrl: this.d.apiBaseUrl } : {}),
        },
      );
      live.connection = connection;
      live.status = "connected";
      live.failure = null;
      live.connectedAt = new Date().toISOString();
      live.backoff = 1000;
      if (connection.label !== account.label)
        this.d.repos.accounts.setLabel(account.id, connection.label);
      this.d.changed(account.platform);
      void this.directory
        .commands(live.abort.signal)
        .then((commands) => connection.setCommands?.(commands, live.abort.signal))
        .catch(() => {
          // The / menu is a convenience; mentions and names still work without it.
        });
    } catch (error) {
      if (live.abort.signal.aborted) return;
      const failure = error instanceof ChannelError ? error.failure : "internal";
      fail(failure);
      // Wrong credentials stay wrong until the person reconnects in Settings.
      if (failure === "credentials_invalid" || failure === "taken_by_other_computer") return;
      live.retry = setTimeout(() => {
        live.retry = undefined;
        void this.open(account);
      }, live.backoff);
      live.backoff = Math.min(live.backoff * 2, MAX_BACKOFF_MS);
    }
  }
  private async close(id: string) {
    const live = this.live.get(id);
    if (!live) return;
    this.live.delete(id);
    clearTimeout(live.retry);
    live.abort.abort();
    await live.connection?.close().catch(() => {
      // Already closed by the abort; nothing left to release.
    });
  }
}
