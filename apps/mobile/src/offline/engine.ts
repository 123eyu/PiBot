import type { Model, PortableApi } from "@pibot/agent/portable";
import type {
  OfflineFallbackData,
  OfflineManifest,
  OfflineModel,
  QueueNeed,
} from "@pibot/protocol";
import {
  isOfflineFallbackTool,
  OFFLINE_GROUP_TOOL,
  OFFLINE_RUNNER_TOOLS,
  OfflineAssignStepSchema,
  offlineAssignStepDefinition,
} from "@pibot/protocol";
import { appendPhoneDataLog, readPhoneDataPrefs } from "../features/phone-data/prefs.ts";
import { phoneDataHandler } from "../features/phone-data/serve.ts";
import { TaskCenterSchema } from "../features/tasks/pages.ts";
import type { PhoneDataNative } from "../runtime/runtime.ts";
import { StoredTopicsSchema, storeKeys } from "../storage/phone-store.ts";
import type { LocalData } from "../storage/types.ts";
import type { ChatTarget } from "../transport/link-port.ts";
import type { ConnectionStatus, MobilePeer } from "../transport/session.ts";
import {
  dueRuns,
  type FallbackJudge,
  type FallbackNotifier,
  type FallbackText,
  fill,
  reminderNotice,
  routineNotice,
  routineTools,
  runKey,
  upcoming,
} from "./fallback/runtime.ts";
import {
  FallbackStore,
  type PhoneRoutineRun,
  type QueueItem,
  SEARCH_KEY_SLOT,
} from "./fallback/store.ts";
import { pullFallback, pushFallback } from "./fallback/sync.ts";
import {
  type FallbackApproval,
  type FallbackMode,
  type FallbackToolDeps,
  type OfflineTodoPort,
  runFallbackTool,
} from "./fallback/tools.ts";
import { fetchPage, keySearch, nativeSearch } from "./fallback/web.ts";
import { runOfflineReply, type Stream } from "./loop.ts";
import { offlineRedactor } from "./redact.ts";
import { pullRunnerAuthorizations, RUNNER_AUTHORIZATION_SLOT } from "./runner-authorizations.ts";
import { type OfflineRunnerDeps, OfflineRunnerTools, type RunnerApproval } from "./runner-tools.ts";
import type { OfflineChoice } from "./store.ts";
import {
  type LedgerEntry,
  LOCAL_TEXT_MAX,
  LOCAL_TOPIC_MESSAGES,
  type LocalMessage,
  type LocalTopic,
  OfflineStore,
} from "./store.ts";
import { type OfflineCall, pullOffline, pushOffline } from "./sync.ts";
import { runOfflineTool, type ToolOutcome } from "./tools.ts";
import { decodeCredential, type KeyVault } from "./vault.ts";

/** What the engine reads from the app runtime (MobileRuntime satisfies it). */
/** Regular re-check with the computer while connected (maintainers 2026-11-12). */
const RESYNC_MS = 15 * 60_000;

export interface OfflineHost {
  getSnapshot(): {
    ready: boolean;
    status: ConnectionStatus;
    selectedId?: string;
    devices: readonly { id: string; publicKey?: string }[];
    peer: MobilePeer | null;
  };
  subscribe(listener: () => void): () => void;
  call: OfflineCall;
  updateBot?: (
    botId: string,
    providerId: string,
    modelId: string,
    signal: AbortSignal,
  ) => Promise<void>;
  getBot?: (
    botId: string,
    signal: AbortSignal,
  ) => Promise<{ updatedAt: string; modelProvider?: string | null; modelId?: string | null }>;
  /** The ordinary outbox; `clientId` keeps a task handed to a host from being sent twice. */
  send?: (target: ChatTarget, text: string, clientId: string) => Promise<void>;
  /** Runs a routine on the host now (a run the phone missed, on the person's request). */
  runRoutine?: (routineId: string, signal: AbortSignal) => Promise<void>;
}
export interface OfflineDeps {
  host: OfflineHost;
  data: LocalData;
  vault: KeyVault;
  phone: PhoneDataNative;
  /** `streamPortable` in the app; the acceptance passes the same function. */
  stream: Stream;
  runnerConnection?: (
    computerId: string,
    target: string,
    signal: AbortSignal,
  ) => ReturnType<OfflineRunnerDeps["connect"]>;
  uuid?: () => string;
  now?: () => Date;
  /** The app's language now (the vendor's own search is asked in it). */
  language?: () => "zh" | "en";
  /** Can the phone do this at all? Undefined: the phone's tools and the model decide. */
  judge?: FallbackJudge;
  notifier?: FallbackNotifier;
  text?: FallbackText;
}
export interface LiveReply {
  /** What the run belongs to: a Bot id, `group:<id>` or `routine:<id>`. */
  key: string;
  botId: string;
  /** A group round: the member working on a step right now. */
  member?: string;
  topicId: string;
  clientId: string;
  startedAt: string;
  tool?: string;
  onRunner?: boolean;
  text: string;
  /** Earlier replies of this run that are already complete, shown as their own messages. */
  parts?: string[];
}
export interface OfflineState {
  runnerApproval?: RunnerApproval;
  runnerOutput?: { botId: string; text: string };
  computerId?: string;
  /**
   * The computer is unreachable (the connection reported offline); kept through the background,
   * cleared once the phone connects or tries the computer again (online / connecting).
   */
  unreachable: boolean;
  manifest?: OfflineManifest;
  /** Bots that can reply on this phone right now (snapshot, delivered key and model all here). */
  ready: readonly string[];
  /** The open offline topic of each Bot, for the chat page. */
  topics: Readonly<Record<string, LocalTopic>>;
  live?: LiveReply;
  /** Closed topics still to go to the computer. */
  waiting: number;
  ledger: readonly LedgerEntry[];
  revision: number;
  choices: readonly OfflineChoice[];
  conflicts: readonly string[];
  /** What the computer gave the phone for standing in (routines, groups, web rules, search). */
  fallback?: OfflineFallbackData;
  /** Tasks waiting for a host, and those a host just got back for. */
  queue: readonly QueueItem[];
  fallbackApproval?: { id: string; key: string; card: FallbackApproval };
  /** Routine runs this phone made (or missed) while no host was reachable. */
  phoneRuns: readonly PhoneRoutineRun[];
}
/** How long a host that came back waits before taking the queued tasks (the person may cancel). */
export const QUEUE_RELEASE_MS = 15_000;
interface TurnOptions {
  key: string;
  botId: string;
  text: string;
  mode: FallbackMode;
  groupId?: string;
  joinTopicId?: string;
  extraSystem?: string;
  extraTools?: ReturnType<typeof offlineAssignStepDefinition>[];
  /** A group round's own tool; returns undefined for every other name. */
  extraRun?: (name: string, args: unknown, signal: AbortSignal) => Promise<ToolOutcome | undefined>;
  toolFilter?: (names: readonly string[]) => readonly string[];
  /** A routine run's topic goes to the computer as soon as it finishes. */
  closeAfter?: boolean;
}

const truncate = (text: string) => Array.from(text).slice(0, LOCAL_TEXT_MAX).join("");
function portableModel(model: OfflineModel): Model<PortableApi> {
  return {
    id: model.modelId,
    name: model.modelName,
    api: model.api,
    provider: model.providerId,
    baseUrl: model.baseUrl,
    reasoning: model.reasoning,
    input: [...model.input],
    cost: model.cost,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  };
}

