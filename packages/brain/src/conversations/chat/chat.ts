// Manages chat admission, conversation selection and durable runs.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AgentRuntime } from "@pibot/agent";
import type { Logger } from "@pibot/observability";
import {
  type AgentErrorCode,
  type AttachmentInput,
  type Bot,
  type ChatAdditionMode,
  type DraftTopicOptions,
  type ExecutionMode,
  type FolderSelection,
  type KernelEvents,
  type KernelMethodParams,
  type KernelMethodResults,
  type KernelMethods,
  type Message,
  type ModelOverride,
  type Peer,
  RpcError,
  RpcErrorCodes,
  type RunOriginRecord,
  type SpokenInput,
} from "@pibot/protocol-base";
import {
  AuditRepo,
  BotsRepo,
  ChatAdditionsRepo,
  ConversationsRepo,
  DispatchModelRoutesRepo,
  GroupEventsRepo,
  GroupTasksRepo,
  GroupTopicsRepo,
  MessagesRepo,
  RunsRepo,
  SettingsRepo,
  TopicFoldersRepo,
  TopicsRepo,
  transaction,
} from "@pibot/storage";
import { abortable } from "../../core/abort.ts";
import {
  assertDraftYoloSupported,
  type DraftYoloCommit,
  enableDraftConversationYolo,
} from "../../core/draft-yolo.ts";
import { activeGroup } from "../../core/group-access.ts";
import { resolvePersonaLanguage } from "../../core/personas/language.ts";
import type { BrainRedactor } from "../../core/privacy.ts";
import type { LocalService } from "../../local-service.ts";
import {
  type DispatchTopicOptions,
  verifyDispatchFolder,
} from "../../resources/workplaces/dispatch-folder.ts";
import { attachmentModelForBot, validateImageInputs } from "../../runtime/media/image-preflight.ts";
import {
  topicModel,
  validateModelOverride,
  withModelOverride,
} from "../../runtime/models/run-model.ts";
import { republishQueuedWorkflows } from "../../runtime/queue/queued-recovery.ts";
import { RunQueue } from "../../runtime/queue/run-queue.ts";
import type { WorkflowRun } from "../../runtime/workflows/workflow-prepare.ts";
import { workflowUserText } from "../../runtime/workflows/workflow-text.ts";
import type { AttachmentHost } from "../attachments/attachment-types.ts";
import { AttachmentService, type PreparedAttachments } from "../attachments/attachments.ts";
import { ChatAdditionService } from "./chat-additions.ts";
import { quotedAttachmentIds, quotedPrompt, resolveMessageQuote } from "./message-quote.ts";
import { slashHelpText } from "./slash-help.ts";
import { type UserMessageDisplay, userMessageUsage } from "./user-message-display.ts";

type BusinessPeer = Peer<typeof KernelMethods, typeof KernelEvents>;

export interface SendTicket {
  deadline: number;
  controller: AbortController;
  runId?: string;
}

/** How long a spoken answer to a question may be on its way, and a stop for it is remembered. */
const ANSWER_LIFE_MS = 35_000;

export class ChatService {
  /**
   * Sends from conversation mode still being accepted (their entry in `preparing`), with the run
   * that had been stopped before they were said.
   */
  private readonly spokenSends = new WeakMap<AbortController, string | undefined>();
  /** Group messages still being prepared have no run a stop could name. */
  stopGroupPreparation?: (groupId: string, conversationId: string) => void;
  stopGroupPlans?: (groupId: string, conversationId: string) => void;
  // A stop can overtake the spoken answer to a question, in a queue or while content is locked.
  private readonly stoppedAnswers = new Set<string>();
  private refuseAnswersThrough = 0;
  readonly queue: RunQueue;
  abortRoutine?: (runId: string) => Promise<boolean>;
  retiring?: (botId: string) => Promise<void>;
  private readonly retired = new Set<string>();
  private readonly preparing = new Map<string, AbortController>();
  private readonly preflights = new Map<Promise<unknown>, string>();
  private readonly additions: ChatAdditionService;
  private openedConversation?: string;
  private stopping = false;
  private readonly bots: BotsRepo;
  private readonly conversations: ConversationsRepo;
  private readonly messages: MessagesRepo;
  private readonly settings: SettingsRepo;
  readonly attachments: AttachmentService;
  private readonly shutdown = new AbortController();

  constructor(
    private readonly db: DatabaseSync,
    readonly dataDir: string,
    private readonly agent: AgentRuntime,
    private readonly peer: BusinessPeer,
    readonly logger: Logger,
    private readonly redactor: BrainRedactor,
    attachmentHost?: AttachmentHost,
    readonly local?: LocalService,
    private readonly requireCredentials?: (provider: string) => Promise<void>,
    originHooks?: {
      requestOrigin: () => RunOriginRecord | undefined;
      runDetached: (action: () => void) => void;
    },
  ) {
    this.bots = new BotsRepo(db);
    this.conversations = new ConversationsRepo(db);
    this.messages = new MessagesRepo(db);
    this.settings = new SettingsRepo(db);
    this.attachments = new AttachmentService(
      db,
      dataDir,
      attachmentHost,
      local ? () => local.office : undefined,
      logger,
    );
    this.queue = new RunQueue({
      db,
      dataDir,
      agent,
      peer,
      logger,
      redactor,
      local,
      language: () => this.language(),
      isOpen: (id) => this.openedConversation === id,
      requestOrigin: originHooks?.requestOrigin,
      runDetached: originHooks?.runDetached,
    });
    this.queue.preparing = (botId, conversationId) =>
      this.preparing.has(`${botId}:${conversationId}`);
    this.queue.botPreparing = (botId) =>
      [...this.preflights.values()].includes(botId) ||
      [...this.preparing.keys()].some((key) => key.startsWith(`${botId}:`));
    local?.tasks.attachQueue(this.queue);
    local?.background.continuation.attach(this);
    this.additions = new ChatAdditionService({
      db,
      agent,
      peer,
      logger,
      redactor,
      queue: this.queue,
      local,
      attachments: this.attachments,
      preparing: this.preparing,
      preflights: this.preflights,
      retired: this.retired,
      shutdown: this.shutdown.signal,
      language: () => this.language(),
      isStopping: () => this.stopping || !this.interactive,
    });
  }

  private language() {
    return resolvePersonaLanguage(
      this.settings.get().language,
      Intl.DateTimeFormat().resolvedOptions().locale,
    );
  }

  private interactive = true;
  topicBusy(botId: string, topicId: string) {
    return this.preparing.has(`${botId}:${topicId}`) || this.queue.topicBusy(topicId);
  }
  /** Persisted work is checked separately when a caller needs to match a whole import. */
  hasBusyTopic(matches: (topicId: string) => boolean) {
    for (const key of this.preparing.keys())
      if (matches(key.slice(key.lastIndexOf(":") + 1))) return true;
    return this.queue.hasBusyTopic(matches);
  }
  async changeTopicWorkplace<T>(botId: string, topicId: string, action: () => Promise<T>) {
    if (this.preparing.has(`${botId}:${topicId}`))
      throw new RpcError(-32011, "topic_workplace_busy");
    return this.queue.changeTopic(topicId, action);
  }
  admitInteractive(connected: boolean) {
    this.interactive = connected;
    if (!connected) this.local?.computerUse?.appChoices?.stop();
    this.queue.interactive = connected;
  }
  async drainInteractive() {
    this.admitInteractive(false);
    for (const controller of this.preparing.values()) controller.abort();
    await Promise.allSettled([...this.preflights.keys()]);
    await this.queue.drainInteractive();
  }

  withTopicOperation<T>(
    botId: string,
    conversationId: string,
    action: (signal: AbortSignal) => Promise<T>,
  ) {
    const pending = this.changeTopicWorkplace(botId, conversationId, async () => {
      if (this.stopping || !this.interactive || this.retired.has(botId))
        throw new RpcError(-32001, "chat_unavailable");
      if (
        this.preparing.size >= 128 ||
        [...this.preparing.keys()].filter((key) => key.startsWith(`${botId}:`)).length >= 16
      )
        throw new RpcError(-32011, "compaction_busy");
      const key = `${botId}:${conversationId}`;
      const controller = new AbortController();
      this.preparing.set(key, controller);
      try {
        return await action(AbortSignal.any([controller.signal, this.shutdown.signal]));
      } finally {
        if (this.preparing.get(key) === controller) this.preparing.delete(key);
      }
    });
    this.preflights.set(pending, botId);
    void pending
      .finally(() => this.preflights.delete(pending))
      .catch(() => {
        // The RPC caller receives the original refusal; tracking only retains cleanup ownership.
      });
    return pending;
  }

  async setTopicModel(
    conversationId: string,
    override: ModelOverride | null,
    request?: AbortSignal,
  ) {
    const target = () => {
      const topic = this.conversations.get(conversationId);
      if (!topic || topic.archivedAt || topic.readOnly || this.conversations.isInternal(topic.id))
        throw new RpcError(RpcErrorCodes.invalidParams, "model_override_topic_unavailable");
      let botId = topic.botId;
      if (topic.groupId) {
        const group = activeGroup(this.db, topic.groupId, undefined, topic.id);
        if (override && new GroupTopicsRepo(this.db).isAcp(group.id, topic.threadOf ?? topic.id))
          throw new RpcError(RpcErrorCodes.unsupported, "model_override_external_agent");
        botId =
          topic.kind === "thread"
            ? (new GroupTasksRepo(this.db, (text) => this.redactor.redact(text)).forThread(topic.id)
                ?.assigneeBotId ?? null)
            : group.coordinatorBotId;
      }
      const bot = botId ? this.bots.get(botId) : undefined;
      if (!bot || bot.archivedAt)
        throw new RpcError(RpcErrorCodes.invalidParams, "model_override_topic_unavailable");
      return { topic, bot };
    };
    const { topic, bot } = target();
    const signal = AbortSignal.any([
      this.shutdown.signal,
      AbortSignal.timeout(25_000),
      ...(request ? [request] : []),
    ]);
    const validated = override
      ? await validateModelOverride(
          {
            agent: this.agent,
            credentials: this.requireCredentials,
            images: this.local?.imageProvider,
          },
          bot,
          override,
          () => this.conversations.hasImages(conversationId),
          signal,
        )
      : null;
    const normalized = validated?.override ?? null;
    signal.throwIfAborted();
    const result = transaction(this.db, () => {
      const current = target();
      if (
        current.bot.id !== bot.id ||
        current.bot.kind !== bot.kind ||
        current.bot.category !== bot.category ||
        JSON.stringify(current.topic.modelOverride) !== JSON.stringify(topic.modelOverride)
      )
        throw new RpcError(RpcErrorCodes.busy, "model_override_changed");
      this.conversations.setTopicModel(conversationId, normalized);
      new DispatchModelRoutesRepo(this.db).clear(conversationId, "topic");
      new AuditRepo(this.db, this.redactor).append({
        botId: bot.id,
        kind: "topic.model_override",
        summary: override
          ? "Topic model set / 已设置话题模型"
          : "Topic model cleared / 已恢复话题模型",
        detail: {
          actor: "user",
          conversationId,
          groupId: topic.groupId ?? undefined,
          reasonCode: override ? "set" : "clear",
          ...(normalized && { providerId: normalized.provider, modelId: normalized.id }),
          thinkingLevel: normalized?.thinkingLevel,
        },
      });
      return this.conversations.get(conversationId) ?? topic;
    });
    if (topic.groupId)
      this.peer.emit("groups.changed", { groupId: topic.groupId, reason: "updated" });
    this.peer.emit("sidebar.changed", {
      conversationKey: topic.groupId ? `group:${topic.groupId}` : `dm:${bot.id}`,
    });
    return result;
  }