/**
 * The phone's own replies while the computer is unreachable. Online, nothing runs here:
 * the engine only syncs (pull the manifest, snapshots and keys; push closed offline topics). Once
 * the connection reports the computer offline, a Bot that is ready answers on the phone; a reply
 * already running finishes even if the computer comes back meanwhile, then everything syncs.
 */
/**
 * T7: one provider grant covers many models, so the Bot's own model is chosen by id; a Bot
 * without one (older snapshot) falls back to the first delivered model of its provider.
 */
function offlineModelFor(
  manifest: { models: readonly OfflineModel[] } | undefined,
  bot: { grantId: string | null; modelId?: string | null },
) {
  const delivered = manifest?.models.filter((m) => m.grantId === bot.grantId && m.delivered) ?? [];
  return bot.modelId ? delivered.find((m) => m.modelId === bot.modelId) : delivered[0];
}

/**
 * The delivered models the Bots use. An older computer sends a router provider's whole
 * catalog marked delivered (hundreds of rows); a Bot can only answer with its own model offline.
 */
export function usedOfflineModels(manifest: Pick<OfflineManifest, "models" | "bots"> | undefined) {
  const used = new Set(
    (manifest?.bots ?? []).map((bot) => JSON.stringify([bot.grantId, bot.modelId ?? null])),
  );
  return (manifest?.models ?? []).filter(
    (model) => model.delivered && used.has(JSON.stringify([model.grantId, model.modelId])),
  );
}

export class OfflineEngine {
  readonly store: OfflineStore;
  private state: OfflineState = {
    unreachable: false,
    ready: [],
    topics: {},
    waiting: 0,
    ledger: [],
    revision: 0,
    choices: [],
    conflicts: [],
    queue: [],
    phoneRuns: [],
  };
  readonly fallbackStore: FallbackStore;
  private todos?: OfflineTodoPort;
  private routineTimer?: ReturnType<typeof setInterval>;
  private releaseTimer?: ReturnType<typeof setTimeout>;
  /** Group rounds add member replies in the order they happen. */
  private timeline?: LocalMessage[];
  /** A group round's member steps leave their audit and model-request rows in its topic. */
  private groupRecords?: (rows: {
    audit: LocalTopic["audit"];
    egress: LocalTopic["egress"];
  }) => void;
  private listeners = new Set<() => void>();
  private offHost?: () => void;
  private offPeer: (() => void)[] = [];
  private peer: MobilePeer | null = null;
  private lastStatus?: ConnectionStatus;
  private lastDevices = "";
  private syncing?: Promise<void>;
  private syncScope?: AbortController;
  private syncAgain = false;
  private retry?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private lifetime = new AbortController();
  private reply?: AbortController;
  private sending?: Promise<LocalMessage>;
  private runnerCleanup?: () => Promise<void>;
  private settleApproval?: (approved: boolean) => void;
  private readonly uuid: () => string;
  private readonly now: () => Date;
  constructor(private readonly deps: OfflineDeps) {
    this.store = new OfflineStore(deps.data);
    this.fallbackStore = new FallbackStore(deps.data, this.store);
    this.uuid = deps.uuid ?? (() => crypto.randomUUID());
    this.now = deps.now ?? (() => new Date());
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private patch(value: Partial<OfflineState>) {
    this.state = { ...this.state, ...value, revision: this.state.revision + 1 };
    for (const listener of this.listeners) listener();
  }
  /** Subscribes to the app runtime; `stop` undoes it (a remount may start again). */
  start() {
    this.offHost?.();
    this.lifetime = new AbortController();
    this.lastStatus = undefined;
    this.lastDevices = "";
    this.offHost = this.deps.host.subscribe(() => void this.hostChanged());
    void this.hostChanged();
  }
  async stop() {
    this.lifetime.abort();
    this.syncScope?.abort();
    clearTimeout(this.retry);
    this.reply?.abort();
    this.settleApproval?.(false);
    await this.sending?.catch(() => undefined);
    await this.runnerCleanup?.();
    this.runnerCleanup = undefined;
    this.offHost?.();
    this.offHost = undefined;
    this.watch(null);
    clearInterval(this.routineTimer);
    this.routineTimer = undefined;
    clearTimeout(this.releaseTimer);
    await this.syncing;
  }
  /** The To-dos tab lends its queue, so offline to-do edits sync with the tab's own edits. */
  attachTodos(port: OfflineTodoPort) {
    this.todos = port;
    return () => {
      if (this.todos === port) this.todos = undefined;
    };
  }
  /** Ready to answer this Bot on the phone now. */
  canReply(botId: string) {
    return (
      (this.state.unreachable && this.state.ready.includes(botId)) || this.state.live?.key === botId
    );
  }
  /**
   * A group round can run on the phone: its coordinator is a Bot that is ready here. A group
   * coordinated by an external agent waits for a host (its messages stay in the outbox).
   */
  groupFallback(groupId: string) {
    const group = this.state.fallback?.groups.find((entry) => entry.id === groupId);
    if (!group) return undefined;
    const coordinator = group.members.find((member) => member.botId === group.coordinatorId);
    if (coordinator?.agent) return { group, state: "agent" as const };
    if (this.state.live?.key === `group:${groupId}`) return { group, state: "ready" as const };
    return {
      group,
      state:
        this.state.unreachable && this.state.ready.includes(group.coordinatorId)
          ? ("ready" as const)
          : ("unavailable" as const),
    };
  }
  private async hostChanged() {
    const host = this.deps.host.getSnapshot();
    if (!host.ready || this.lifetime.signal.aborted) return;
    // The runtime publishes often (uploads, deliveries); act only on what changed here.
    const devices = host.devices.map((d) => d.id).join(",");
    if (devices !== this.lastDevices) {
      this.lastDevices = devices;
      await this.forgetUnpaired(host.devices.map((d) => d.id));
    }
    const computerId = host.selectedId;
    if (computerId !== this.state.computerId) {
      this.syncScope?.abort();
      this.reply?.abort();
      this.settleApproval?.(false);
      this.patch({
        computerId,
        unreachable: false,
        live: undefined,
        runnerApproval: undefined,
        runnerOutput: undefined,
      });
      this.lastStatus = undefined;
      await this.load();
    }
    const previousStatus = this.lastStatus;
    const entered = host.status !== previousStatus;
    this.lastStatus = host.status;
    // Only the session's verdict "offline" hands chats to the phone's model. "connecting" (a
    // reconnect, the first attempt after a start) keeps them with the computer and sends wait in
    // the outbox: v0.0.2, a message typed during a 4 s reconnect went to the phone's model and
    // never reached the computer. "suspended" (background) says nothing new and keeps the last.
    if (host.status === "offline" && !this.state.unreachable) {
      this.patch({ unreachable: true });
      void this.standIn();
    }
    if (host.status === "connecting" && this.state.unreachable && !this.state.live)
      this.patch({ unreachable: false });
    if (host.status === "online") {
      this.settleApproval?.(false);
      if (this.state.unreachable) this.patch({ unreachable: false });
      this.standDown();
      const fresh = host.peer !== this.peer;
      if (fresh) this.watch(host.peer);
      if (entered || fresh || this.state.choices.length) void this.sync();
    } else if (this.peer) this.watch(null);
  }
  /** The computer asks to pull again (its grants or a Bot changed) or to clear everything. */
  private watch(peer: MobilePeer | null) {
    if (peer !== this.peer) this.syncScope?.abort();
    for (const off of this.offPeer) off();
    this.offPeer = [];
    this.peer = peer;
    if (!peer) return;
    this.offPeer = [
      peer.on("remote.offline.changed", (event) => {
        const computerId = this.state.computerId;
        if (event.clear && computerId) void this.clearComputer(computerId).then(() => this.load());
        else void this.sync();
      }),
      peer.on("bots.changed", () => void this.sync()),
      peer.on("endpoints.changed", () => void this.sync()),
      peer.on("sidebar.changed", () => void this.sync()),
    ];
    // Maintainers 2026-11-12: no key expiry; instead the phone re-checks with the computer regularly
    // while connected, so a key changed or withdrawn there follows here without an event.
    const timer = setInterval(() => void this.sync(), RESYNC_MS);
    this.offPeer.push(() => clearInterval(timer));
  }
  /** Unpairing on the phone clears what it holds for that computer. */
  private async forgetUnpaired(paired: readonly string[]) {
    for (const id of await this.store.computers())
      if (!paired.includes(id)) await this.clearComputer(id);
  }
  async clearComputer(computerId: string) {
    if (this.state.computerId === computerId) {
      this.syncScope?.abort();
      this.reply?.abort();
    }
    await this.deps.vault.remove(computerId, RUNNER_AUTHORIZATION_SLOT);
    await this.deps.vault.remove(computerId, SEARCH_KEY_SLOT);
    await this.cancelNotices(computerId);
    const manifest = await this.store.manifest(computerId);
    const grants = new Set([
      ...(await this.store.keyIndex(computerId)).map((k) => k.grantId),
      ...(manifest?.models.map((m) => m.grantId) ?? []),
    ]);
    for (const grantId of grants) await this.deps.vault.remove(computerId, grantId);
    await this.store.clear(computerId);
  }
  /** What the chat page shows: the manifest, ready Bots and open topics of this computer. */
  private async load() {
    const computerId = this.state.computerId;
    if (!computerId) {
      this.patch({
        manifest: undefined,
        ready: [],
        topics: {},
        waiting: 0,
        ledger: [],
        choices: [],
        conflicts: [],
        fallback: undefined,
        queue: [],
        phoneRuns: [],
      });
      return;
    }
    const manifest = await this.store.manifest(computerId);
    const index = new Set((await this.store.keyIndex(computerId)).map((k) => k.grantId));
    const ready: string[] = [];
    for (const bot of manifest?.bots ?? []) {
      const model = offlineModelFor(manifest, bot);
      if (!bot.offline || !model || !index.has(model.grantId)) continue;
      if ((await this.store.snapshot(computerId, bot.id))?.version !== bot.snapshotVersion)
        continue;
      ready.push(bot.id);
    }
    const topics: Record<string, LocalTopic> = {};
    let waiting = 0;
    for (const id of await this.store.topicIds(computerId)) {
      const topic = await this.store.topic(computerId, id);
      if (topic?.state === "open")
        topics[topic.groupId ? `group:${topic.groupId}` : topic.botId] = topic;
      else if (topic) waiting++;
    }
    if (computerId !== this.state.computerId) return;
    this.patch({
      manifest,
      ready,
      topics,
      waiting,
      ledger: await this.store.ledger(computerId),
      choices: await this.store.choices(computerId),
      fallback: await this.fallbackStore.fallback(computerId),
      queue: await this.fallbackStore.queue(computerId),
      phoneRuns: await this.fallbackStore.runs(computerId),
    });
  }
  /** One sync at a time; a request during a sync runs once more after it. */
  sync() {
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    this.syncAgain = false;
    this.syncing = this.syncOnce()
      .then(() => {
        this.retries = 0;
      })
      .catch(() => {
        // A failed pull keeps what the phone has. The status turns online a moment before the
        // link carries calls (probe 2026-11-12: offline-model choices stayed queued), so while
        // online retry a few times, backing off; otherwise the next connect tries again.
        if (this.lifetime.signal.aborted || this.retries >= 5) return;
        if (this.deps.host.getSnapshot().status !== "online") return;
        clearTimeout(this.retry);
        this.retry = setTimeout(() => void this.sync(), 1000 * 2 ** this.retries++);
      })
      .finally(() => {
        this.syncing = undefined;
        if (this.syncAgain && !this.lifetime.signal.aborted) void this.sync();
      });
    return this.syncing;
  }
  private async syncOnce() {
    const computerId = this.state.computerId;
    const host = this.deps.host.getSnapshot();
    // Online only, and never under a reply still running here (it finishes first).
    if (!computerId || host.status !== "online" || this.state.live) return;
    this.syncScope?.abort();
    this.syncScope = new AbortController();
    const signal = AbortSignal.any([
      this.lifetime.signal,
      this.syncScope.signal,
      AbortSignal.timeout(120_000),
    ]);
    const { updateBot, getBot } = this.deps.host;
    if (updateBot) {
      const pending = await this.store.choices(computerId);
      for (const choice of pending) {
        if (getBot) {
          const current = await getBot(choice.botId, signal);
          if (
            current.modelProvider !== choice.baselineProviderId ||
            current.modelId !== choice.baselineModelId
          ) {
            await this.store.saveChoices(
              computerId,
              (await this.store.choices(computerId)).filter((row) => row.botId !== choice.botId),
            );
            this.patch({ conflicts: [...new Set([...this.state.conflicts, choice.botId])] });
            continue;
          }
        }
        await updateBot(choice.botId, choice.providerId, choice.modelId, signal);
        const rest = (await this.store.choices(computerId)).filter(
          (row) => row.botId !== choice.botId,
        );
        await this.store.saveChoices(computerId, rest);
      }
    }
    for (const topic of Object.values(this.state.topics))
      await this.store.saveTopic(computerId, { ...topic, state: "closed" });
    this.patch({ topics: {} });
    const waiting = await pushOffline(this.deps.host.call, this.store, computerId, signal);
    this.patch({ waiting });
    await pushFallback(this.deps.host.call, this.fallbackStore, this.todos, computerId, signal);
    await pullOffline(this.deps.host.call, this.store, this.deps.vault, computerId, signal);
    await pullFallback(
      this.deps.host.call,
      this.fallbackStore,
      this.deps.vault,
      computerId,
      signal,
    );
    await this.rerunMissed(computerId, signal);
    const issuer = host.devices.find((device) => device.id === computerId)?.publicKey;
    if (issuer)
      await pullRunnerAuthorizations(
        this.deps.host.call,
        this.deps.vault,
        computerId,
        issuer,
        signal,
      );
    await this.fallbackStore.saveLastOnline(computerId, this.now().getTime());
    await this.load();
    this.releaseQueue();
  }
  /** Select a model while offline; the local choice takes effect immediately and is queued for bots.update. */
  async selectModel(botId: string, providerId: string, modelId: string) {
    const computerId = this.state.computerId;
    if (!computerId || !this.state.unreachable)
      throw new Error("offline_model_selection_unavailable");
    const model = this.state.manifest?.models.find(
      (row) => row.providerId === providerId && row.modelId === modelId && row.delivered,
    );
    const current = this.state.manifest;
    const bot = current?.bots.find((row) => row.id === botId);
    if (!current || !model || !bot) throw new Error("offline_model_unavailable");
    const before = offlineModelFor(current, bot);
    const choices = (await this.store.choices(computerId)).filter((row) => row.botId !== botId);
    choices.push({
      botId,
      providerId,
      modelId,
      // The conflict check compares against the model this Bot had on the phone before the change.
      baselineProviderId: before?.providerId ?? providerId,
      baselineModelId: before?.modelId ?? bot.modelId ?? modelId,
      changedAt: new Date().toISOString(),
    });
    await this.store.saveChoices(computerId, choices);
    const manifest = {
      ...current,
      bots: current.bots.map((row) =>
        row.id === botId ? { ...row, grantId: model.grantId, modelId } : row,
      ),
    };
    await this.store.saveManifest(computerId, manifest);
    this.patch({ manifest, choices });
    await this.load();
  }
  clearConflict(botId: string) {
    if (!this.state.conflicts.includes(botId)) return;
    this.patch({ conflicts: this.state.conflicts.filter((id) => id !== botId) });
  }
  /** The Bot's current computer topic in the phone's copy (the one its chat page last showed). */
  private async currentTopic(computerId: string, botId: string) {
    const copy = StoredTopicsSchema.safeParse(
      await this.deps.data.get(storeKeys.topics(computerId, "bot", botId)).catch(() => undefined),
    );
    return copy.success ? copy.data.current : undefined;
  }
  /** A message to a Bot while the computer is unreachable; the reply streams into `live`. */
  send(botId: string, text: string) {
    return this.turn({ key: botId, botId, text, mode: { kind: "chat" } });
  }
  private turn(options: TurnOptions) {
    if (this.sending) return Promise.reject(new Error("offline_busy"));
    const pending = this.sendReply(options);
    this.sending = pending;
    const clear = () => {
      if (this.sending === pending) this.sending = undefined;
    };
    void pending.then(clear, clear);
    return pending;
  }
  private async sendReply(options: TurnOptions) {
    const { botId, key, text, mode } = options;
    await this.runnerCleanup?.();
    this.runnerCleanup = undefined;
    const computerId = this.state.computerId;
    const manifest = this.state.manifest;
    const bot = manifest?.bots.find((b) => b.id === botId);
    const model = bot && offlineModelFor(manifest, bot);
    const allowed =
      key === botId
        ? this.canReply(botId)
        : this.state.unreachable && this.state.ready.includes(botId);
    if (!computerId || !bot || !model || !allowed || this.state.live)
      throw new Error("offline_unavailable");
    const snapshot = await this.store.snapshot(computerId, botId);
    const stored = await this.deps.vault.get(computerId, model.grantId);
    if (!snapshot || !stored) throw new Error("offline_unavailable");
    const credential = decodeCredential(stored);
    const redact = offlineRedactor([credential.key, ...Object.values(credential.headers ?? {})]);
    let topic = this.state.topics[key];
    if (
      topic &&
      (topic.messages.length >= LOCAL_TOPIC_MESSAGES - 1 ||
        (topic.runnerReceipts?.length ?? 0) > 20)
    ) {
      await this.store.saveTopic(computerId, { ...topic, state: "closed" });
      topic = undefined;
    }
    const at = this.now().toISOString();
    const joinTopicId = topic
      ? undefined
      : (options.joinTopicId ??
        (options.groupId ? undefined : await this.currentTopic(computerId, botId)));
    topic ??= {
      id: this.uuid(),
      botId,
      grantId: model.grantId,
      providerId: model.providerId,
      modelId: model.modelId,
      createdAt: at,
      ...(options.groupId ? { groupId: options.groupId } : {}),
      ...(joinTopicId ? { joinTopicId } : {}),
      state: "open",
      messages: [],
      audit: [],
      memory: [],
      egress: [],
    };
    const user: LocalMessage = {
      clientId: this.uuid(),
      role: "user",
      content: truncate(text.trim()),
      status: "done",
      createdAt: at,
    };
    topic = { ...topic, messages: [...topic.messages, user] };
    await this.store.saveTopic(computerId, topic);
    const clientId = this.uuid();
    const controller = new AbortController();
    this.reply = controller;
    this.timeline = options.groupId ? [] : undefined;
    this.patch({
      topics: { ...this.state.topics, [key]: topic },
      live: {
        key,
        botId,
        topicId: topic.id,
        clientId,
        startedAt: this.now().toISOString(),
        text: "",
      },
    });
    const records = {
      audit: [...topic.audit],
      memory: [...topic.memory],
      egress: [...topic.egress],
      runnerReceipts: [...(topic.runnerReceipts ?? [])],
    };
    const handler = phoneDataHandler({
      ...this.deps.phone,
      prefs: () => readPhoneDataPrefs(this.deps.data, computerId),
      log: (entry) => appendPhoneDataLog(this.deps.data, computerId, entry),
    });
    const target = snapshot.runner?.boundary.location?.target;
    const current = () =>
      this.state.computerId === computerId &&
      this.deps.host.getSnapshot().devices.some((d) => d.id === computerId) &&
      !controller.signal.aborted;
    const runnerConnection = this.deps.runnerConnection;
    const durableTopic = topic;
    // Runner commands need someone confirming each one: only in a private chat.
    const runner =
      mode.kind === "chat" && !options.groupId && snapshot.runner && target && runnerConnection
        ? new OfflineRunnerTools({
            context: snapshot.runner,
            connect: (signal) => runnerConnection(computerId, target, signal),
            current,
            canStart: () => current() && this.state.unreachable,
            signal: controller.signal,
            redact,
            approve: (card, signal) =>
              this.approveRunner(
                { ...card, command: card.command && redact(card.command) },
                signal,
              ),
            output: (text) => {
              if (current())
                this.patch({ runnerOutput: { botId, text: redact(text).slice(-20000) } });
            },
            record: async (receipt) => {
              if (!this.deps.host.getSnapshot().devices.some((d) => d.id === computerId))
                throw new Error("offline_unpaired");
              const index = records.runnerReceipts.findIndex(
                (r) => r.clientId === receipt.clientId,
              );
              if (index < 0) {
                if (records.runnerReceipts.length >= 32)
                  throw new Error("offline_receipt_capacity");
                records.runnerReceipts.push(receipt);
              } else records.runnerReceipts[index] = receipt;
              const durable = { ...durableTopic, ...records };
              await this.store.saveTopic(computerId, durable);
              if (this.state.computerId === computerId)
                this.patch({ topics: { ...this.state.topics, [key]: durable } });
            },
          })
        : undefined;
    if (runner) this.runnerCleanup = () => runner.close();
    let result: Awaited<ReturnType<typeof runOfflineReply>>;
    let streamed = "";
    const sealed: string[] = [];
    this.groupRecords = options.groupId
      ? (rows) => {
          records.audit.push(...rows.audit.slice(0, Math.max(0, 200 - records.audit.length)));
          records.egress.push(...rows.egress.slice(0, Math.max(0, 200 - records.egress.length)));
        }
      : undefined;
    const fallback = this.fallbackTools({
      computerId,
      botId,
      key,
      mode,
      model,
      credential,
      ...(options.groupId ? { groupId: options.groupId } : {}),
      records,
    });
    const names = snapshot.tools
      .filter((t) => runner || !(OFFLINE_RUNNER_TOOLS as readonly string[]).includes(t.name))
      .map((t) => t.name);
    const tools = options.toolFilter ? options.toolFilter(names) : names;
    try {
      const judged = await this.judgeTurn(text, mode, tools, fallback, controller.signal);
      result =
        judged ??
        (await runOfflineReply({
          model: portableModel(model),
          apiKey: credential.key,
          ...(credential.headers ? { headers: credential.headers } : {}),
          snapshot,
          history: topic.messages,
          tools,
          ...(options.extraSystem ? { extraSystem: options.extraSystem } : {}),
          ...(options.extraTools ? { extraTools: options.extraTools } : {}),
          canContinue: () => this.state.unreachable && current(),
          signal: controller.signal,
          stream: this.deps.stream,
          run: async (name, args, signal) => {
            const onRunner = !!runner && (OFFLINE_RUNNER_TOOLS as readonly string[]).includes(name);
            if (this.state.live?.clientId === clientId)
              this.patch({ live: { ...this.state.live, tool: name, onRunner } });
            try {
              const extra = await options.extraRun?.(name, args, signal);
              if (extra) return { ...extra, text: redact(extra.text) };
              // A name this run was not given is refused by the portable policy below.
              const outcome =
                tools.includes(name) && isOfflineFallbackTool(name)
                  ? await runFallbackTool(fallback, name, args, signal)
                  : runner && onRunner
                    ? await runner.run(name, args, signal)
                    : await runOfflineTool(
                        {
                          handler,
                          canSeeImages: model.input.includes("image"),
                          audit: (entry) => {
                            if (records.audit.length < 200)
                              records.audit.push({
                                ...entry,
                                clientId: this.uuid(),
                                at: this.now().toISOString(),
                              });
                          },
                          propose: (entry) => {
                            if (records.memory.length < 20)
                              records.memory.push({
                                ...entry,
                                clientId: this.uuid(),
                                messageClientId: clientId,
                              });
                          },
                        },
                        name,
                        args,
                        signal,
                      );
              return { ...outcome, text: redact(outcome.text) };
            } finally {
              if (this.state.live?.clientId === clientId)
                this.patch({ live: { ...this.state.live, tool: undefined, onRunner: undefined } });
            }
          },
          onText: (value) => {
            streamed = [...sealed, redact(value)].filter(Boolean).join("\n\n");
            if (this.state.live?.clientId === clientId)
              this.patch({ live: { ...this.state.live, text: redact(value) } });
          },
          onPart: (value) => {
            sealed.push(redact(value));
            this.timeline?.push({
              clientId: this.uuid(),
              role: "assistant",
              content: truncate(redact(value)),
              status: "done",
              createdAt: this.now().toISOString(),
              botId,
            });
            if (this.state.live?.clientId === clientId)
              this.patch({ live: { ...this.state.live, parts: [...sealed], text: "" } });
          },
          onRequest: (messageCount) => {
            const entry = {
              clientId: this.uuid(),
              at: this.now().toISOString(),
              providerId: model.providerId,
              modelId: model.modelId,
              messageCount,
            };
            if (records.egress.length < 200) records.egress.push(entry);
            void this.store.appendLedger(computerId, { ...entry, botId }).catch(() => {
              // The ledger row is a courtesy display; the uploaded egress record is what counts.
            });
          },
        }));
    } catch {
      result = {
        status: controller.signal.aborted ? "aborted" : "error",
        text: streamed,
        ...(controller.signal.aborted ? {} : { errorCode: "provider_error" }),
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          costUsd: 0,
          requests: 0,
        },
        tools: [],
      };
    }
    let cleanupFailed = false;
    try {
      await runner?.close();
      this.runnerCleanup = undefined;
    } catch {
      // Persist the finished turn and retire its UI; the retained owner blocks the next run
      // until cleanup succeeds. Do not erase an execution receipt because transport close failed.
      cleanupFailed = true;
    }
    this.settleApproval?.(false);
    const assistant: LocalMessage = {
      clientId,
      role: "assistant",
      content: truncate(redact(result.text)),
      status: result.status,
      createdAt: this.now().toISOString(),
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      usage: result.usage,
      ...(result.tools.length ? { tools: result.tools } : {}),
      ...(result.question ? { question: result.question } : {}),
    };
    // Each model reply is its own message; the last one carries status, usage and question.
    // A group round keeps its own order: the coordinator's words and the members' replies.
    const timeline = this.timeline;
    this.timeline = undefined;
    this.groupRecords = undefined;
    const split = timeline
      ? (result.parts?.slice(sealed.length).filter((part) => part.text.trim()) ?? []).slice(-1)
      : (result.parts?.filter((part) => part.text.trim()) ?? []);
    // A topic holds at most LOCAL_TOPIC_MESSAGES; when the parts would not fit, keep one message.
    const parts =
      topic.messages.length + split.length <= LOCAL_TOPIC_MESSAGES ? split : split.slice(-1);
    const earlier: LocalMessage[] =
      parts.length > 1
        ? parts.slice(0, -1).map((part) => ({
            clientId: this.uuid(),
            role: "assistant",
            content: truncate(redact(part.text)),
            status: "done",
            createdAt: this.now().toISOString(),
            ...(part.tools.length ? { tools: part.tools } : {}),
          }))
        : [];
    const last = parts.length > 1 || timeline ? parts.at(-1) : undefined;
    // When the parts were collapsed for space, the joined text (result.text) stays the reply.
    const reply: LocalMessage = last
      ? {
          ...assistant,
          content: truncate(redact(last.text)),
          ...(last.tools.length ? { tools: last.tools } : { tools: undefined }),
        }
      : timeline
        ? { ...assistant, content: "" }
        : assistant;
    if (options.groupId) reply.botId = botId;
    if (!reply.tools) delete reply.tools;
    const finished: LocalTopic = {
      ...topic,
      ...records,
      messages: [
        ...topic.messages,
        ...(timeline ?? earlier).slice(
          0,
          Math.max(0, LOCAL_TOPIC_MESSAGES - topic.messages.length - 1),
        ),
        reply,
      ],
      ...(options.closeAfter ? { state: "closed" as const } : {}),
    };
    await this.store.saveTopic(computerId, finished);
    if (this.reply === controller) this.reply = undefined;
    if (this.state.computerId === computerId)
      this.patch({
        runnerApproval: undefined,
        runnerOutput: undefined,
        topics: options.closeAfter
          ? Object.fromEntries(Object.entries(this.state.topics).filter(([id]) => id !== key))
          : { ...this.state.topics, [key]: finished },
        ...(options.closeAfter ? { waiting: this.state.waiting + 1 } : {}),
        live: undefined,
        ledger: await this.store.ledger(computerId),
      });
    if (cleanupFailed) throw new Error("offline_runner_cleanup_failed");
    // The computer came back during the reply: hand the topic over now.
    if (this.deps.host.getSnapshot().status === "online") void this.sync();
    return reply;
  }
  respondRunnerApproval(id: string, approved: boolean) {
    if (this.state.runnerApproval?.id === id) this.settleApproval?.(approved);
  }
  private approveRunner(card: RunnerApproval, signal: AbortSignal): Promise<boolean> {
    if (this.settleApproval || signal.aborted || !this.state.unreachable)
      return Promise.resolve(false);
    return new Promise((resolve) => {
      let finished = false;
      const done = (approved: boolean) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancelled);
        this.settleApproval = undefined;
        this.patch({ runnerApproval: undefined });
        resolve(approved);
      };
      const cancelled = () => done(false);
      const timer = setTimeout(cancelled, 60000);
      this.settleApproval = done;
      this.patch({ runnerApproval: card });
      signal.addEventListener("abort", cancelled, { once: true });
      if (signal.aborted) cancelled();
    });
  }
  abort(clientId?: string) {
    if (clientId === undefined || this.state.live?.clientId === clientId) this.reply?.abort();
  }

  // ---- Standing in for the hosts: fallback tools, the queue, groups and routines ----

  private fallbackTools(input: {
    computerId: string;
    botId: string;
    key: string;
    mode: FallbackMode;
    model: OfflineModel;
    credential: { key: string; headers?: Record<string, string> };
    groupId?: string;
    records: { audit: LocalTopic["audit"]; egress: LocalTopic["egress"] };
  }): FallbackToolDeps {
    const { computerId, botId, key, mode, model, credential, records } = input;
    const source = input.groupId ? "group" : mode.kind === "routine" ? "routine" : "chat";
    return {
      botId,
      mode,
      ...(this.state.fallback ? { data: this.state.fallback } : {}),
      ...(this.todos ? { todos: this.todos } : {}),
      routineResults: () => this.routineResults(computerId),
      search: {
        native: async (query, signal) => {
          const entry = {
            clientId: this.uuid(),
            at: this.now().toISOString(),
            providerId: model.providerId,
            modelId: model.modelId,
            messageCount: 1,
          };
          // The query goes to the Bot's own vendor like the chat does: the same privacy ledger.
          if (records.egress.length < 200) records.egress.push(entry);
          return nativeSearch(
            {
              model: portableModel(model),
              apiKey: credential.key,
              ...(credential.headers ? { headers: credential.headers } : {}),
              stream: this.deps.stream,
              language: this.deps.language?.() ?? "en",
            },
            query,
            signal,
          );
        },
        key: async () => {
          const index = await this.fallbackStore.searchIndex(computerId);
          if (!index || !this.state.fallback?.search.shared) return undefined;
          const value = await this.deps.vault.get(computerId, SEARCH_KEY_SLOT);
          return value ? { provider: index.provider, key: value } : undefined;
        },
        run: keySearch,
      },
      fetchPage,
      approve: (card, signal) => this.approveFallback(key, card, signal),
      reminder: (value) => this.addReminder(computerId, botId, value),
      draft: async (value) => {
        await this.fallbackStore.updateDrafts(computerId, (rows) => [
          ...rows,
          {
            clientId: this.uuid(),
            botId,
            title: value.title,
            text: value.text,
            createdAt: this.now().toISOString(),
          },
        ]);
      },
      queue: (value) =>
        this.enqueueTask(computerId, {
          ...value,
          ...(input.groupId ? { groupId: input.groupId } : { botId }),
          source,
        }),
      audit: (entry) => {
        if (records.audit.length < 200)
          records.audit.push({ ...entry, clientId: this.uuid(), at: this.now().toISOString() });
      },
    };
  }
  /** The Tasks tab's last online copy: routine results and when they were read. */
  private async routineResults(computerId: string) {
    const cached = TaskCenterSchema.safeParse(
      await this.deps.data.get(`cache:${computerId}:tasks`).catch(() => undefined),
    );
    if (!cached.success) return { rows: [] };
    return {
      ...(cached.data.syncedAt ? { at: cached.data.syncedAt } : {}),
      rows: cached.data.routines.map((run) => ({
        name: run.taskName ?? "",
        status: run.status,
        at: run.finishedAt ?? run.startedAt,
        summary: run.summary,
      })),
    };
  }
  /**
   * The judgment seam: when a judge says the phone cannot do this at all, the queue card comes
   * at once and no model call is made. Without a judge, or if it fails, the model decides.
   */
  private async judgeTurn(
    text: string,
    mode: FallbackMode,
    tools: readonly string[],
    fallback: FallbackToolDeps,
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<typeof runOfflineReply>> | undefined> {
    const judge = this.deps.judge;
    if (!judge || !tools.includes("queue_for_host")) return undefined;
    const verdict = await judge(
      { text, kind: mode.kind === "routine" ? "routine" : "message", tools },
      signal,
    ).catch(() => undefined);
    if (verdict?.verdict !== "cannot") return undefined;
    const outcome = await runFallbackTool(
      fallback,
      "queue_for_host",
      { task: Array.from(text).slice(0, 1000).join(""), needs: verdict.needs.slice(0, 8) },
      signal,
    );
    const words = this.deps.text?.(
      outcome.isError ? "fallbackQueuedDeclined" : "fallbackQueuedReply",
    );
    return {
      status: "done",
      text: words ?? "",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        costUsd: 0,
        requests: 0,
      },
      tools: [outcome.record],
    };
  }
  respondFallbackApproval(id: string, approved: boolean) {
    if (this.state.fallbackApproval?.id === id) this.settleApproval?.(approved);
  }
  private approveFallback(
    key: string,
    card: FallbackApproval,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (this.settleApproval || signal.aborted || !this.state.unreachable)
      return Promise.resolve(false);
    return new Promise((resolve) => {
      let finished = false;
      const done = (approved: boolean) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", cancelled);
        this.settleApproval = undefined;
        this.patch({ fallbackApproval: undefined });
        resolve(approved);
      };
      const cancelled = () => done(false);
      // Longer than a runner command's: the person may be reading what a queued task needs.
      const timer = setTimeout(cancelled, 120_000);
      this.settleApproval = done;
      this.patch({ fallbackApproval: { id: this.uuid(), key, card } });
      signal.addEventListener("abort", cancelled, { once: true });
      if (signal.aborted) cancelled();
    });
  }
  private async enqueueTask(
    computerId: string,
    input: {
      task: string;
      where?: string;
      needs: QueueNeed[];
      botId?: string;
      groupId?: string;
      source: QueueItem["source"];
    },
  ) {
    const queue = await this.fallbackStore.updateQueue(computerId, (items) => [
      ...items,
      {
        clientId: this.uuid(),
        ...(input.botId ? { botId: input.botId } : {}),
        ...(input.groupId ? { groupId: input.groupId } : {}),
        task: input.task,
        ...(input.where ? { where: input.where } : {}),
        needs: input.needs,
        source: input.source,
        createdAt: this.now().toISOString(),
        state: "waiting",
      },
    ]);
    if (this.state.computerId === computerId) this.patch({ queue });
  }
  /** The person changed their mind about a queued task (before a host took it). */
  async cancelQueued(clientId: string) {
    const computerId = this.state.computerId;
    if (!computerId) return;
    const queue = await this.fallbackStore.updateQueue(computerId, (items) =>
      items.map((item) =>
        item.clientId === clientId && item.state !== "sent"
          ? { ...item, state: "cancelled" as const }
          : item,
      ),
    );
    this.patch({ queue });
  }
  /** Hand them over now instead of after the countdown. */
  releaseNow() {
    clearTimeout(this.releaseTimer);
    void this.handOver();
  }
  /**
   * A host is back: queued tasks start after a short countdown the person can cancel, then go
   * out as ordinary messages, so the host applies its own checks and approvals to each.
   */
  private releaseQueue() {
    const computerId = this.state.computerId;
    if (!computerId || !this.deps.host.send) return;
    const startAt = new Date(this.now().getTime() + QUEUE_RELEASE_MS).toISOString();
    void this.fallbackStore
      .updateQueue(computerId, (items) =>
        items.map((item) =>
          item.state === "waiting" ? { ...item, state: "starting" as const, startAt } : item,
        ),
      )
      .then((queue) => {
        if (this.state.computerId !== computerId) return;
        this.patch({ queue });
        if (!queue.some((item) => item.state === "starting")) return;
        clearTimeout(this.releaseTimer);
        this.releaseTimer = setTimeout(() => void this.handOver(), QUEUE_RELEASE_MS);
      })
      .catch(() => {
        // The queue stays as it was; the next sync tries again.
      });
  }
  private async handOver() {
    const computerId = this.state.computerId;
    const send = this.deps.host.send;
    if (!computerId || !send || this.deps.host.getSnapshot().status !== "online") return;
    for (const item of await this.fallbackStore.queue(computerId)) {
      if (item.state !== "starting") continue;
      const target = item.groupId
        ? this.state.fallback?.groups.find((group) => group.id === item.groupId)?.topicId
        : item.botId
          ? await this.currentTopic(computerId, item.botId)
          : undefined;
      if (!target) continue;
      const text = queuedMessage(item);
      try {
        await send(
          item.groupId
            ? { groupId: item.groupId, topicId: target }
            : { botId: item.botId, topicId: target },
          text,
          item.clientId,
        );
      } catch {
        // Still "starting": the next time the host is back it is offered again.
        continue;
      }
      const queue = await this.fallbackStore.updateQueue(computerId, (items) =>
        items.map((row) =>
          row.clientId === item.clientId ? { ...row, state: "sent" as const } : row,
        ),
      );
      if (this.state.computerId === computerId) this.patch({ queue });
    }
  }
  private async addReminder(
    computerId: string,
    botId: string,
    input: { text: string; at: string },
  ) {
    const id = this.uuid();
    await this.fallbackStore.updateReminders(computerId, (items) => [
      ...items,
      { id, botId, text: input.text, at: input.at, synced: false },
    ]);
    await this.deps.notifier
      ?.schedule(
        reminderNotice(id),
        { title: this.deps.text?.("fallbackReminderTitle") ?? "", body: input.text },
        new Date(input.at),
        { screen: "chat", kind: "bot", id: botId },
        computerId,
      )
      .catch(() => {
        // Without the system notice the reminder still becomes a dated to-do on sync.
      });
  }
  /**
   * No host is reachable: announce the routines due meanwhile with "tap to run" notices (a host
   * that is away cannot send its wake push), and run the ones already due while the app is open.
   */
  private async standIn() {
    const computerId = this.state.computerId;
    const notifier = this.deps.notifier;
    if (!computerId) return;
    if (notifier)
      for (const { routine, due } of upcoming(this.state.fallback, this.now().getTime()))
        await notifier
          .schedule(
            routineNotice(routine.id, due),
            {
              title: this.deps.text?.("fallbackRoutineDueTitle", { name: routine.name }) ?? "",
              body: this.deps.text?.("fallbackRoutineDueBody") ?? "",
            },
            new Date(due),
            { screen: "chat", kind: "bot", id: routine.botId },
            computerId,
          )
          .catch(() => {
            // Opening the app still runs what is due; the notice only brings the person here.
          });
    clearInterval(this.routineTimer);
    this.routineTimer = setInterval(() => void this.runDue(), 60_000);
    void this.runDue();
  }
  private standDown() {
    clearInterval(this.routineTimer);
    this.routineTimer = undefined;
    const computerId = this.state.computerId;
    if (computerId) void this.cancelNotices(computerId, true);
  }
  /** Routine notices are only for while no host is there; reminders stay until they fire. */
  private async cancelNotices(computerId: string, routinesOnly = false) {
    const notifier = this.deps.notifier;
    if (!notifier) return;
    const data = await this.fallbackStore.fallback(computerId).catch(() => undefined);
    const ids = [
      ...(data?.routines ?? []).flatMap((routine) =>
        routine.due.map((due) => routineNotice(routine.id, due)),
      ),
      ...(routinesOnly
        ? []
        : (await this.fallbackStore.reminders(computerId).catch(() => [])).map((row) =>
            reminderNotice(row.id),
          )),
    ];
    for (const id of ids)
      await notifier.cancel(id).catch(() => {
        // A notice that already fired or was never scheduled has nothing to cancel.
      });
  }
  /** One due routine at a time, never while another reply runs here. */
  private async runDue() {
    const computerId = this.state.computerId;
    if (!computerId || !this.state.unreachable || this.state.live || this.sending) return;
    const runs = await this.fallbackStore.runs(computerId);
    // Due times after the last moment a host answered; earlier ones were the host's to run.
    const since = (await this.fallbackStore.lastOnline(computerId)) ?? this.now().getTime();
    const [next] = dueRuns(this.state.fallback, runs, since, this.now().getTime());
    if (!next) return;
    const { routine, due } = next;
    const record = async (status: PhoneRoutineRun["status"], rerun?: PhoneRoutineRun["rerun"]) => {
      const phoneRuns = await this.fallbackStore.updateRuns(computerId, (items) => [
        ...items.filter((item) => item.key !== runKey(routine.id, due)),
        {
          key: runKey(routine.id, due),
          routineId: routine.id,
          botId: routine.botId,
          name: routine.name,
          due,
          ranAt: this.now().toISOString(),
          status,
          ...(rerun ? { rerun } : {}),
        },
      ]);
      if (this.state.computerId === computerId) this.patch({ phoneRuns });
    };
    // A workflow, or a Bot that cannot answer here: missed, offered again once a host is back.
    if (routine.workflow || !this.state.ready.includes(routine.botId)) {
      await record("missed", "offered");
      return;
    }
    const rules = this.state.fallback?.rules;
    const queued = this.state.queue.length;
    try {
      const reply = await this.turn({
        key: `routine:${routine.id}`,
        botId: routine.botId,
        text: this.deps.text?.("fallbackRoutineRunLabel", { name: routine.name }) ?? routine.name,
        mode: { kind: "routine", autoApprove: routine.autoApprove },
        joinTopicId: routine.topicId,
        extraSystem: `${fill(rules?.routine ?? "", { routine: routine.name })}\n\n${routine.instructions}`,
        toolFilter: routineTools,
        closeAfter: true,
      });
      await record(
        reply.status !== "done" ? "failed" : this.state.queue.length > queued ? "partial" : "ran",
      );
    } catch {
      // Busy or no longer possible (a host came back): the next check tries again if still due.
    }
  }
  /** Missed workflow runs the person asked to run again, once a host is back. */
  private async rerunMissed(computerId: string, signal: AbortSignal) {
    const runs = await this.fallbackStore.runs(computerId);
    for (const run of runs) {
      if (run.rerun !== "requested") continue;
      signal.throwIfAborted();
      if (!this.deps.host.runRoutine) return;
      await this.deps.host.runRoutine(run.routineId, signal);
      await this.fallbackStore.updateRuns(computerId, (items) =>
        items.map((item) => (item.key === run.key ? { ...item, rerun: "done" as const } : item)),
      );
    }
  }
  /** "Run it again when a host is back" on a missed routine. */
  async requestRerun(key: string) {
    const computerId = this.state.computerId;
    if (!computerId) return;
    const phoneRuns = await this.fallbackStore.updateRuns(computerId, (items) =>
      items.map((item) =>
        item.key === key && item.rerun === "offered"
          ? { ...item, rerun: "requested" as const }
          : item,
      ),
    );
    this.patch({ phoneRuns });
    if (this.deps.host.getSnapshot().status === "online") void this.sync();
  }
  /**
   * A message to a group while no host is reachable: its coordinator plans on the phone and hands
   * steps to members with their own snapshots and models. An external agent member is reported
   * unavailable, so the coordinator reassigns its step or queues it for a host.
   */
  sendGroup(groupId: string, text: string) {
    const entry = this.groupFallback(groupId);
    const rules = this.state.fallback?.rules;
    if (entry?.state !== "ready" || !rules) return Promise.reject(new Error("offline_unavailable"));
    const { group } = entry;
    const ready = new Set(this.state.ready);
    const members = group.members
      .filter((member) => member.botId !== group.coordinatorId)
      .map((member) =>
        member.agent || !ready.has(member.botId)
          ? `${member.name}（现在不可用 / unavailable now）`
          : member.name,
      )
      .join("、");
    return this.turn({
      key: `group:${groupId}`,
      botId: group.coordinatorId,
      text,
      mode: { kind: "chat" },
      groupId,
      joinTopicId: group.topicId,
      extraSystem: fill(rules.group, { group: group.name, members }),
      extraTools: [offlineAssignStepDefinition()],
      extraRun: (name, args, signal) =>
        name === OFFLINE_GROUP_TOOL
          ? this.assignStep(group, args, signal)
          : Promise.resolve(undefined),
    });
  }
  private async assignStep(
    group: OfflineFallbackData["groups"][number],
    args: unknown,
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    const record = (outcome: string) => ({ name: OFFLINE_GROUP_TOOL, outcome });
    const parsed = OfflineAssignStepSchema.safeParse(args);
    if (!parsed.success)
      return {
        text: "assign_step: invalid arguments",
        isError: true,
        record: record("invalid_arguments"),
      };
    const wanted = parsed.data.member.trim().toLowerCase();
    const member = group.members.find(
      (row) => row.botId !== group.coordinatorId && row.name.trim().toLowerCase() === wanted,
    );
    const computerId = this.state.computerId;
    const manifest = this.state.manifest;
    const bot = member && manifest?.bots.find((row) => row.id === member.botId);
    const model = bot && offlineModelFor(manifest, bot);
    if (!member)
      return {
        text: "没有这个成员 / No such member",
        isError: true,
        record: record("unknown_member"),
      };
    if (member.agent || !computerId || !bot || !model || !this.state.ready.includes(member.botId))
      return {
        text: `${member.name} 现在不可用（外部 Agent 或没有同步到手机的成员只能在主机上做）。改派给别的成员，或用 queue_for_host 排队给主机。 / ${member.name} is unavailable now (external agents and members not synced to the phone run only on a host). Give the step to another member, or queue it for a host with queue_for_host.`,
        isError: true,
        record: record("member_unavailable"),
      };
    const snapshot = await this.store.snapshot(computerId, member.botId);
    const stored = await this.deps.vault.get(computerId, model.grantId);
    if (!snapshot || !stored)
      return {
        text: `${member.name} unavailable now`,
        isError: true,
        record: record("member_unavailable"),
      };
    const credential = decodeCredential(stored);
    const redact = offlineRedactor([credential.key, ...Object.values(credential.headers ?? {})]);
    const live = this.state.live;
    if (live) this.patch({ live: { ...live, member: member.botId } });
    const records = { audit: [] as LocalTopic["audit"], egress: [] as LocalTopic["egress"] };
    const fallback = this.fallbackTools({
      computerId,
      botId: member.botId,
      key: live?.key ?? `group:${group.id}`,
      mode: { kind: "chat" },
      model,
      credential,
      groupId: group.id,
      records,
    });
    // Members work with the phone's own tools only; runner commands stay in private chats.
    const tools = snapshot.tools
      .map((tool) => tool.name)
      .filter(
        (name) =>
          !(OFFLINE_RUNNER_TOOLS as readonly string[]).includes(name) && name !== "ask_user",
      );
    const step: LocalMessage = {
      clientId: this.uuid(),
      role: "user",
      content: truncate(parsed.data.step),
      status: "done",
      createdAt: this.now().toISOString(),
    };
    const result = await runOfflineReply({
      model: portableModel(model),
      apiKey: credential.key,
      ...(credential.headers ? { headers: credential.headers } : {}),
      snapshot,
      history: [step],
      tools,
      extraSystem: fill(this.state.fallback?.rules.member ?? "", { group: group.name }),
      canContinue: () => this.state.unreachable,
      signal,
      stream: this.deps.stream,
      run: async (name, toolArgs, toolSignal) => {
        const outcome = isOfflineFallbackTool(name)
          ? await runFallbackTool(fallback, name, toolArgs, toolSignal)
          : await runOfflineTool(
              {
                handler: phoneDataHandler({
                  ...this.deps.phone,
                  prefs: () => readPhoneDataPrefs(this.deps.data, computerId),
                  log: (entry) => appendPhoneDataLog(this.deps.data, computerId, entry),
                }),
                canSeeImages: model.input.includes("image"),
                audit: fallback.audit,
                propose: () => {
                  // A member's step proposes no memory: the coordinator's topic owns the round.
                },
              },
              name,
              toolArgs,
              toolSignal,
            );
        return { ...outcome, text: redact(outcome.text) };
      },
      onText: () => undefined,
      onRequest: (messageCount) => {
        if (records.egress.length < 200)
          records.egress.push({
            clientId: this.uuid(),
            at: this.now().toISOString(),
            providerId: model.providerId,
            modelId: model.modelId,
            messageCount,
          });
      },
    }).catch(() => undefined);
    const current = this.state.live;
    if (current?.member) this.patch({ live: { ...current, member: undefined } });
    const text = redact(result?.text ?? "");
    this.timeline?.push({
      clientId: this.uuid(),
      role: "assistant",
      content: truncate(text || "…"),
      status: result?.status ?? "error",
      createdAt: this.now().toISOString(),
      botId: member.botId,
      ...(result?.errorCode ? { errorCode: result.errorCode } : {}),
      ...(result?.usage ? { usage: result.usage } : {}),
      ...(result?.tools.length ? { tools: result.tools } : {}),
    });
    this.groupRecords?.(records);
    return {
      text: text || `${member.name} 没有完成这一步 / ${member.name} did not finish this step`,
      isError: result?.status !== "done",
      record: record(result?.status === "done" ? "allowed" : "member_failed"),
    };
  }
}
/** What a host receives for a queued task: the task, where and what it needs. */
function queuedMessage(item: QueueItem) {
  return [item.task, item.where ? `(${item.where})` : ""].filter(Boolean).join(" ");
}