  private error(
    runId: string,
    messageId: string,
    code: AgentErrorCode,
    route?: { botId: string; conversationId?: string },
  ) {
    this.peer.emit("chat.error", {
      ...route,
      runId,
      messageId,
      code,
      message: code,
    });
  }

  async sendLocalReply(
    params: KernelMethodParams["chat.send"],
    request: { command?: string } | { topicId: string; body: string },
    display: UserMessageDisplay,
    requestSignal: AbortSignal,
  ): Promise<KernelMethodResults["chat.send"] | undefined> {
    const local = this.local;
    if (
      !local ||
      params.attachments?.length ||
      params.attachmentIds?.length ||
      params.imageGeneration
    )
      return undefined;
    if (this.stopping || !this.interactive)
      throw new RpcError(-32001, "Interactive client unavailable");
    const {
      groupId,
      threadId,
      topicId,
      newTopic,
      initialMode,
      workplace,
      draftOptions,
      replyToMessageId,
    } = params;
    if (draftOptions && !newTopic) throw new RpcError(-32602, "Draft options require a new topic");
    assertDraftYoloSupported(local, draftOptions);
    const lookup = (id: string) => {
      const bot = this.bots.get(id);
      return bot && !bot.archivedAt && !this.retired.has(id) ? bot : undefined;
    };
    let bots: Bot[];
    let speaker: Bot;
    let conversationId: string | undefined;
    let quote: ReturnType<typeof resolveMessageQuote>;
    if (groupId) {
      const group = activeGroup(this.db, groupId, undefined, threadId ?? topicId);
      if (topicId && topicId !== (threadId ?? group.conversationId))
        throw new RpcError(-32602, "group_topic_stale");
      conversationId = threadId ?? group.conversationId;
      const task = threadId
        ? new GroupTasksRepo(this.db, (text) => text).forThread(threadId)
        : undefined;
      if (threadId && (!task || task.groupId !== groupId))
        throw new RpcError(-32602, "Task is missing");
      quote = resolveMessageQuote(
        this.db,
        replyToMessageId,
        { groupId, conversationId },
        this.redactor,
      );
      const scopedId = task?.assigneeBotId ?? quote?.botId;
      const bot = lookup(scopedId ?? group.coordinatorBotId);
      if (!bot) throw new RpcError(-32602, "Unknown active Bot");
      speaker = bot;
      bots = [
        bot,
        ...(scopedId
          ? []
          : group.members.flatMap(({ botId }) => {
              const member = lookup(botId);
              return member && member.id !== bot.id ? [member] : [];
            })),
      ];
    } else {
      const bot = params.botId ? lookup(params.botId) : undefined;
      if (!bot) throw new RpcError(-32602, "Unknown active Bot");
      if (bot.kind === "agent" || bot.category === "image") return undefined;
      const selected = newTopic
        ? undefined
        : topicId
          ? this.conversations.get(topicId)
          : this.conversations.currentDm(bot.id);
      if (
        !newTopic &&
        (selected?.kind !== "dm" ||
          selected.botId !== bot.id ||
          selected.archivedAt ||
          local.tasks.tasks.isInternalConversation(selected.id))
      )
        throw new RpcError(-32602, "Unknown topic");
      if (workplace) this.validateFolders(bot.id, workplace);
      conversationId = selected?.id;
      speaker = bot;
      bots = [bot];
      quote = resolveMessageQuote(
        this.db,
        replyToMessageId,
        { botId: bot.id, conversationId, importedSource: newTopic },
        this.redactor,
      );
    }
    const signal = AbortSignal.any([requestSignal, this.shutdown.signal]);
    if (newTopic && draftOptions?.modelOverride)
      await validateModelOverride(
        {
          agent: this.agent,
          credentials: this.requireCredentials,
          images: local.imageProvider,
        },
        speaker,
        draftOptions.modelOverride,
        () => false,
        signal,
      );
    // Only the in-process capability can supply a receipt. Recheck the resolved DM before writing.
    if ("body" in request && (groupId || !speaker.isMain || conversationId !== request.topicId))
      throw new RpcError(-32602, "Unknown topic");
    const body =
      "body" in request
        ? this.redactor.redact(request.body)
        : slashHelpText(
            local,
            { bots, defaultBotId: speaker.id, groupId, conversationId, initialMode },
            request,
            this.language(),
            signal,
          );
    if (!body) return undefined;
    signal.throwIfAborted();
    let yoloCommitted: DraftYoloCommit | undefined;
    const [id, user, reply] = transaction(this.db, () => {
      const selection = workplace ?? (newTopic ? local.workplaces.initial(speaker.id) : undefined);
      const id =
        conversationId ??
        this.conversations.create({
          botId: speaker.id,
          ...(selection ? { workplace: selection } : {}),
        }).id;
      if (newTopic) {
        this.conversations.switchTopic(speaker.id, id);
        if (draftOptions?.modelOverride) {
          this.conversations.setTopicModel(id, draftOptions.modelOverride);
          new AuditRepo(this.db, this.redactor).append({
            botId: speaker.id,
            kind: "topic.model_override",
            summary: "Topic model set / 已设置话题模型",
            detail: {
              actor: "user",
              conversationId: id,
              reasonCode: "set",
              providerId: draftOptions.modelOverride.provider,
              modelId: draftOptions.modelOverride.id,
            },
          });
        }
        if (draftOptions?.yolo)
          yoloCommitted = enableDraftConversationYolo(
            local,
            id,
            draftOptions.windowsYoloAcknowledged === true,
          );
        if (initialMode)
          local.execution.initialize({ botId: speaker.id, conversationId: id }, initialMode);
      }
      const user = this.messages.create({
        conversationId: id,
        role: "user",
        content: this.redactor.redact(params.text),
        status: "done",
        markUnread: false,
        ...userMessageUsage(quote, display),
      });
      const reply = this.messages.create({
        conversationId: id,
        botId: speaker.id,
        role: "assistant",
        content: body,
        status: "done",
        usage: { chatReplyTo: user.id, ...("body" in request ? { piDispatchReply: true } : {}) },
        markUnread: false,
      });
      return [id, user, reply] as const;
    });
    if (yoloCommitted?.updatedSettings)
      this.peer.emit("settings.changed", yoloCommitted.updatedSettings);
    if (yoloCommitted) this.peer.emit("conversations.yolo.changed", yoloCommitted.state);
    local.computerUse?.appChoices?.userMessage(id);
    this.openConversation(id);
    if (groupId) this.peer.emit("groups.changed", { groupId, reason: "updated" });
    this.peer.emit("sidebar.changed", {
      conversationKey: groupId ? `group:${groupId}` : `dm:${speaker.id}`,
    });
    return {
      conversationId: id,
      groupId,
      threadId,
      ...(quote ? { quote } : {}),
      userMessageId: user.id,
      assistantMessageId: reply.id,
      runId: reply.id,
      localReply: reply,
      ...(groupId ? { runs: [] } : {}),
    };
  }

  send(
    botId: string,
    text: string,
    attachments: AttachmentInput[] = [],
    attachmentIds: string[] = [],
    topicId?: string,
    newTopic = false,
    workplace?: FolderSelection,
    initialMode?: ExecutionMode,
    replyToMessageId?: string,
    /** Internal callers only (never an RPC input): how the user's bubble shows this text. */
    display?: UserMessageDisplay,
    imageGeneration?: KernelMethodParams["chat.send"]["imageGeneration"],
    dispatchTopic?: DispatchTopicOptions,
    draftOptions?: DraftTopicOptions,
    spoken?: SpokenInput,
    acceptBefore?: number,
    afterStop?: string,
    ticket?: SendTicket,
  ) {
    const pending = this.prepare(
      botId,
      text,
      attachments,
      attachmentIds,
      topicId,
      newTopic,
      undefined,
      workplace,
      initialMode,
      replyToMessageId,
      undefined,
      display,
      imageGeneration,
      dispatchTopic,
      draftOptions,
      spoken,
      acceptBefore,
      afterStop,
      ticket,
    );
    this.preflights.set(pending, botId);
    void pending.finally(() => this.preflights.delete(pending)).catch(() => {});
    return pending;
  }

  append(params: KernelMethodParams["chat.append"] & { fromPhone?: true }) {
    if (this.bots.get(params.botId)?.category === "image")
      throw new RpcError(-32602, "image_steer_unsupported");
    return this.additions.append(this.afterAgentTurn(params));
  }
  /** ACP has no "add to the running turn": what the phone or a group adds waits for its end. */
  private afterAgentTurn<T extends { botId: string; mode: ChatAdditionMode }>(params: T): T {
    return params.mode === "steer" && this.bots.get(params.botId)?.kind === "agent"
      ? { ...params, mode: "followUp" }
      : params;
  }
  appendStatus(params: KernelMethodParams["chat.appendStatus"]) {
    return this.additions.appendStatus(params);
  }

  appendMode(params: KernelMethodParams["chat.appendMode"]) {
    return this.additions.switchMode(params);
  }
  appendCancel(params: KernelMethodParams["chat.appendCancel"]) {
    return this.additions.cancel(params);
  }
  appendGroupMode(params: KernelMethodParams["groups.appendMode"]) {
    const { conversationId, ...input } = params;
    const runId = new ChatAdditionsRepo(this.db).get(params.requestId)?.runId;
    const botId = runId ? new RunsRepo(this.db).get(runId)?.botId : undefined;
    if (!botId) throw new RpcError(-32011, "append_unavailable");
    return this.additions.switchMode({ ...input, botId, topicId: conversationId });
  }
  appendGroupCancel(params: KernelMethodParams["groups.appendCancel"]) {
    const { conversationId, ...input } = params;
    const runId = new ChatAdditionsRepo(this.db).get(params.requestId)?.runId;
    const botId = runId ? new RunsRepo(this.db).get(runId)?.botId : undefined;
    if (!botId) throw new RpcError(-32011, "append_unavailable");
    return this.additions.cancel({ ...input, botId, topicId: conversationId });
  }

  appendGroup(params: KernelMethodParams["groups.append"]) {
    if (this.bots.get(params.botId)?.category === "image")
      throw new RpcError(-32602, "image_steer_unsupported");
    const { conversationId, ...input } = params;
    return this.additions.append(this.afterAgentTurn({ ...input, topicId: conversationId }));
  }
  appendGroupStatus(params: KernelMethodParams["groups.appendStatus"]) {
    const { conversationId, ...input } = params;
    return this.additions.appendStatus({ ...input, topicId: conversationId });
  }

  /**
   * Start a workflow run (pre-checks already passed) as an ordinary user turn whose visible
   * message names the workflow, its parameters and inputs. Same admission, locks and queue as
   * `send`; the run engine injects the skill body and checks delivery afterwards.
   */
  sendWorkflow(botId: string, workflow: WorkflowRun, topicId?: string) {
    const pending = this.prepare(
      botId,
      workflowUserText(workflow, this.language()),
      [],
      [],
      topicId,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      workflow,
    );
    this.preflights.set(pending, botId);
    void pending.finally(() => this.preflights.delete(pending)).catch(() => {});
    return pending;
  }

  /**
   * Once capabilities are registered (skills can be read), the private-chat workflow runs
   * a restart left queued go back into the queue. Tracked like a send, so stop waits for it.
   */
  recoverQueued() {
    const pending = republishQueuedWorkflows({
      db: this.db,
      queue: this.queue,
      local: this.local,
      logger: this.logger,
      language: () => this.language(),
      signal: this.shutdown.signal,
    });
    this.preflights.set(pending, "");
    void pending
      .finally(() => this.preflights.delete(pending))
      .catch(() => {
        if (!this.shutdown.signal.aborted) this.logger.error("Queued workflow recovery failed");
      });
  }

  /** The persona language runs use; workflow text for other entry points follows it. */
  currentLanguage() {
    return this.language();
  }

  // User acceptance and its ordinary queued reply commit together; no independent model loop.
  confirmRoutine(
    botId: string,
    text: string,
    topicId: string | undefined,
    commit: () => void,
    beforeCommit: () => Promise<void>,
    signal: AbortSignal,
    display?: UserMessageDisplay,
    accepted?: (runId: string) => void,
    voiceRun?: KernelMethodParams["execution.question.answer"]["voiceRun"],
  ) {
    const pending = this.prepare(
      botId,
      text,
      [],
      [],
      topicId,
      false,
      {
        commit,
        accepted,
        voiceRun,
        beforeCommit,
        signal,
      },
      undefined,
      undefined,
      undefined,
      undefined,
      display,
    );
    this.preflights.set(pending, botId);
    void pending.finally(() => this.preflights.delete(pending)).catch(() => {});
    return pending;
  }

  private async prepare(
    botId: string,
    text: string,
    attachments: AttachmentInput[],
    attachmentIds: string[],
    topicId?: string,
    newTopic = false,
    confirmation?: {
      commit(): void;
      beforeCommit(): Promise<void>;
      signal: AbortSignal;
      accepted?(runId: string): void;
      voiceRun?: KernelMethodParams["execution.question.answer"]["voiceRun"];
    },
    workplace?: FolderSelection,
    initialMode?: ExecutionMode,
    replyToMessageId?: string,
    workflow?: WorkflowRun,
    display?: UserMessageDisplay,
    imageGeneration?: KernelMethodParams["chat.send"]["imageGeneration"],
    dispatchTopic?: DispatchTopicOptions,
    draftOptions?: DraftTopicOptions,
    spoken?: SpokenInput,
    acceptBefore?: number,
    afterStop?: string,
    ticket?: SendTicket,
  ) {
    if (dispatchTopic && (!newTopic || !this.local))
      throw new RpcError(-32602, "dispatch_topic_unavailable");
    if (topicId && this.local?.tasks.tasks.isInternalConversation(topicId))
      throw new RpcError(-32602, "Unknown topic");
    if (initialMode && !newTopic) throw new RpcError(-32602, "Initial mode requires a new topic");
    if (draftOptions && !newTopic) throw new RpcError(-32602, "Draft options require a new topic");
    assertDraftYoloSupported(this.local, draftOptions);
    if (this.stopping || !this.interactive)
      throw new RpcError(-32001, "Interactive client unavailable");
    this.queue.capacity([botId]);
    const bot = this.bots.get(botId);
    if (!bot || bot.archivedAt || this.retired.has(botId))
      throw new RpcError(-32602, "Unknown active Bot");
    if (imageGeneration && bot.category !== "image")
      throw new RpcError(-32602, "image_unsupported");
    const selected = newTopic
      ? undefined
      : topicId
        ? this.conversations.get(topicId)
        : this.conversations.currentDm(botId);
    if (!newTopic && (selected?.kind !== "dm" || selected.botId !== botId || selected.archivedAt))
      throw new RpcError(-32602, "Unknown topic");
    if (selected) this.queue.assertTopicAdmission(selected.id);
    // The folders chosen on a new-topic draft must be this Bot's registered folders.
    if (workplace) this.validateFolders(botId, workplace);
    // Reserve before async availability lookup; concurrent sends cannot both pass preflight.

    let accepted = false;
    const voice = confirmation?.voiceRun;
    const runId = voice?.id ?? randomUUID();
    const admission = `${botId}:${selected?.id ?? runId}`;
    if (this.preparing.has(admission)) throw new RpcError(-32011, "busy");
    if (
      this.preparing.size >= 128 ||
      [...this.preparing.keys()].filter((key) => key.startsWith(`${botId}:`)).length >= 16
    )
      throw new RpcError(-32011, "Chat preparation capacity exceeded");
    const controller = new AbortController();
    this.preparing.set(admission, controller);
    if (spoken) this.spokenSends.set(controller, afterStop);
    // Their stop may still be on its way, or lost: what was said after it stops that run as well.
    // Doing it twice changes nothing.
    if (spoken && afterStop && selected) {
      const stopped = new RunsRepo(this.db).get(afterStop);
      if (stopped?.botId === botId && stopped.conversationId === selected.id && !stopped.groupId)
        void this.userStop(afterStop).catch(() => {});
    }
    const signal = AbortSignal.any([
      controller.signal,
      ...(ticket ? [ticket.controller.signal] : []),
      ...(confirmation ? [confirmation.signal] : []),
      ...(dispatchTopic ? [dispatchTopic.signal] : []),
      ...(display?.delegationSignal ? [display.delegationSignal] : []),
      this.shutdown.signal,
      AbortSignal.timeout(25_000),
    ]);
    let prepared: PreparedAttachments | undefined;
    try {
      await this.local?.memoryExtraction?.waitForCorrection(botId, selected?.id, signal);
      signal.throwIfAborted();
      const folders =
        newTopic && this.local ? (workplace ?? this.local.workplaces.initial(botId)) : null;
      if (folders?.writable?.length && this.local)
        await this.local.workplaces.context(botId, signal, { selection: folders });
      if (draftOptions?.modelOverride)
        await validateModelOverride(
          {
            agent: this.agent,
            credentials: this.requireCredentials,
            images: this.local?.imageProvider,
          },
          bot,
          draftOptions.modelOverride,
          () => false,
          signal,
        );
      const effective = selected
        ? topicModel(bot, selected)
        : draftOptions?.modelOverride
          ? withModelOverride(bot, draftOptions.modelOverride)
          : bot;
      const deferredDispatchModel =
        !!dispatchTopic?.model ||
        (!!dispatchTopic &&
          !imageGeneration &&
          bot.kind !== "agent" &&
          !!this.local?.models?.dispatchModels);
      if (!deferredDispatchModel && effective.modelProvider && this.requireCredentials)
        await abortable(this.requireCredentials(effective.modelProvider), signal);
      // Pi's dispatch carries no attachments. The queued run owns its live model selection.
      const model = deferredDispatchModel
        ? { input: ["text" as const], contextWindow: 0 }
        : await attachmentModelForBot(
            this.agent,
            effective,
            signal,
            this.local?.imageProvider,
          ).catch((error: unknown) => {
            if (error instanceof RpcError && error.message === "no_model")
              this.error(runId, randomUUID(), "no_model", { botId, conversationId: selected?.id });
            throw error;
          });
      if (this.stopping) throw new RpcError(-32001, "Brain stopping");
      const quote = resolveMessageQuote(
        this.db,
        replyToMessageId,
        { botId, conversationId: selected?.id, importedSource: newTopic === true },
        this.redactor,
      );
      const refs = quotedAttachmentIds(
        quote,
        !!(attachments.length || attachmentIds.length),
        model.input.includes("image"),
      );
      prepared = await this.attachments.prepare(
        botId,
        attachments,
        [...attachmentIds, ...refs],
        model,
        signal,
      );
      if (!deferredDispatchModel)
        await validateImageInputs(
          this.agent,
          effective,
          prepared,
          signal,
          this.local?.imageProvider,
          imageGeneration,
        );
      if (this.stopping) throw new RpcError(-32001, "Brain stopping");
      signal.throwIfAborted();
      const currentBot = this.bots.get(botId);
      if (!currentBot || currentBot.archivedAt || this.retired.has(botId))
        throw new RpcError(-32602, "Bot archived");
      if (
        bot.category === "image" &&
        (currentBot.modelProvider !== bot.modelProvider || currentBot.modelId !== bot.modelId)
      )
        throw new RpcError(-32602, "image_model_unavailable");
      this.queue.capacity([botId]);
      await confirmation?.beforeCommit();
      signal.throwIfAborted();
      if (confirmation) {
        const latest = this.bots.get(botId);
        if (
          !latest ||
          latest.archivedAt ||
          latest.modelProvider !== bot.modelProvider ||
          latest.modelId !== bot.modelId
        )
          throw new RpcError(-32602, "routine_proposal_unavailable");
      }
      // Nothing below waits: from here on it is accepted.
      if (acceptBefore !== undefined && Date.now() > acceptBefore)
        throw new RpcError(RpcErrorCodes.timeout, "RPC timed out");
      if (spoken === "words" && selected && !quote && !prepared.items.length) {
        const joined = transaction(this.db, () =>
          this.queue.joinSpoken(botId, selected.id, text, this.redactor.redact(text), afterStop),
        );
        if (joined) {
          const { record, message } = joined;
          // A joined send owns the waiting run, never the unused candidate id.
          if (ticket) ticket.runId = record.id;
          this.peer.emit("chat.message", {
            botId,
            conversationId: selected.id,
            runId: record.id,
            messageId: message.id,
            message,
          });
          this.peer.emit("sidebar.changed", { conversationKey: `dm:${botId}` });
          return {
            userMessageId: message.id,
            assistantMessageId: record.messageId,
            runId: record.id,
            conversationId: selected.id,
          };
        }
      }
      const dispatchFolder = dispatchTopic?.folder;
      if (dispatchFolder && this.local)
        await verifyDispatchFolder(this.local, botId, dispatchFolder, signal);
      const previousTopic = newTopic ? this.conversations.currentDmIfPresent(botId)?.id : undefined;
      let yoloCommitted: DraftYoloCommit | undefined;
      const [conversation, user, record] = transaction(this.db, () => {
        resolveMessageQuote(
          this.db,
          replyToMessageId,
          { botId, conversationId: selected?.id, importedSource: newTopic === true },
          this.redactor,
          quote,
        );
        // Stopped while the answer was still on its way, or sent long ago: the question stays open.
        if (
          voice &&
          (voice.sentAt <= this.refuseAnswersThrough ||
            voice.sentAt > Date.now() ||
            Date.now() - voice.sentAt >= ANSWER_LIFE_MS ||
            this.stoppedAnswers.has(runId) ||
            this.queue.repo.get(runId))
        )
          throw new RpcError(-32602, "question_changed");
        confirmation?.commit();
        dispatchTopic?.assertCurrent();
        // A stopped, replaced or approval-blocked task cannot spawn a fresh connection turn
        // while the phone's fallback is preparing. Check synchronously in the write transaction.
        if (display?.phoneAdditionRunId) {
          if (!selected) throw new RpcError(RpcErrorCodes.busy, "append_unavailable");
          this.queue.appendTarget(botId, selected.id, display.phoneAdditionRunId);
        }
        signal.throwIfAborted();
        const registered =
          dispatchFolder && this.local?.workplaces.registerLocal(botId, dispatchFolder);
        const selection = registered ? { primary: registered.id, readonly: [] } : workplace;
        if (selection) this.validateFolders(botId, selection);
        const conversation = newTopic
          ? this.conversations.create({
              botId,
              ...(selection ? { workplace: selection } : {}),
              ...(dispatchFolder ? { dispatchWorkplace: true } : {}),
            })
          : selected && this.conversations.get(selected.id);
        if (!conversation || conversation.archivedAt) throw new RpcError(-32602, "Unknown topic");
        if (JSON.stringify(conversation.modelOverride) !== JSON.stringify(selected?.modelOverride))
          throw new RpcError(RpcErrorCodes.busy, "model_override_changed");
        if (newTopic) this.conversations.switchTopic(botId, conversation.id);
        if (newTopic && draftOptions?.modelOverride) {
          this.conversations.setTopicModel(conversation.id, draftOptions.modelOverride);
          new AuditRepo(this.db, this.redactor).append({
            botId: bot.id,
            kind: "topic.model_override",
            summary: "Topic model set / 已设置话题模型",
            detail: {
              actor: "user",
              conversationId: conversation.id,
              reasonCode: "set",
              providerId: draftOptions.modelOverride.provider,
              modelId: draftOptions.modelOverride.id,
            },
          });
        }
        if (newTopic && draftOptions?.yolo) {
          if (!this.local) throw new RpcError(-32001, "Yolo service unavailable");
          yoloCommitted = enableDraftConversationYolo(
            this.local,
            conversation.id,
            draftOptions.windowsYoloAcknowledged === true,
          );
        }
        if (dispatchTopic) {
          new TopicsRepo(this.db).rename(botId, conversation.id, dispatchTopic.title);
          dispatchTopic.recordWorkplace?.(conversation.id);
          if (dispatchTopic.model)
            this.conversations.setTopicModel(conversation.id, dispatchTopic.model);
          dispatchTopic.recordModels?.(conversation.id);
        }
        if (initialMode) {
          if (!this.local) throw new RpcError(-32001, "Execution service unavailable");
          this.local.execution.initialize({ botId, conversationId: conversation.id }, initialMode);
        }
        const user = this.messages.create({
          conversationId: conversation.id,
          role: "user",
          content: this.redactor.redact(text),
          status: "done",
          runId,
          markUnread: false,
          ...userMessageUsage(quote, display),
        });
        this.attachments.persist(user.id, prepared as PreparedAttachments);
        const record = this.queue.insert({
          userInitiated: true,
          runId,
          bot,
          conversationId: conversation.id,
          userMessageId: user.id,
          text,
          ...(workflow ? { workflow } : {}),
          ...(display?.runOrigin ? { origin: display.runOrigin } : {}),
        });
        return [conversation, user, record] as const;
      });
      accepted = true;
      // Bind only after commit, before publishing can start or cancel the new run.
      if (ticket) ticket.runId = record.id;
      confirmation?.accepted?.(runId);
      if (yoloCommitted?.updatedSettings)
        this.peer.emit("settings.changed", yoloCommitted.updatedSettings);
      if (yoloCommitted) this.peer.emit("conversations.yolo.changed", yoloCommitted.state);
      if (display?.inputOrigin !== "channel" || display.channel?.role !== "authorized")
        this.openConversation(conversation.id, previousTopic);
      this.queue.publish(record, {
        userInitiated: true,
        bot,
        conversationId: conversation.id,
        userMessageId: user.id,
        text: [quotedPrompt(text, quote), prepared.text].filter(Boolean).join("\n\n"),
        images: prepared.images,
        imageGeneration,
        ...(spoken ? { spoken } : {}),
        ...(afterStop ? { afterStop } : {}),
        ...(workflow ? { workflow } : {}),
      });
      this.peer.emit("sidebar.changed", { conversationKey: `dm:${botId}` });
      return {
        ...(quote ? { quote } : {}),
        userMessageId: user.id,
        assistantMessageId: record.messageId,
        runId: record.id,
        conversationId: conversation.id,
        ...(prepared.items.length
          ? { attachments: prepared.items.map((item) => item.metadata) }
          : {}),
      };
    } finally {
      if (this.preparing.get(admission) === controller) this.preparing.delete(admission);
      this.queue.resume();
      if (!accepted) {
        await prepared?.discard();
      }
    }
  }

  private validateFolders(botId: string, workplace: FolderSelection) {
    try {
      new TopicFoldersRepo(this.db).validate(botId, workplace);
    } catch (error) {
      if (error instanceof TypeError) throw new RpcError(-32602, error.message);
      throw error;
    }
  }

  async stopSend(runId: string): Promise<void> {
    // An exact send must not withdraw another window's speech via spokenWith().
    // It is always a chat, so signal the queue before yielding to any routine lookup.
    this.recordUserStops([runId]);
    this.local?.computerUse?.appChoices?.close(runId);
    await this.queue.abortTree(runId, { code: "user_stopped" });
  }

  // Delegation also calls abort on timeout or shutdown.
  async abort(runId: string, code: "cancelled" | "user_stopped" = "cancelled"): Promise<void> {
    this.local?.computerUse?.appChoices?.close(runId);
    if (code === "user_stopped") {
      // Register routine cancellation first. Its drain can time out.
      await Promise.all([this.abortRoutine?.(runId), this.queue.abortTree(runId, { code })]);
      return;
    }
    await this.abortRoutine?.(runId);
    await this.queue.abortTree(runId, { code });
  }
  /**
   * The person's stop (the stop button, or Pi's repair on their request): the intent is recorded
   * and audited with the run's state, then the run tree is aborted.
   */
  async userStop(runId: string): Promise<void> {
    if (!this.queue.repo.get(runId) && !this.stoppedAnswers.has(runId)) {
      // Never forget a stop that still counts: at the limit, refuse every answer sent until now.
      if (this.stoppedAnswers.size >= 2048) this.refuseAnswersThrough = Date.now();
      else {
        this.stoppedAnswers.add(runId);
        setTimeout(() => this.stoppedAnswers.delete(runId), ANSWER_LIFE_MS).unref();
      }
    }
    const spoken = this.spokenWith(runId);
    this.recordUserStops([runId, ...spoken]);
    // In this order: what was queued by voice is gone before the end of this run could start it.
    const withdrawn = this.withdraw(spoken);
    await Promise.all([withdrawn, this.abort(runId, "user_stopped")]);
  }
  /** The person took the computer back: the run goes on without it, but no queued speech does. */
  async withdrawSpoken(runId: string): Promise<void> {
    const spoken = this.spokenWith(runId);
    this.recordUserStops(spoken);
    await this.withdraw(spoken);
  }
  private async withdraw(runIds: string[]): Promise<void> {
    if (!runIds.length) return;
    const ids = new Set(runIds);
    await this.queue.cancel((run) => ids.has(run.id), "aborted", {
      cause: { code: "user_stopped" },
    });
  }
  /**
   * What was said to the same conversation and has not started: stopping a task means those words
   * too, while typed messages keep their place. Speech still being accepted is turned away, so
   * the window keeps it as not sent. What was said after the stop may arrive before it: it names
   * the run and is left alone. A stop that arrives after the run has ended reaches no other:
   * the window knows what it had sent behind that run, and names it.
   */
  private spokenWith(runId: string): string[] {
    const run = new RunsRepo(this.db).get(runId);
    if (!run || run.groupId || run.finishedAt) return [];
    // Stopped already: that stop took them along. What has come since was said after it.
    if (run.stopReason === "user_stopped") return [];
    const sending = this.preparing.get(`${run.botId}:${run.conversationId}`);
    if (sending && this.spokenSends.has(sending) && this.spokenSends.get(sending) !== runId)
      sending.abort(new RpcError(-32011, "busy"));
    return this.queue
      .spokenWaiting(run.botId, run.conversationId, runId)
      .filter((id) => id !== runId);
  }
  async userStopGroup(groupId: string, conversationId: string): Promise<void> {
    this.stopGroupPreparation?.(groupId, conversationId);
    const pending = this.local?.background.continuation.pendingIds() ?? [];
    const roots = new RunsRepo(this.db).groupStopRoots(groupId, conversationId, pending);
    // Together: a crash in between would leave an event that wakes the coordinator again.
    this.recordUserStops(roots, () =>
      new GroupEventsRepo(this.db).dropWaiting(groupId, conversationId),
    );
    // Its plan would start the next ready step as soon as these runs are gone.
    try {
      this.stopGroupPlans?.(groupId, conversationId);
    } catch (error) {
      this.queue.stopFailed("plans", error);
    }
    await this.queue.stopTrees(roots);
  }
  private recordUserStops(runIds: string[], also?: () => void): void {
    try {
      this.writeUserStops(runIds, also);
    } catch (error) {
      // The queue records each run again when it aborts it. The abort must not wait for this.
      this.queue.stopFailed("record", error);
    }
  }
  private writeUserStops(runIds: string[], also?: () => void): void {
    const local = this.local;
    if (local) {
      const jobs = transaction(this.db, () => {
        const runs = new RunsRepo(this.db);
        const stopped: string[] = [];
        const tree = runs.userStopTree(runIds);
        // The stop of a whole group (`also`) takes what was begun since as well.
        if (!also) for (const id of this.queue.begunSince(runIds, tree)) tree.delete(id);
        for (const runId of tree) {
          const run = runs.get(runId);
          if (run && runs.requestUserStop(runId)) {
            stopped.push(runId);
            local.approvals.audit.append({
              botId: run.botId,
              runId,
              kind: "run.interrupted",
              summary: "User requested stop / 用户请求停止",
              detail: {
                actor: "user",
                reasonCode: "user_stop_requested",
                conversationId: run.conversationId,
              },
            });
          }
        }
        also?.();
        return local.background.repo.requestStops(stopped);
      });
      local.background.stopRequested(jobs);
    }
  }
  async stop() {
    this.stopping = true;
    this.shutdown.abort();
    await this.local?.background.retirePromoted();
    await Promise.allSettled([...this.preflights.keys()]);
    await this.queue.stop();
  }
  async retireBot(botId: string) {
    this.retired.add(botId);
    this.queue.retired.add(botId);
    await this.local?.background.retirePromoted(botId);
    await this.retiring?.(botId);
    for (const [key, controller] of this.preparing)
      if (key.startsWith(`${botId}:`)) controller.abort();
    await Promise.allSettled(
      [...this.preflights].filter(([, id]) => id === botId).map(([pending]) => pending),
    );
    await this.queue.cancel((record) => record.botId === botId, "aborted", {
      cause: { code: "bot_retired" },
    });
  }
  restoreBot(botId: string) {
    this.retired.delete(botId);
    this.queue.retired.delete(botId);
    this.local?.background.foreground.restore(botId);
  }
  /** The conversation the desktop shows; messaging-app notices skip what the person is reading. */
  openedConversationId(): string | undefined {
    return this.openedConversation;
  }
  openConversation(conversationId: string, previousTopic = this.openedConversation) {
    if (this.local?.tasks.tasks.isInternalConversation(conversationId))
      throw new RpcError(-32602, "Unknown topic");
    this.openedConversation = conversationId;
    if (previousTopic && previousTopic !== conversationId)
      this.local?.memoryExtraction?.boundary(previousTopic);
  }
  history(botId: string, topicId?: string, page: { before?: string; limit?: number } = {}) {
    if (topicId && this.local?.tasks.tasks.isInternalConversation(topicId))
      throw new RpcError(-32602, "Unknown topic");
    const bot = this.bots.get(botId);
    if (!bot || bot.archivedAt || this.retired.has(botId))
      throw new RpcError(-32602, "Unknown active Bot");
    const topic = topicId ? this.conversations.get(topicId) : this.conversations.currentDm(botId);
    if (topic?.kind !== "dm" || topic.botId !== botId || topic.archivedAt)
      throw new RpcError(-32602, "Unknown topic");
    return this.messages.list(topic.id, page);
  }
  /** Overlay in-memory emitted stream text ahead of the 500 ms SQLite checkpoint. */
  withLiveReplies(messages: Message[]): Message[] {
    return messages.map((message) => {
      if (message.status !== "streaming" || message.taskResult) return message;
      const live = this.queue.liveReply(message.id);
      if (!live || live.content.length <= message.content.length) return message;
      const usage = message.usage;
      return {
        ...message,
        content: live.content,
        ...(live.progressTextStart !== undefined
          ? {
              usage: {
                ...(usage && typeof usage === "object" && !Array.isArray(usage) ? usage : {}),
                progressTextStart: live.progressTextStart,
              },
            }
          : {}),
      };
    });
  }
}
