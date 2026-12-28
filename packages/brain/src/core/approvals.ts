import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { LocalToolCall } from "@pibot/agent";
import { rememberableSystemService } from "@pibot/execution";
import {
  ACP_CREATE_CONFIRM,
  applyYolo,
  BROAD_LISTING_CONFIRM,
  createGrantScope,
  DISPATCH_AUTO_APPROVE_OFFER,
  explainPolicyResult,
  LANGUAGE_PACK_CONFIRM,
  OUTSIDE_SANDBOX_REASON,
  OUTWARD_STEP_CONFIRM,
  PERSON_VALUE_CONFIRM,
  PERSONAL_FILE_READ_CONFIRM,
  type PolicyResult,
  PROJECT_TRUST_REASON,
  REPEAT_PRESS_CONFIRM,
  SETTINGS_SECURITY_CONFIRM,
  WINDOWS_FILE_READ_CONFIRMATION,
  yoloMustAsk,
} from "@pibot/policy";
import {
  type Approval,
  type ApprovalFact,
  type ApprovalFinalStatus,
  type ApprovalModelOption,
  type ApprovalPreflightItem,
  CONVERSATION_COMMAND,
  CONVERSATION_PHONE,
  type ComputerApprovalRequest,
  credentialSiteLabel,
  isPiManagerCategory,
  isSimpleIslandApproval,
  type LoginApprovalRequest,
  type RoutineNonRememberableReason,
  type RoutinePreauthInput,
  RpcError,
  spokenNoStands,
  type ToolTiming,
} from "@pibot/protocol-base";
import {
  ApprovalPausesRepo,
  ApprovalsRepo,
  AuditRepo,
  BotsRepo,
  ConversationsRepo,
  GrantsRepo,
  MessagesRepo,
  PermissionsRepo,
  RunsRepo,
  SettingsRepo,
  SidebarRepo,
  ToolCallsRepo,
  transaction,
} from "@pibot/storage";
import { abortable } from "./abort.ts";
import {
  approvalDisplay,
  broadListingText,
  buildApprovalPlainSummary,
  personalFileText,
  wholeFolderNote,
} from "./approval-display.ts";
import type {
  ApprovalFolderChange,
  PreparedApprovalFolderChange,
} from "./approval-folder-change.ts";
import {
  approvalNotification,
  canAnswerCommandNotification,
  canShowNotificationActions,
  notificationReadCommand,
} from "./approval-notification.ts";
import { approvalCallHash, approvalFactsHash } from "./approval-pause.ts";
import { auditLeaf, auditText, auditToolFields } from "./audit-fields.ts";
import { CommandConsents } from "./command-consent.ts";
import { isolationView } from "./isolation-view.ts";
import type { LocalDependencies, ToolRunContext } from "./local-types.ts";
import { messengerGroupText } from "./messenger-group.ts";
import { resolvePersonaLanguage } from "./personas/language.ts";
import { PhoneConsents } from "./phone-consent.ts";
import { redactValue } from "./privacy.ts";
import { toolPermissionCategory } from "./tool-category.ts";

const ACTIONS: Record<string, Approval["action"]> = {
  send_file: "send",
  trash_file: "trash",
  memory_add: "memoryAdd",
  memory_update: "memoryChange",
  memory_remove: "memoryDelete",
};
/** What a yes to this card does, for somebody who has to name it. */
function actionOf(tool: string, { category, facts }: PolicyResult): Approval["action"] {
  if (Object.hasOwn(ACTIONS, tool)) return ACTIONS[tool];
  if (category !== "write_file") return undefined;
  return facts.some(({ value }) => /(?:^|_)move_to_trash$/.test(value)) ? "trash" : "write";
}

export class ApprovalChangedError extends RpcError {
  constructor() {
    super(-32602, "Approval authorization changed");
  }
}

interface Waiting {
  lifetimeRunId: string;
  modelOptions?: ApprovalModelOption[];
  evaluateModel?(id: string): Promise<{ result: PolicyResult; commit(): void }>;
  taskWebScope?: string;
  editorSessionShape?: string;
  folderChange?: ApprovalFolderChange;
  folderChanging?: boolean;
  signal: AbortSignal;
  detach(): void;
  expire(): void;
  approval: Approval;
  context: ToolRunContext;
  evaluate(): Promise<PolicyResult>;
  notificationCommand?: string;
  onPreflightApproved?(indexes?: number[]): void;
  finish(
    status: ApprovalFinalStatus,
    remember?: boolean,
    result?: PolicyResult,
    preauthorize?: boolean,
    by?: ResolvedBy | "notification",
    rememberSecrets?: string[],
    connectorConsent?: "once" | "bot" | "all",
    folderChange?: PreparedApprovalFolderChange,
    allowConversation?: boolean,
    allowTaskWeb?: boolean,
    allowSession?: boolean,
    modelOption?: ApprovalModelOption,
    rememberDirectRun?: boolean,
    allowRun?: boolean,
    trustProjectFolder?: boolean,
    preflightApproved?: number[],
  ): void;
}
/** The connection tool a card asks about, taken from the resolved call rather than model text. */
export interface ConnectorCardDisplay {
  id: string;
  name: string;
  tool: string;
  /** Bundled display translation of the tool; the MCP description is untrusted and not shown. */
  label?: { zh: string; en: string };
}
/** Who answered a card: the user, or YOLO turned on in its conversation. */
export type ResolvedBy = "user" | "yolo" | "task" | "acp";
/** Explanation step of a card that offers "allow this kind for the rest of this round". */
export const RUN_ALLOWABLE = "run_allowable";

export class ApprovalService {
  private isExternalRequest(context: ToolRunContext): boolean {
    return context.externalRequest ?? new RunsRepo(this.deps.db).externalRequest(context.runId);
  }
  /** Tells clients a Bot's permission levels changed (set by the kernel after startup). */
  levelChanged?: (botId: string) => void;
  parkedResolve?: (
    id: string,
    decision: "allow" | "deny",
    remember: boolean,
    preauthorize: boolean,
  ) => Promise<{ ok: true }>;
  pausedResolve?: (
    id: string,
    decision: "allow" | "deny",
  ) => Promise<{ ok: true; superseded?: true }>;
  deniedOnResume(context: ToolRunContext, call: LocalToolCall): boolean {
    return (
      new ApprovalPausesRepo(this.deps.db).consume(context.runId, approvalCallHash(call))
        ?.status === "denied"
    );
  }
  /** Specialized cards must persist their choices after the timeout has established the pause. */
  pauseExpiredChat(id: string) {
    const waiter = this.waiting.get(id);
    if (
      waiter?.context.pauseForApproval &&
      !waiter.context.routineRunId &&
      Date.parse(waiter.approval.expiresAt) <= Date.now()
    )
      waiter.expire();
  }
  private readonly taskWebScopes = new Set<string>();
  taskWebIdentity(context: ToolRunContext) {
    return this.taskScope(context);
  }
  taskWebAllowed(context: ToolRunContext) {
    const scope = this.taskScope(context);
    return !!scope && this.taskWebScopes.has(scope);
  }
  revokeTaskWeb(scope: string) {
    this.taskWebScopes.delete(scope);
  }
  private readonly conversationSites = new Map<string, Set<string>>();
  webDomains(context: ToolRunContext): readonly string[] {
    const key = this.webScope(context);
    return key ? [...(this.conversationSites.get(key) ?? [])] : [];
  }
  private webScope(context: ToolRunContext): string | undefined {
    return context.conversationId &&
      !context.groupId &&
      !context.routineRunId &&
      !context.executionTaskId
      ? `${context.botId}:${context.conversationId}`
      : undefined;
  }
  /**
   * ACP "allow for this session": command shapes per Bot and ACP topic, in memory only. Each ACP
   * session gets its own topic and lives in one `pibot acp` process, so the shapes end with it.
   */
  private readonly editorSessions = new Map<string, Set<string>>();
  editorSessionShapes(context: ToolRunContext): ReadonlySet<string> {
    const key = this.webScope(context);
    return (key && this.editorSessions.get(key)) || new Set();
  }
  /**
   * "Allow this kind for the rest of this round" (owner 2026-12-02): categories per run, in memory
   * only, so they end with the run (a run id is never reused). Answered like YOLO for that one
   * category, with YOLO's exceptions (danger, sending, paying, mandatory confirmations).
   */
  private readonly runCategories = new Map<string, Set<string>>();
  /** Dispatch cards the person allowed with "auto-approve this task"; taken once by the dispatch. */
  private readonly taskAutoApproved = new Set<string>();
  /**
   * Runs whose "allow this round" was answered on an ordinary Windows command card. Only that
   * answer lets the run's later ordinary commands run directly; a round taken on a read card
   * covers reads and leaves commands asking.
   */
  private readonly runDirect = new Set<string>();
  /** Number of interactive approval cards shown per run (drives the 3rd+ card suggestion). */
  private readonly runCardCounts = new Map<string, number>();
  private offersPhone(approval: Approval): boolean {
    return !!approval.explanation?.some((item) => item.code === CONVERSATION_PHONE);
  }
  /**
   * Takes phone consents back and records it (`stopped`: Stop on the phone or its switch).
   * Later steps ask again; a step already being judged is checked once more before it runs.
   */
  revokePhones(
    matches: (consent: { conversationId: string; phoneId: string }) => boolean,
    reason: "taken_back" | "stopped",
  ) {
    for (const consent of this.phones.revoke(matches))
      this.audit.append({
        botId: consent.botId,
        kind: "yolo.changed",
        summary: "Phone steps ask again / 操作手机恢复询问",
        detail: {
          actor: "user",
          reasonCode: `phone_conversation_${reason}`,
          target: consent.conversationId,
          botName: auditText(this.bots.get(consent.botId)?.name ?? "Bot", this.deps.redactor),
        },
      });
  }
  private offersCommand(approval: Approval): boolean {
    return !!approval.explanation?.some((item) => item.code === CONVERSATION_COMMAND);
  }
  /** Takes the conversation's command consents back; a command already being judged is rechecked. */
  revokeCommands(conversationId: string) {
    for (const consent of this.commands.revoke(conversationId))
      this.audit.append({
        botId: consent.botId,
        kind: "yolo.changed",
        summary: "Commands outside the sandbox ask again / 沙箱外的命令恢复询问",
        detail: {
          actor: "user",
          reasonCode: "command_conversation_taken_back",
          target: consent.conversationId,
          botName: auditText(this.bots.get(consent.botId)?.name ?? "Bot", this.deps.redactor),
        },
      });
  }
  runAllowsDirect(context: ToolRunContext): boolean {
    return !this.isExternalRequest(context) && this.runDirect.has(context.runId);
  }
  runAllows(context: ToolRunContext, category: string | undefined): boolean {
    return (
      !!category &&
      !context.delegatedHumanApproval &&
      !this.isExternalRequest(context) &&
      !!this.runCategories.get(context.runId)?.has(category)
    );
  }
  /**
   * The category a card shows and "allow this round" records. Most policy results (commands
   * among them) leave it to the tool, so reading `result.category` alone never offered the
   * round consent on a command card.
   */
  cardCategory(call: Pick<LocalToolCall, "tool">, result: Pick<PolicyResult, "category">) {
    return call.tool.startsWith("memory_")
      ? ("memory" as const)
      : (result.category ??
          toolPermissionCategory(call.tool, this.deps.capabilityTools) ??
          call.tool);
  }
  /** Whether a card may offer "allow this round": an ordinary chat run, a category YOLO answers. */
  private runAllowable(
    context: ToolRunContext,
    result: PolicyResult,
    plain: boolean,
    category: string,
  ): boolean {
    return (
      plain &&
      !context.delegatedHumanApproval &&
      !this.isExternalRequest(context) &&
      !context.routineRunId &&
      !context.routineSource &&
      !context.executionTaskId &&
      result.decision === "ask" &&
      result.risk === "normal" &&
      !!category &&
      // An external agent's unmapped request has no policy to judge later calls by.
      result.reason !== "external_agent_request" &&
      !result.secretUses?.length &&
      // An ordinary Windows command is offered the round too: unlike the conversation switch it
      // needs no device consent, because the person answers this run's own card.
      applyYolo(result, true, { unisolatedCommands: result.reason === "windows_unisolated" })
        .decision === "allow"
    );
  }
  clearWebDomains() {
    this.phones.clear();
    this.commands.clear();
    this.runCategories.clear();
    this.runDirect.clear();
    this.runCardCounts.clear();
    this.conversationSites.clear();
    this.taskWebScopes.clear();
    this.editorSessions.clear();
  }
  readonly repo: ApprovalsRepo;
  readonly audit: AuditRepo;
  readonly grants: GrantsRepo;
  /** "Allow in this conversation" for operating a phone. */
  readonly phones: PhoneConsents;
  /** "Allow in this conversation" for commands outside the sandbox. */
  readonly commands: CommandConsents;
  private readonly bots: BotsRepo;
  private readonly settings: SettingsRepo;
  private readonly waiting = new Map<string, Waiting>();
  private readonly queues = new Map<string, Promise<void>>();
  isIdle() {
    return this.waiting.size === 0 && this.queues.size === 0;
  }
  constructor(
    private readonly deps: LocalDependencies,
    private readonly taskScope: (context: ToolRunContext) => string | undefined = () => undefined,
    /** Display name of a model provider; custom providers are otherwise only a UUID. */
    private readonly providerName: (providerId: string) => string | null = () => null,
    private readonly canOfferWinNativeSandbox: () => boolean = () => false,
  ) {
    this.repo = new ApprovalsRepo(deps.db);
    this.audit = new AuditRepo(deps.db, deps.redactor, undefined, deps.logger);
    this.grants = new GrantsRepo(deps.db);
    this.bots = new BotsRepo(deps.db);
    this.settings = new SettingsRepo(deps.db);
    this.phones = new PhoneConsents(deps);
    this.commands = new CommandConsents(deps);
  }
  /** Refusals on their way that were given by voice, for the record. */
  private readonly spoken = new Set<string>();
  isSpoken(id: string) {
    return this.spoken.has(id);
  }
  /**
   * A no given by voice: only for the card the person was told about, unchanged and still open.
   * `refuse` then gives it like a click. There is no such way for a yes.
   */
  async refuseSpoken<T>(id: string, read: string, refuse: () => Promise<T>): Promise<T> {
    const approval = this.waiting.get(id)?.approval ?? this.repo.get(id);
    if (this.spoken.has(id) || !spokenNoStands(approval ?? undefined, read))
      throw new RpcError(-32602, "approval_changed");
    this.spoken.add(id);
    try {
      return await refuse();
    } finally {
      this.spoken.delete(id);
    }
  }
  recover() {
    for (;;) {
      const pending = this.repo.pendingForRecovery({ limit: 200 });
      if (!pending.length) break;
      transaction(this.deps.db, () => {
        for (const value of pending) {
          this.expire(value, "system");
          if (value.explanation?.some((step) => step.code === OUTWARD_STEP_CONFIRM))
            this.tellNotSent(value);
        }
      });
    }
  }
  /**
   * A task that waited for the person before an outward step ended with the program. Said where the
   * task came from, or they would believe that it still waits, or that it was sent.
   */
  private tellNotSent(value: Approval) {
    const runs = new RunsRepo(this.deps.db);
    const conversations = new ConversationsRepo(this.deps.db);
    const seen = new Set<string>();
    let place: { conversationId: string; botId: string } | undefined;
    let id: string | null | undefined = value.runId;
    while (id && !seen.has(id) && seen.size < 16) {
      seen.add(id);
      const run = runs.get(id);
      if (!run) break;
      // A task given by another Bot runs out of sight; the first run is the one the person knows.
      if (run.conversationId && conversations.get(run.conversationId))
        place = { conversationId: run.conversationId, botId: run.botId };
      id = run.parentRunId;
    }
    if (!place) return;
    const { zh, en } = value.localized ?? {};
    new MessagesRepo(this.deps.db).create({
      ...place,
      role: "assistant",
      status: "done",
      markUnread: true,
      content: [
        `Pi Bot 重新启动时，有一步还在等你确认，所以没有执行，什么都没有发出${zh ? `：${zh.title}` : ""}。需要的话，让我再做一次。`,
        `Pi Bot restarted while a step was waiting for your answer, so it was not done and nothing was sent${en ? `: ${en.title}` : ""}. Ask me again if you still want it.`,
      ].join("\n"),
      usage: { systemEvent: true, trigger: "outward_step_restart" },
    });
  }
  /**
   * The same expiry as startup recovery, for one card no live run waits on while the brain keeps
   * running (the default Pi's repair, on the person's request). Paused, send-draft and parked
   * routine cards are not orphans and are left to their own paths; a card with a live waiter is
   * answered by its run. False when the card is not such an orphan (anymore).
   */
  expireOrphan(id: string): boolean {
    if (this.waiting.has(id)) return false;
    const value = transaction(this.deps.db, () => {
      const orphan = this.repo.recoverable(id);
      if (orphan) this.expire(orphan, "user", "approval_settled_by_pi");
      return orphan;
    });
    if (!value) return false;
    this.deps.peer.emit("approval.resolved", { id, status: "expired", remembered: false });
    this.deps.peer.emit("inbox.changed", {});
    return true;
  }
  private expire(value: Approval, actor: "system" | "user", reasonCode?: string) {
    this.repo.resolve(value.id, "expired");
    this.audit.append({
      botId: value.botId,
      runId: value.runId,
      kind: "approval.resolved",
      summary:
        actor === "system"
          ? "Approval expired after restart / 重启后审批过期"
          : "Approval nobody waited on expired / 没有运行在等的审批已过期",
      detail: {
        ...auditToolFields(
          { tool: value.category, input: {} },
          this.deps.redactor,
          value,
          this.deps.capabilityTools,
        ),
        botName: auditText(this.bots.get(value.botId)?.name ?? "Bot", this.deps.redactor),
        category: value.category,
        approvalId: value.id,
        toolCallId: value.toolCallId,
        status: "expired",
        actor,
        decision: "deny",
        remember: false,
        ...(reasonCode ? { reasonCode } : {}),
      },
    });
  }
  async serial<T>(
    botId: string,
    signal: AbortSignal,
    action: () => Promise<T>,
    timing?: ToolTiming,
  ): Promise<T> {
    const previous = this.queues.get(botId) ?? Promise.resolve();
    let release: () => void = () => {};
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = previous.then(() => next);
    this.queues.set(botId, chain);
    void chain.then(() => {
      if (this.queues.get(botId) === chain) this.queues.delete(botId);
    });
    try {
      if (timing) await timing.measure("queue", () => abortable(previous, signal));
      else await abortable(previous, signal);
      signal.throwIfAborted();
      return await action();
    } finally {
      release();
    }
  }
  /** Set by the computer runtime: a list the run left open must not lie over what is asked. */
  beforeCard?: (runId: string) => Promise<void> | undefined;
  /** Every card, of any tool, waits for that; the caller bounds it. */
  request(...args: Parameters<ApprovalService["ask"]>): Promise<ApprovalFinalStatus> {
    const ready = this.beforeCard?.(args[0].runId);
    return ready ? ready.then(() => this.ask(...args)) : this.ask(...args);
  }
  /** `request` without the wait. */
  ask(
    context: ToolRunContext,
    call: LocalToolCall,
    result: PolicyResult,
    isolation: Approval["isolation"],
    evaluate: () => Promise<PolicyResult>,
    onAllowed?: (rememberDirectRun?: boolean) => void,
    lifecycle?: {
      requested(approval: Approval): void;
      resolved(approval: Approval, by: ResolvedBy): void;
      resuming?(choice: unknown): void;
      resumedApproval?(id: string): void;
    },
    consent?: {
      available: boolean;
      allow(approval: Approval): void;
      scope?: RoutinePreauthInput;
      nonRememberableReason?: RoutineNonRememberableReason;
    },
    // The "operate your computer" card carries its own payload and title; the
    // first-login card its site and account choices; a connection tool card its trusted names.
    card?: {
      computer?: ComputerApprovalRequest;
      login?: LoginApprovalRequest;
      connector?: ConnectorCardDisplay;
      connectorNetworkSite?: string;
      waitMs?: number;
      /** Original delegated request spelling; policy facts retain their canonical identities. */
      facts?: ApprovalFact[];
      title?(language: "zh" | "en"): string;
      /** A capability's own card text (labelled rows, one lead sentence) in each language. */
      text?(language: "zh" | "en"): {
        title: string;
        lead?: string;
        facts: ApprovalFact[];
        taskAutoApprove?: true;
        screenshot?: Approval["screenshot"];
        outward?: Approval["outward"];
        step?: string;
        why?: string;
      };
      modelOptions?: ApprovalModelOption[];
      evaluateModel?: Waiting["evaluateModel"];
      pauseBinding?: string;
      directRunRemember?: Approval["directRunRemember"];
      /** Declared level-2 needs shown on a single upfront preflight card. */
      preflightItems?: ApprovalPreflightItem[];
      onPreflightApproved?(indexes?: number[]): void;
      /** A derived card can be shown under the originating message while another run waits. */
      lifetimeRunId?: string;
    },
    folderChange?: ApprovalFolderChange,
  ): Promise<ApprovalFinalStatus> {
    context.signal.throwIfAborted();
    const { deps } = this;
    const guest = this.isExternalRequest(context);
    const fileRead =
      result.reason === WINDOWS_FILE_READ_CONFIRMATION &&
      (result.category === "list_dir" || result.category === "read_file")
        ? result.category
        : undefined;
    const pauseRepo = new ApprovalPausesRepo(deps.db);
    const callHash = approvalCallHash(call);
    const factsHash = approvalFactsHash(context, call, result, isolation, card?.pauseBinding);
    const resumed =
      !card?.connectorNetworkSite &&
      transaction(deps.db, () => {
        const answer = pauseRepo.consume(context.runId, callHash, factsHash, call.id);
        if (answer?.status === "allowed") {
          if (lifecycle?.resuming) lifecycle.resuming(pauseRepo.takeChoice(context.runId, call.id));
          onAllowed?.();
          if (result.reason === ACP_CREATE_CONFIRM) lifecycle?.resumedApproval?.(answer.approvalId);
        }
        return answer?.status;
      });
    if (resumed) return Promise.resolve(resumed);
    const taskWebScope =
      !guest && call.tool === "web_fetch" && result.taskWebReadAvailable
        ? this.taskScope(context)
        : undefined;
    const editorSessionShape =
      !guest && call.tool === "run_command" && result.risk === "normal" && this.webScope(context)
        ? result.editorSessionShape
        : undefined;
    const botName = auditText(this.bots.get(context.botId)?.name ?? "Bot", deps.redactor);
    const device = context.executionDevice
      ? {
          name: auditText(context.executionDevice.name, deps.redactor),
          target: context.executionDevice.target,
        }
      : undefined;
    // Acceptance 2026-11-25: a custom image provider showed as its UUID on the card and in the
    // remember text; people know it by the name they gave it.
    const providerLabel = (id: string) => auditText(this.providerName(id) ?? id, deps.redactor);
    const imageProvider =
      call.tool === "image_generation" && typeof call.input.provider === "string"
        ? providerLabel(call.input.provider)
        : undefined;
    const connector = card?.connector
      ? {
          ...card.connector,
          name: auditText(card.connector.name, deps.redactor),
          tool: auditText(card.connector.tool, deps.redactor, 4096),
        }
      : undefined;
    const localRead = notificationReadCommand(result);
    const nativeRead =
      call.tool === "run_command" &&
      Object.keys(call.input).every((key) => key === "command") &&
      localRead &&
      call.input.command === localRead &&
      deps.redactor.redact(localRead) === localRead &&
      isolation.available &&
      this.cardCategory(call, result) === "run_command" &&
      !card?.text &&
      !card?.title &&
      !card?.directRunRemember &&
      !device &&
      !this.isExternalRequest(context) &&
      !context.groupId &&
      !context.executionTaskId &&
      !context.routineRunId
        ? localRead
        : undefined;
    const topicId = call.tool === "read_messages" ? call.input.conversationId : undefined;
    const privateTopic =
      result.messengerGroup !== undefined && typeof topicId === "string"
        ? auditText(new ConversationsRepo(deps.db).get(topicId)?.title ?? "", deps.redactor, 80) ||
          undefined
        : undefined;
    // The card is written in both languages so it follows a later language switch;
    // `title` / `facts` keep the language of the moment (audit, notifications, older readers).
    const textFor = (
      language: "zh" | "en",
    ): { title: string; shown: string; lead?: string; facts: ApprovalFact[] } => {
      const zh = language === "zh";
      const shared =
        result.messengerGroup === undefined
          ? undefined
          : messengerGroupText(
              call.tool,
              auditText(result.messengerGroup, deps.redactor, 120),
              privateTopic,
              botName,
              context.routineSource === "routine",
              language,
            );
      const described = card?.text?.(language);
      if (described) {
        const facts = described.facts.map((fact) => ({
          ...fact,
          value: auditText(fact.value, deps.redactor, 2000),
          ...(fact.label ? { label: fact.label.slice(0, 80) } : {}),
        }));
        const title = auditText(described.title, deps.redactor);
        return {
          title,
          shown: title,
          ...(described.lead || shared
            ? {
                lead: auditText(
                  [shared?.lead, described.lead].filter(Boolean).join(zh ? "" : " "),
                  deps.redactor,
                  1000,
                ),
              }
            : {}),
          facts,
        };
      }
      const display = approvalDisplay(
        call,
        // The title names the connection and tool; their internal ids are not for people.
        connector
          ? result.facts.filter(
              (fact) =>
                fact.kind !== "read" ||
                (fact.value !== connector.id && fact.value !== card?.connector?.tool),
            )
          : (card?.facts ?? result.facts).filter(
              // "Permission cannot be remembered" beside the offer to remember the folder.
              (fact) =>
                !(
                  result.reason === PERSONAL_FILE_READ_CONFIRM &&
                  result.canRemember &&
                  fact.kind === "warning" &&
                  fact.value === "incomplete_analysis"
                ),
            ),
        language,
        botName,
        {
          secrets: !!result.secretUses?.length,
          fileRead,
          ...((fileRead === "list_dir" || call.tool === "list_dir") && result.path && !device
            ? { listing: { path: result.path.path, home: deps.userHome, platform: deps.platform } }
            : {}),
          ...(imageProvider ? { imageProvider } : {}),
          ...(connector
            ? {
                connector: {
                  name: connector.name,
                  tool: connector.label?.[language] || connector.tool,
                },
              }
            : {}),
        },
      );
      // A command has no single path: the card names the first place it would read.
      const broadTarget = result.path?.path ?? result.shownFolders?.[0] ?? result.outsideReads?.[0];
      if (result.reason === BROAD_LISTING_CONFIRM && broadTarget) {
        const broad = broadListingText(
          call.tool,
          broadTarget,
          deps.userHome,
          deps.platform,
          botName,
          language,
        );
        display.title = broad.title;
        display.facts.push({ kind: "warning", value: broad.note });
      }
      const folder = result.grantScope?.kind === "folder" ? result.grantScope.path : undefined;
      if (result.reason === PERSONAL_FILE_READ_CONFIRM && folder) {
        const personal = personalFileText(
          call.tool,
          result.shownFolders ? [] : (result.outsideReads ?? []),
          folder,
          botName,
          language,
        );
        display.title = personal.title;
        display.facts.push({ kind: "warning", value: personal.note });
      }
      if (result.wholePersonalFolder && result.canRemember && folder)
        display.facts.push({ kind: "warning", value: wholeFolderNote(folder, language) });
      if (result.secretUses?.length)
        display.facts.push({
          kind: "warning",
          value: zh
            ? `访问令牌（不会显示值）：${result.secretUses.map((use) => use.name).join("、")}`
            : `Access tokens (values hidden): ${result.secretUses.map((use) => use.name).join(", ")}`,
        });
      const deviceScope = device ? `${device.name} (${device.target})` : undefined;
      if (device && deviceScope) {
        display.facts.push({
          kind: "warning",
          value: `${zh ? "执行设备" : "Execution device"}: ${deviceScope}`,
        });
        if (call.tool === "run_command" && !fileRead)
          display.title = zh
            ? `${botName} 想在 ${device.name} 上运行命令`
            : `${botName} wants to run a command on ${device.name}`;
      }
      if (result.canRemember && result.grantScope) {
        const scope = result.grantScope;
        const description =
          scope.kind === "send_target"
            ? scope.target
            : scope.kind === "programs"
              ? // A pinned script is named by its content's digest; say so in words.
                `${scope.root} (${scope.programs
                  .filter((program) => !program.startsWith("script-file:"))
                  .map((program) =>
                    program.startsWith("script:")
                      ? zh
                        ? "按内容核对过的脚本"
                        : "a script checked by its content"
                      : program,
                  )
                  .join(", ")})`
              : scope.kind === "domain" || scope.kind === "submit"
                ? scope.domain
                : scope.kind === "private_origin"
                  ? zh
                    ? `仅此 Bot 浏览器访问内网地址 ${scope.origin}（云元数据与 Pi Bot 自身服务始终禁止，可随时在权限里撤销）`
                    : `This Bot browser accessing private address ${scope.origin} (cloud metadata and Pi Bot's own services stay blocked; revocable anytime in Permissions)`
                  : scope.kind === "folder"
                    ? scope.path
                    : scope.kind === "apps"
                      ? scope.apps.join(", ")
                      : scope.kind === "login"
                        ? credentialSiteLabel(scope.site)
                        : scope.kind === "connector" || scope.kind === "connector_tool"
                          ? connector?.id === scope.connectorId
                            ? connector.name
                            : scope.connectorId
                          : scope.kind === "secret"
                            ? scope.name
                            : scope.kind === "web_read"
                              ? zh
                                ? "读取公开网页（只读获取；不含 Bot 浏览器、登录、提交表单和内网地址）"
                                : "Reading public web pages (read-only fetch; not the Bot browser, logins, form submissions or private addresses)"
                              : scope.kind === "paid_image"
                                ? zh
                                  ? `这个 Bot 用 ${providerLabel(scope.provider)} / ${scope.model} 付费生成图片（换模型会再问）`
                                  : `This Bot generating paid images with ${providerLabel(scope.provider)} / ${scope.model} (another model asks again)`
                                : scope.kind === "bot_pair"
                                  ? zh
                                    ? `这个 Bot ${scope.access === "read" ? "读取" : "联系"}同一个 Bot（${this.bots.get(scope.botId)?.name ?? scope.botId}）；发消息和读聊天分开记住`
                                    : `This Bot ${scope.access === "read" ? "reading" : "messaging"} the same Bot (${this.bots.get(scope.botId)?.name ?? scope.botId}); messaging and reading are remembered separately`
                                  : scope.kind === "project_trust"
                                    ? zh
                                      ? `信任此项目文件夹：${scope.root}（可随时在权限里撤销）`
                                      : `Trust this project folder: ${scope.root} (revocable anytime in Permissions)`
                                    : scope.kind === "account_cli_read"
                                      ? zh
                                        ? `在 ${scope.root} 中用 ${scope.program} 只读查看信息`
                                        : `Read-only ${scope.program} queries in ${scope.root}`
                                      : scope.kind === "docker_project"
                                        ? zh
                                          ? `在 ${scope.root} 中运行仅限本项目的 Docker 容器（不含宿主挂载或特权模式）`
                                          : `Project-only Docker containers in ${scope.root} (no host mounts or privileged mode)`
                                        : scope.kind === "outside_command"
                                          ? zh
                                            ? `在 ${scope.root} 中不经沙箱运行这一类命令：${scope.shape}`
                                            : `Run this kind of command without the sandbox in ${scope.root}: ${scope.shape}`
                                          : scope.kind === "outside_tls"
                                            ? zh
                                              ? `在 ${scope.root} 中允许 ${scope.program} 在 Windows 沙箱外联网运行`
                                              : `Run ${scope.program} outside the Windows sandbox in ${scope.root}`
                                            : scope.root;
        display.facts.push({
          kind: "warning",
          value: `${zh ? "记住授权的实际范围" : "Actual scope of remembered permission"}: ${deviceScope ? `${deviceScope} · ` : ""}${description}`,
        });
      }
      if (shared)
        return {
          title: shared.title,
          shown: context.routineName
            ? `${context.routineName} (${zh ? "例行任务" : "routine"}) · ${shared.title}`.slice(
                0,
                200,
              )
            : shared.title,
          lead: shared.lead,
          // The topic is named in the title; its internal id is not for people.
          facts: call.tool === "read_messages" ? [] : display.facts,
        };
      const sent = () =>
        result.facts
          .filter((f) => f.kind === "read")
          .map((f) => auditLeaf(f.value, deps.redactor))
          .join(zh ? "、" : ", ");
      const title = nativeRead
        ? zh
          ? `隔离环境中的只读命令：${nativeRead}`
          : `Read-only command in the isolated workspace: ${nativeRead}`
        : result.category === "read_ai_config"
          ? zh
            ? `${botName} 想读其他 AI 工具的配置`
            : `${botName} wants to read another AI tool's configuration`
          : call.tool === "send_file"
            ? zh
              ? `${botName} 想把 ${sent()} 发给你`
              : `${botName} wants to send you ${sent()}`
            : call.tool === "web_search" && result.reason === "search_disclosure_required"
              ? zh
                ? "免 Key 搜索服务：查询词可能发给 DuckDuckGo（duckduckgo.com）或 Microsoft Bing（bing.com）"
                : "Keyless search: queries may be sent to DuckDuckGo (duckduckgo.com) or Microsoft Bing (bing.com)"
              : call.tool === "web_search" && result.domain === "cn.bing.com"
                ? zh
                  ? "查询词会发给 Microsoft Bing（bing.com）"
                  : "Queries will be sent to Microsoft Bing (bing.com)"
                : (card?.title?.(language) ?? display.title);
      return {
        title,
        shown: context.routineName
          ? `${context.routineName} (${zh ? "例行任务" : "routine"}) · ${title}`.slice(0, 200)
          : title,
        facts: display.facts,
      };
    };
    const texts = { zh: textFor("zh"), en: textFor("en") };
    // Display only and the same in both languages; the decision is bound by the call itself.
    const screenshot = card?.text?.(context.language).screenshot;
    const outward = card?.text?.(context.language).outward;
    const action = actionOf(call.tool, result);
    const { title, shown, facts } = texts[context.language];
    const searchDisclosure =
      call.tool === "web_search" && result.reason === "search_disclosure_required"
        ? {
            provider: "keyless" as const,
            querySummary: deps.redactor
              .redact(String(call.input.query ?? ""))
              .replace(/[\p{Cc}\p{Cf}]/gu, " ")
              .slice(0, 240),
          }
        : undefined;
    const auditFields = {
      ...auditToolFields(call, deps.redactor, result, deps.capabilityTools),
      botName: auditText(this.bots.get(context.botId)?.name ?? "Bot", deps.redactor),
      source:
        result.reason === ACP_CREATE_CONFIRM
          ? ("acp" as const)
          : (context.routineSource ?? context.auditSource ?? ("chat" as const)),
      ...(context.routineRunId ? { routineRunId: context.routineRunId } : {}),
    };
    const roundAllowable = this.runAllowable(
      context,
      result,
      !card?.computer &&
        !card?.login &&
        !card?.connectorNetworkSite &&
        !connector &&
        !card?.modelOptions?.length &&
        !context.delegatedRecoveryCalls?.has(call.id),
      this.cardCategory(call, result),
    );
    // This computer runs Windows and has not agreed to run ordinary commands directly.
    const windowsWithoutConsent =
      deps.platform === "win32" && this.settings.get().yoloUnisolatedCommands !== true;
    const category = this.cardCategory(call, result);
    const step = (language: "zh" | "en", part: "step" | "why") => {
      const value = card?.text?.(language)[part];
      return value ? auditText(value, deps.redactor, 300) : undefined;
    };
    const described = (part: "step" | "why") => {
      const [zh, en] = [step("zh", part), step("en", part)];
      return zh && en ? { zh, en } : undefined;
    };
    const phoneAllowable = roundAllowable && !!this.phones.scope(context, result);
    const commandAllowable =
      !guest && !result.secretUses?.length && !!this.commands.scope(context, result);
    const plainSummary = buildApprovalPlainSummary(
      call,
      result,
      category as Approval["category"],
      deps.redactor,
      {
        preflightItems: card?.preflightItems,
        hasLogin: !!card?.login,
        hasComputer: !!card?.computer,
        step: described("step"),
        why: described("why"),
      },
    );
    let repeatSuggestion: Approval["repeatSuggestion"];
    if (
      !guest &&
      !context.routineRunId &&
      !context.executionTaskId &&
      !card?.preflightItems?.length
    ) {
      const oldest = this.runCardCounts.keys().next().value;
      if (!this.runCardCounts.has(context.runId) && this.runCardCounts.size >= 512 && oldest)
        this.runCardCounts.delete(oldest);
      const nextCount = (this.runCardCounts.get(context.runId) ?? 0) + 1;
      this.runCardCounts.set(context.runId, nextCount);
      context.approvalCardCount = nextCount;
      if (
        nextCount >= 3 &&
        result.risk === "normal" &&
        category !== "send_out" &&
        category !== "settings_change" &&
        !card?.computer &&
        !card?.login
      ) {
        const folderPath = result.cwd ?? context.runWorkplace?.cwd;
        const remoteRun = context.runWorkplace?.boundary.location?.target.startsWith("runner:");
        // Offering trust that leaves this card asking made people press it again and again.
        const projectFolder =
          result.projectTrustHelps === true && !remoteRun && isProjectFolder(folderPath);
        if (projectFolder || result.canRemember)
          repeatSuggestion = {
            count: nextCount,
            kind: category,
            projectFolder,
            ...(folderPath ? { folderPath: folderPath.slice(0, 4096) } : {}),
          };
      }
    }
    const batchGroupId =
      !guest &&
      !context.routineRunId &&
      result.risk === "normal" &&
      !card?.computer &&
      !card?.login &&
      !card?.preflightItems?.length &&
      category !== "send_out" &&
      category !== "settings_change" &&
      result.messengerGroup === undefined &&
      // "Allow all" over a batch would answer the home or disk listing without its own card.
      result.reason !== BROAD_LISTING_CONFIRM &&
      result.reason !== PERSONAL_FILE_READ_CONFIRM &&
      result.reason !== PERSON_VALUE_CONFIRM &&
      result.reason !== OUTWARD_STEP_CONFIRM &&
      result.reason !== REPEAT_PRESS_CONFIRM
        ? context.runId
        : undefined;
    const input = {
      botId: context.botId,
      runId: context.runId,
      messageId: context.messageId,
      toolCallId: call.id,
      category,
      risk: result.risk,
      title: shown,
      plainSummary,
      ...(result.afterUntrustedSource
        ? { afterUntrustedSource: result.afterUntrustedSource.slice(0, 200) }
        : {}),
      ...(repeatSuggestion ? { repeatSuggestion } : {}),
      ...(card?.preflightItems?.length ? { preflightItems: card.preflightItems } : {}),
      ...(batchGroupId ? { batchGroupId } : {}),
      localized: {
        zh: {
          title: texts.zh.shown,
          ...(texts.zh.lead ? { lead: texts.zh.lead } : {}),
          facts: texts.zh.facts,
        },
        en: {
          title: texts.en.shown,
          ...(texts.en.lead ? { lead: texts.en.lead } : {}),
          facts: texts.en.facts,
        },
      },
      ...(searchDisclosure ? { searchDisclosure } : {}),
      ...(!guest &&
      call.tool === "web_fetch" &&
      result.risk === "normal" &&
      result.conversationWebDomain &&
      this.webScope(context)
        ? { conversationWebDomain: result.conversationWebDomain }
        : {}),
      ...(taskWebScope ? { taskWebRead: true as const } : {}),
      ...(editorSessionShape ? { editorSession: true as const } : {}),
      ...(result.reason === ACP_CREATE_CONFIRM ? { pibotConfirmation: true as const } : {}),
      // Routines run unattended in their own topic, which never takes YOLO.
      ...(!guest && card?.text?.("en").taskAutoApprove && !context.routineRunId
        ? {
            taskAutoApprove: true as const,
            ...(windowsWithoutConsent ? { windowsCommandsAsk: true as const } : {}),
          }
        : {}),
      // Offered with the round consent it comes with, so only where "allow this round" is.
      ...(!guest &&
      windowsWithoutConsent &&
      isolation.reason === "windows_unisolated" &&
      result.reason === "windows_unisolated" &&
      result.risk === "normal" &&
      roundAllowable
        ? { windowsConsentOffer: true as const }
        : {}),
      ...(!guest &&
      call.tool === "run_command" &&
      isolation.reason === "windows_unisolated" &&
      this.canOfferWinNativeSandbox()
        ? { winNativeSandboxOffer: true as const }
        : {}),
      ...(card?.computer ? { computer: card.computer } : {}),
      ...(screenshot ? { screenshot } : {}),
      ...(outward ? { outward } : {}),
      ...(action ? { action } : {}),
      ...(card?.login ? { login: card.login } : {}),
      ...(card?.connectorNetworkSite ? { connectorNetworkSite: card.connectorNetworkSite } : {}),
      ...(connector
        ? {
            connectorCall: {
              bot: botName,
              name: connector.name,
              tool: connector.tool,
              ...(connector.label ? { label: connector.label } : {}),
            },
          }
        : {}),
      facts,
      ...(result.videoModel ? { videoModel: result.videoModel } : {}),
      ...(card?.modelOptions ? { modelOptions: card.modelOptions } : {}),
      // A phone card offers the conversation; the round stays on it for older clients, which do
      // not know the conversation answer and would otherwise have to confirm every single step.
      explanation: [
        ...(result.explanation ?? []),
        ...(phoneAllowable
          ? [{ axis: "grant" as const, code: CONVERSATION_PHONE, effect: "info" as const }]
          : []),
        ...(commandAllowable
          ? [{ axis: "grant" as const, code: CONVERSATION_COMMAND, effect: "info" as const }]
          : []),
        ...(roundAllowable
          ? [{ axis: "grant" as const, code: RUN_ALLOWABLE, effect: "info" as const }]
          : []),
      ],
      ...(!guest && result.canRemember && result.grantScope
        ? { grantScope: result.grantScope }
        : {}),
      ...(!guest &&
      result.canRemember &&
      result.grantScope?.kind === "paid_image" &&
      providerLabel(result.grantScope.provider) !== result.grantScope.provider
        ? { grantScopeProviderName: providerLabel(result.grantScope.provider) }
        : {}),
      ...(result.secretUses?.length
        ? {
            secretUses: result.secretUses,
            rememberOnly: "secrets" as const,
            canRememberSecrets: !guest && result.canRememberSecrets === true,
          }
        : {}),
      canRemember: !guest && !context.routineRunId && result.canRemember,
      ...(!guest && card?.directRunRemember !== undefined
        ? {
            directRunRemember: card.directRunRemember && {
              program: card.directRunRemember.program,
              folder: deps.redactor.redact(card.directRunRemember.folder).slice(0, 4096),
            },
          }
        : {}),
      ...(folderChange ? { canAddWritableFolder: true } : {}),
      canPreauthorize: context.routineSource === "routine" && !!consent?.available,
      ...(context.routineSource === "routine" && consent?.available
        ? {
            preauthorizeDefault: true as const,
            ...(consent.scope ? { preauthorizeScope: consent.scope } : {}),
          }
        : {}),
      ...(context.routineRunId && !consent?.available && consent?.nonRememberableReason
        ? { nonPreauthorizableReason: consent.nonRememberableReason }
        : {}),
      ...(context.routineRunId
        ? { routineRunId: context.routineRunId, source: context.routineSource ?? "routine" }
        : {}),
      expiresAt: new Date(
        Date.now() +
          (card?.waitMs ??
            (context.routineRunId ? (context.routineApprovalWaitMs ?? 86400000) : 600000)),
      ).toISOString(),
      isolation:
        isolation.reason === "windows_unisolated"
          ? {
              ...isolationView(isolation),
              windowsYoloConsent: this.settings.get().yoloUnisolatedCommands === true,
            }
          : isolationView(isolation),
      ...(result.command && !fileRead ? { command: result.command } : {}),
      ...(result.url ? { url: result.url } : {}),
      ...(result.domain ? { domain: result.domain } : {}),
    };
    const approval = transaction(deps.db, () => {
      const value = this.repo.create(
        redactValue(input, deps.redactor) as Parameters<ApprovalsRepo["create"]>[0],
        card?.waitMs,
      );
      this.audit.append({
        botId: context.botId,
        runId: context.runId,
        kind: "approval.requested",
        summary: title,
        detail: {
          ...auditFields,
          approvalId: value.id,
          toolCallId: call.id,
          category: value.category,
          risk: value.risk,
        },
      });
      // The checkpoint and approval must commit together; a failed hook cannot leave an orphan.
      try {
        lifecycle?.requested(value);
      } catch (error) {
        context.routineClock?.resume("approval");
        context.executionClock?.resume("approval");
        throw error;
      }
      return value;
    });
    const timing = context.toolTiming?.(call.id);
    const endWait = timing?.enter("approvalWait");
    const evaluatePolicy = evaluate;
    evaluate = () => (timing ? timing.measure("policy", evaluatePolicy) : evaluatePolicy());
    return new Promise<ApprovalFinalStatus>((resolve, reject) => {
      const lifetime = new AbortController();
      context.routineClock?.pause("approval");
      context.executionClock?.pause("approval");
      let timer: ReturnType<typeof setTimeout>;
      let finished = false;
      const cleanup = () => {
        context.routineClock?.resume("approval");
        context.executionClock?.resume("approval");
        finished = true;
        clearTimeout(timer);
        context.signal.removeEventListener("abort", abort);
        this.waiting.delete(approval.id);
        lifetime.abort();
      };
      const automatic = (status: ApprovalFinalStatus) => {
        try {
          finish(status);
        } catch (error) {
          cleanup();
          reject(error);
          deps.logger.error("Approval finalization failed");
        }
      };
      const pause = () => {
        if (finished) return;
        // An ACP creation belongs to the live editor turn, not a detached continuation.
        if (approval.pibotConfirmation) {
          automatic("expired");
          return;
        }
        if (!context.pauseForApproval || context.routineRunId) {
          automatic(
            context.routineRunId || result.category === "settings_change"
              ? "expired"
              : "auto_denied",
          );
          return;
        }
        try {
          transaction(deps.db, () => {
            pauseRepo.pause(approval.id, callHash, factsHash);
            const messages = new MessagesRepo(deps.db);
            const usage = messages.get(context.messageId)?.usage;
            messages.update(context.messageId, {
              usage: {
                ...(usage && typeof usage === "object" && !Array.isArray(usage) ? usage : {}),
                executionPause: { reason: "approval", summary: "" },
              },
            });
            this.audit.append({
              botId: context.botId,
              runId: context.runId,
              kind: "approval.paused",
              summary: "Approval expired; waiting for you / 审批到期暂停，等你确认",
              detail: {
                approvalId: approval.id,
                toolCallId: call.id,
                actor: "system",
                reasonCode: "approval_timeout_paused",
              },
            });
          });
          cleanup();
          context.pauseForApproval(approval.id);
          deps.peer.emit("inbox.changed", {});
          resolve("cancelled");
        } catch (error) {
          cleanup();
          reject(error);
        }
      };
      const abort = () => automatic("cancelled");
      const finish = (
        status: ApprovalFinalStatus,
        remember = false,
        current?: PolicyResult,
        preauthorize = false,
        answeredBy: ResolvedBy | "notification" = "user",
        rememberSecrets: string[] = [],
        connectorChoice?: "once" | "bot" | "all",
        folderChange?: PreparedApprovalFolderChange,
        allowConversation = false,
        allowTaskWeb = false,
        allowSession = false,
        modelOption?: ApprovalModelOption,
        rememberDirectRun = false,
        allowRun = false,
        trustProjectFolder = false,
        preflightApproved?: number[],
      ) => {
        if (finished) return;
        const notificationAnswer = answeredBy === "notification";
        const by: ResolvedBy = answeredBy === "notification" ? "user" : answeredBy;
        const checked = current?.explanation ?? result.explanation;
        const terminal =
          status === "allowed"
            ? {
                axis: by === "yolo" ? ("yolo" as const) : ("grant" as const),
                code:
                  by === "yolo"
                    ? "yolo"
                    : by === "task"
                      ? "approval_task_web_allowed"
                      : "approval_user_allowed",
                effect: "allow" as const,
              }
            : {
                axis: "grant" as const,
                code:
                  status === "denied"
                    ? "approval_user_denied"
                    : status === "cancelled"
                      ? "approval_cancelled"
                      : "approval_expired",
                effect: "deny" as const,
              };
        const resolvedExplanation = [
          ...checked,
          ...(rememberSecrets.length
            ? [
                {
                  axis: "secret" as const,
                  code: "remember_secret_checked",
                  effect: "info" as const,
                },
              ]
            : []),
          ...(remember
            ? [{ axis: "grant" as const, code: "remember_grant_checked", effect: "info" as const }]
            : []),
          ...(current?.decision === "deny" ? [] : [terminal]),
        ];
        transaction(deps.db, () => {
          folderChange?.commit();
          // First-use access widening is gone (no card offers it since a
          // migration); an old client's choice can only confirm this one call.
          if (connectorChoice === "all" || connectorChoice === "bot")
            throw new RpcError(-32602, "Invalid connector consent");
          if (preauthorize) {
            if (status !== "allowed" || !approval.canPreauthorize || !consent?.available)
              throw new RpcError(-32602, "Approval cannot preauthorize this routine");
            consent.allow(approval);
          }
          const sandboxConsent =
            current?.reason === "local_service_once" || current?.reason === "system_service_once";
          if (remember && sandboxConsent && current) {
            const folder = current.cwd;
            const program = current.analysis?.commands?.[0]?.program;
            const target = current.facts.findLast((fact) => fact.kind === "network")?.value;
            if (!folder || !program || !target || deps.platform !== "darwin")
              throw new RpcError(-32602, "Sandbox consent changed");
            const repo = new SettingsRepo(deps.db);
            const settings = repo.get();
            if (settings.strictSandbox) throw new RpcError(-32602, "Sandbox consent changed");
            if (current.reason === "system_service_once") {
              if (!rememberableSystemService(target))
                throw new RpcError(-32602, "Sandbox consent changed");
              const entries = settings.sandboxAutoSystemServices ?? [];
              repo.set({
                sandboxAutoSystemServices: [
                  ...entries.filter(
                    (e) => !(e.folder === folder && e.program === program && e.service === target),
                  ),
                  { folder, program, service: target, createdAt: Date.now() },
                ].slice(-256),
              });
            } else {
              const entries = settings.sandboxAutoLocalServices ?? [];
              repo.set({
                sandboxAutoLocalServices: [
                  ...entries.filter(
                    (e) => !(e.folder === folder && e.program === program && e.target === target),
                  ),
                  { folder, program, target, createdAt: Date.now() },
                ].slice(-256),
              });
            }
            this.audit.append({
              botId: context.botId,
              runId: context.runId,
              kind: "permissions.changed",
              summary: "Sandbox permission remembered / 已记住沙箱授权",
              detail: { actor: "user", reasonCode: "sandbox_permission_remembered" },
            });
          }
          // The default Pi's management and dispatch cards remember by changing Pi's own level
          // to "always" (the same switch as its permissions page); no grant is created.
          const levelRemember = remember && isPiManagerCategory(approval.category);
          if (levelRemember) {
            if (status !== "allowed" || !this.bots.get(context.botId)?.isMain)
              throw new RpcError(-32602, "Approval cannot be remembered");
            const permissions = new PermissionsRepo(deps.db);
            permissions.setBotOverrides(context.botId, {
              ...(permissions.getBotOverrides(context.botId) ?? {}),
              [approval.category]: "always",
            });
            // Owner 2026-12-02: with no card later, "auto-approve this task" is remembered with it.
            if (approval.category === "work_dispatch")
              this.settings.set({ piDispatchAutoApprove: this.taskAutoApproved.has(approval.id) });
            this.audit.append({
              botId: context.botId,
              runId: context.runId,
              kind: "permissions.changed",
              summary: "Permission set to always from a card / 已从卡片改成总是允许",
              detail: {
                actor: "user",
                category: approval.category,
                approvalId: approval.id,
                reasonCode: "pi_manager_always",
                ...(approval.category === "work_dispatch" && this.taskAutoApproved.has(approval.id)
                  ? { taskAutoApprove: true }
                  : {}),
              },
            });
          }
          // The card offered "auto-approve this task" to an "always" remembered before the choice
          // existed: record the answer so later dispatches go without a card again.
          if (
            !levelRemember &&
            status === "allowed" &&
            approval.category === "work_dispatch" &&
            current?.reason === DISPATCH_AUTO_APPROVE_OFFER
          )
            this.settings.set({ piDispatchAutoApprove: this.taskAutoApproved.has(approval.id) });
          if ((remember && !sandboxConsent && !levelRemember) || rememberSecrets.length) {
            if (approval.category === "memory")
              throw new RpcError(-32602, "Memory approval cannot be remembered");
            // Separate controls: a legacy remember=true can never authorize secret or command
            // persistence on a combined card. Only the explicitly selected names are saved.
            const scopes = rememberSecrets.length
              ? rememberSecrets.map((name) => ({ kind: "secret" as const, name }))
              : [current && createGrantScope(current)];
            for (const scope of scopes) {
              if (!scope) throw new RpcError(-32602, "Approval cannot be remembered");
              const grant = this.grants.create({
                botId: context.botId,
                // A command card that names one site remembers the site, not the program.
                category:
                  scope.kind === "secret"
                    ? "run_command"
                    : scope.kind === "domain"
                      ? "web"
                      : approval.category,
                scope,
                ...((context.permissionGroupId ?? context.groupId)
                  ? { groupId: context.permissionGroupId ?? context.groupId }
                  : {}),
              });
              this.audit.append({
                botId: context.botId,
                runId: context.runId,
                kind: "grant.created",
                summary: "Permission remembered / 已记住授权",
                detail: {
                  ...auditFields,
                  grantId: grant.id,
                  category: grant.category,
                  approvalId: approval.id,
                  actor: "user",
                },
              });
            }
          }
          if (trustProjectFolder) {
            const folderPath = approval.repeatSuggestion?.folderPath;
            if (
              status !== "allowed" ||
              !approval.repeatSuggestion?.projectFolder ||
              !folderPath ||
              approval.risk === "danger"
            )
              throw new RpcError(-32602, "Invalid project-folder trust");
            const locationTarget = context.runWorkplace?.boundary.location?.target ?? "local";
            const grant = this.grants.create({
              botId: context.botId,
              category: "run_command",
              scope: { kind: "project_trust", root: folderPath, target: locationTarget },
              ...((context.permissionGroupId ?? context.groupId)
                ? { groupId: context.permissionGroupId ?? context.groupId }
                : {}),
            });
            this.audit.append({
              botId: context.botId,
              runId: context.runId,
              kind: "grant.created",
              summary: "Project folder trusted / 已信任此项目文件夹",
              detail: {
                ...auditFields,
                grantId: grant.id,
                category: grant.category,
                approvalId: approval.id,
                actor: "user",
                reasonCode: PROJECT_TRUST_REASON,
              },
            });
          }
          if (status === "allowed") {
            card?.onPreflightApproved?.(preflightApproved);
            onAllowed?.(rememberDirectRun);
          }
          if (modelOption && current?.videoModel)
            this.repo.selectModel(approval.id, context.language, modelOption, {
              videoModel: {
                provider: auditText(current.videoModel.provider, deps.redactor),
                id: auditText(current.videoModel.id, deps.redactor),
              },
              domain: current.domain,
            });
          if (!this.repo.resolve(approval.id, status, remember, resolvedExplanation))
            throw new RpcError(-32602, "Approval is no longer pending");
          if (by === "yolo" && status === "allowed")
            new ToolCallsRepo(deps.db).markYoloApproval(approval.id, approval.risk);
          this.audit.append({
            botId: context.botId,
            runId: context.runId,
            kind: "approval.resolved",
            summary: `Approval ${status}`,
            detail: {
              ...auditFields,
              ...(current?.videoModel
                ? auditToolFields(call, deps.redactor, current, deps.capabilityTools)
                : {}),
              policySteps: resolvedExplanation.map((step) => step.code),
              category: approval.category,
              approvalId: approval.id,
              toolCallId: call.id,
              decision: status === "allowed" ? "allow" : "deny",
              ...(rememberDirectRun ? {} : { remember }),
              ...(rememberDirectRun ? { reasonCode: "sandbox_outside_remember_requested" } : {}),
              ...(allowConversation
                ? {
                    reasonCode: this.offersPhone(approval)
                      ? CONVERSATION_PHONE
                      : this.offersCommand(approval)
                        ? CONVERSATION_COMMAND
                        : "conversation_web_read",
                  }
                : {}),
              ...(allowSession ? { reasonCode: "editor_session_command" } : {}),
              ...(allowRun ? { reasonCode: RUN_ALLOWABLE } : {}),
              ...(trustProjectFolder ? { reasonCode: PROJECT_TRUST_REASON } : {}),
              ...(allowTaskWeb || by === "task"
                ? { reasonCode: "task_web_read", target: taskWebScope, groupId: context.groupId }
                : {}),
              ...(connectorChoice ? { connectorConsent: connectorChoice } : {}),
              status,
              ...(by === "acp" ? { answeredVia: "acp" as const } : {}),
              ...(by === "user" && this.spoken.has(approval.id)
                ? { answeredVia: "voice" as const, risk: approval.risk }
                : {}),
              ...(notificationAnswer
                ? {
                    answeredVia: "system_notification" as const,
                    answerDevice: "local" as const,
                  }
                : {}),
              actor:
                current?.decision === "deny"
                  ? "system"
                  : by !== "user" && by !== "acp"
                    ? "automatic"
                    : status === "allowed" || status === "denied"
                      ? "user"
                      : "automatic",
              ...(current?.decision === "deny"
                ? { reasonCode: current.reason }
                : by === "yolo"
                  ? { reasonCode: "yolo" }
                  : {}),
            },
          });
        });
        folderChange?.committed();
        cleanup();
        const resolvedApproval = this.repo.get(approval.id);
        if (resolvedApproval) {
          try {
            lifecycle?.resolved(resolvedApproval, by);
          } catch (error) {
            reject(error);
            throw error;
          }
        }
        resolve(status);
        if (remember && isPiManagerCategory(approval.category)) this.levelChanged?.(context.botId);
        if (
          remember &&
          (current?.reason === "local_service_once" || current?.reason === "system_service_once")
        )
          deps.peer.emit("settings.changed", new SettingsRepo(deps.db).get());
        deps.peer.emit("approval.resolved", { id: approval.id, status, remembered: remember });
        deps.peer.emit("inbox.changed", {});
        if (preauthorize) deps.peer.emit("routines.changed", {});
      };
      timer = setTimeout(pause, Math.max(1, Date.parse(approval.expiresAt) - Date.now()));
      context.signal.addEventListener("abort", abort, { once: true });
      const notificationCommand =
        nativeRead && canShowNotificationActions(approval, result) ? nativeRead : undefined;
      this.waiting.set(approval.id, {
        notificationCommand,
        lifetimeRunId: card?.lifetimeRunId ?? context.runId,
        ...(taskWebScope ? { taskWebScope } : {}),
        ...(editorSessionShape ? { editorSessionShape } : {}),
        signal: AbortSignal.any([context.signal, lifetime.signal]),
        folderChange,
        approval,
        context,
        evaluate,
        modelOptions: approval.modelOptions,
        evaluateModel: card?.evaluateModel,
        onPreflightApproved: card?.onPreflightApproved,
        finish,
        expire: pause,
        detach: () => {
          cleanup();
          resolve("cancelled");
        },
      });
      try {
        const message = new MessagesRepo(deps.db).get(context.messageId);
        const conversation = message
          ? new ConversationsRepo(deps.db).get(message.conversationId)
          : undefined;
        const conversationKey = conversation?.groupId
          ? `group:${conversation.groupId}`
          : `dm:${context.botId}`;
        new SidebarRepo(deps.db).activity(conversationKey, true);
        deps.peer.emit("sidebar.changed", { conversationKey });
        deps.peer.emit("approval.requested", approval);
        deps.peer.emit("inbox.changed", {});
      } catch (error) {
        automatic("cancelled");
        reject(error);
        return;
      }
      if (context.signal.aborted) abort();
      if (deps.host.notify)
        void Promise.resolve()
          .then(() => {
            const notification = approvalNotification({
              approval,
              answerable: !!notificationCommand,
              language: resolvePersonaLanguage(
                this.settings.get().language,
                Intl.DateTimeFormat().resolvedOptions().locale,
              ),
            });
            return deps.host.notify?.(
              {
                ...notification,
                botId: context.botId,
                approvalId: approval.id,
                tab: "permissions",
                ...(context.routineRunId ? { routineRunId: context.routineRunId } : {}),
                ...(context.conversationId && !context.groupId
                  ? { conversationId: context.conversationId, messageId: context.messageId }
                  : {}),
              },
              AbortSignal.any([context.signal, AbortSignal.timeout(5000)]),
            );
          })
          .catch(() => deps.logger.warn("Approval notification unavailable"));
    }).finally(() => endWait?.());
  }
  detachForPark(runId: string) {
    for (const value of this.waiting.values())
      if (value.context.runId === runId && value.context.routineRunId) value.detach();
  }
  /** Cards still waiting whose run matches (YOLO lets a conversation's cards through). */
  waitingIn(match: (context: ToolRunContext) => boolean): Approval[] {
    return [...this.waiting.values()]
      .filter((waiter) => match(waiter.context))
      .map((waiter) => waiter.approval);
  }
  /** Whether the person allowed this dispatch card with "auto-approve this task" (once). */
  takeTaskAutoApprove(approvalId: string) {
    return this.taskAutoApproved.delete(approvalId);
  }
  /** Pi's dispatch level was remembered before the "auto-approve this task" choice existed. */
  offersDispatchAutoApprove() {
    return this.settings.get().piDispatchAutoApprove === undefined;
  }
  /**
   * A dispatch with no card: whether the person chose "auto-approve this task" when they told Pi
   * not to ask again. Lowering Pi's dispatch level from "always" withdraws it as well.
   */
  remembersDispatchAutoApprove(level: string | undefined) {
    return level === "always" && this.settings.get().piDispatchAutoApprove === true;
  }
  async resolve(
    id: string,
    decision: "allow" | "deny",
    remember: boolean,
    preauthorize = false,
    by: ResolvedBy = "user",
    rememberSecrets: string[] = [],
    connectorConsent?: "once" | "bot" | "all",
    allowConversation = false,
    allowTaskWeb = false,
    allowSession = false,
    modelOptionId?: string,
    rememberDirectRun = false,
    allowRun = false,
    autoApproveTask = false,
    notification = false,
    trustProjectFolder = false,
    preflightApproved?: number[],
    island = false,
  ): Promise<{ ok: true; superseded?: true }> {
    const waiter = this.waiting.get(id);
    if (
      notification &&
      (!waiter?.notificationCommand || !canAnswerCommandNotification(waiter.approval))
    )
      throw new RpcError(-32602, "approval_changed");
    const request = waiter?.approval ?? this.repo.get(id);
    if (island && decision === "allow" && (!request || !isSimpleIslandApproval(request)))
      throw new RpcError(-32602, "approval_requires_card");
    if (
      request &&
      (waiter
        ? this.isExternalRequest(waiter.context)
        : new RunsRepo(this.deps.db).externalRequest(request.runId))
    ) {
      if (by === "yolo" || by === "task") return { ok: true };
      if (
        by !== "user" ||
        remember ||
        preauthorize ||
        rememberSecrets.length ||
        (connectorConsent && connectorConsent !== "once") ||
        allowConversation ||
        allowTaskWeb ||
        allowSession ||
        rememberDirectRun ||
        allowRun ||
        autoApproveTask ||
        trustProjectFolder ||
        preflightApproved?.length
      )
        throw new RpcError(-32602, "external_request_owner_only");
    }
    if (
      trustProjectFolder &&
      (!waiter?.approval.repeatSuggestion?.projectFolder ||
        !waiter.approval.repeatSuggestion.folderPath ||
        waiter.approval.risk === "danger" ||
        waiter.context.routineRunId ||
        by !== "user" ||
        decision !== "allow" ||
        remember ||
        rememberDirectRun ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent ||
        allowConversation ||
        allowTaskWeb ||
        allowSession ||
        modelOptionId ||
        allowRun ||
        preflightApproved !== undefined)
    )
      throw new RpcError(-32602, "Invalid project-folder trust");
    if (
      preflightApproved !== undefined &&
      (!waiter?.approval.preflightItems?.length ||
        by !== "user" ||
        decision !== "allow" ||
        remember ||
        rememberDirectRun ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent ||
        allowConversation ||
        allowTaskWeb ||
        allowSession ||
        modelOptionId ||
        allowRun ||
        preflightApproved.some(
          (index) =>
            !Number.isInteger(index) ||
            index < 0 ||
            index >= (waiter.approval.preflightItems?.length ?? 0),
        ))
    )
      throw new RpcError(-32602, "Invalid preflight selection");
    if (autoApproveTask) {
      if (
        !(waiter?.approval ?? this.repo.get(id))?.taskAutoApprove ||
        by !== "user" ||
        decision !== "allow"
      )
        throw new RpcError(-32602, "Invalid task auto-approval");
      // Recorded before the answer so a parked card's resumed run finds it as well.
      const oldest = this.taskAutoApproved.values().next().value;
      if (this.taskAutoApproved.size >= 512 && oldest) this.taskAutoApproved.delete(oldest);
      this.taskAutoApproved.add(id);
    }
    if (
      allowRun &&
      (!waiter?.approval.explanation?.some((step) => step.code === RUN_ALLOWABLE) ||
        by !== "user" ||
        decision !== "allow" ||
        remember ||
        rememberDirectRun ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent ||
        allowConversation ||
        allowTaskWeb ||
        allowSession ||
        modelOptionId)
    )
      throw new RpcError(-32602, "Invalid round consent");
    if (by !== "user" && (waiter?.approval ?? this.repo.get(id))?.pibotConfirmation) {
      if (by === "yolo") return { ok: true as const };
      throw new RpcError(-32602, "acp_create_requires_pibot_confirmation");
    }
    if (
      rememberDirectRun &&
      (!waiter?.approval.directRunRemember ||
        by !== "user" ||
        decision !== "allow" ||
        remember ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent ||
        allowConversation ||
        allowTaskWeb ||
        allowSession ||
        modelOptionId)
    )
      throw new RpcError(-32602, "Invalid direct-run consent");
    const modelOption = waiter?.modelOptions?.find((option) => option.id === modelOptionId);
    if (
      modelOptionId &&
      (!modelOption ||
        !waiter?.evaluateModel ||
        decision !== "allow" ||
        by !== "user" ||
        remember ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent ||
        allowConversation ||
        allowTaskWeb ||
        allowSession)
    )
      throw new RpcError(-32602, "video_approval_changed");
    const storedPause = new ApprovalPausesRepo(this.deps.db).get(id);
    if (notification && storedPause) throw new RpcError(-32602, "approval_changed");
    if (storedPause && this.pausedResolve) {
      // Persistent/session grants require the new run's current authority, not a stopped waiter.
      if (
        remember ||
        rememberDirectRun ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent ||
        allowConversation ||
        allowTaskWeb ||
        allowSession ||
        allowRun ||
        trustProjectFolder ||
        preflightApproved !== undefined ||
        (by !== "user" && by !== "acp")
      )
        throw new RpcError(-32602, "Paused approval requires a one-time user decision");
      if (decision === "allow" && this.repo.get(id)?.computer && !storedPause.choice)
        throw new RpcError(-32602, "computer_grant_resolve_required");
      return this.pausedResolve(id, decision);
    }
    if (
      allowSession &&
      (!waiter?.approval.editorSession ||
        !waiter.editorSessionShape ||
        !this.webScope(waiter.context) ||
        (by !== "user" && by !== "acp") ||
        decision !== "allow" ||
        remember ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent ||
        allowConversation ||
        allowTaskWeb)
    )
      throw new RpcError(-32602, "Invalid session command consent");
    if (
      allowTaskWeb &&
      (!waiter?.approval.taskWebRead ||
        !waiter.taskWebScope ||
        this.taskScope(waiter.context) !== waiter.taskWebScope ||
        (by !== "user" && by !== "acp") ||
        decision !== "allow" ||
        remember ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent ||
        allowConversation)
    )
      throw new RpcError(-32602, "Invalid task website consent");
    if (
      connectorConsent !== undefined &&
      (!waiter?.approval.connectorConsent ||
        decision !== "allow" ||
        (by !== "user" && by !== "acp") ||
        remember ||
        preauthorize ||
        rememberSecrets.length)
    )
      throw new RpcError(-32602, "Invalid connector consent");
    if (
      allowConversation &&
      (!waiter ||
        !(
          this.offersPhone(waiter.approval) ||
          this.offersCommand(waiter.approval) ||
          (waiter.approval.conversationWebDomain && this.webScope(waiter.context))
        ) ||
        (by !== "user" && by !== "acp") ||
        decision !== "allow" ||
        remember ||
        preauthorize ||
        rememberSecrets.length ||
        connectorConsent)
    )
      throw new RpcError(-32602, "Invalid conversation website consent");
    // Legacy per-Bot remember remains compatible; only the explicit all choice expands access.
    if (connectorConsent === "bot") remember = true;
    if (
      rememberSecrets.length &&
      (remember || preauthorize || decision !== "allow" || (by !== "user" && by !== "acp"))
    )
      throw new RpcError(-32602, "Invalid secret consent");
    if (!waiter && this.repo.get(id)?.routineRunId && this.parkedResolve) {
      if (rememberSecrets.length) throw new RpcError(-32602, "Routine cannot remember secrets");
      return this.parkedResolve(id, decision, remember, preauthorize);
    }
    if (!waiter || this.repo.get(id)?.status !== "pending")
      throw new RpcError(-32602, "Approval is no longer pending");
    // An automatic resolution (including the YOLO error path) must leave this card pending.
    if (
      by !== "user" &&
      waiter.approval.category === "settings_change" &&
      waiter.approval.explanation?.some(
        (step) => step.code === SETTINGS_SECURITY_CONFIRM || step.code === LANGUAGE_PACK_CONFIRM,
      )
    )
      return { ok: true as const };
    if (
      by !== "user" &&
      (waiter.approval.connectorNetworkSite ||
        waiter.approval.preflightItems?.length ||
        waiter.context.delegatedHumanApproval ||
        waiter.context.delegatedRecoveryCalls?.has(waiter.approval.toolCallId))
    )
      return { ok: true as const };
    waiter.context.signal.throwIfAborted();
    if (preauthorize && (remember || decision !== "allow" || !waiter.approval.canPreauthorize))
      throw new RpcError(-32602, "Invalid routine consent");
    if (Date.now() >= Date.parse(waiter.approval.expiresAt)) {
      waiter.expire();
      if (
        !notification &&
        !waiter.context.routineRunId &&
        this.pausedResolve &&
        new ApprovalPausesRepo(this.deps.db).get(id)
      )
        return this.resolve(
          id,
          decision,
          remember,
          preauthorize,
          by,
          rememberSecrets,
          connectorConsent,
          allowConversation,
          allowTaskWeb,
          allowSession,
          modelOptionId,
          rememberDirectRun,
        );
      throw new RpcError(-32602, "Approval has expired");
    }
    if (decision === "deny") {
      waiter.finish("denied", false, undefined, false, notification ? "notification" : by);
      return { ok: true as const };
    }
    const selection = modelOption && (await waiter.evaluateModel?.(modelOption.id));
    const result = selection ? selection.result : await waiter.evaluate();
    waiter.context.signal.throwIfAborted();
    if (this.waiting.get(id) !== waiter || this.repo.get(id)?.status !== "pending")
      throw new RpcError(-32602, "Approval is no longer pending");
    if (Date.now() >= Date.parse(waiter.approval.expiresAt)) {
      waiter.expire();
      if (
        !notification &&
        !waiter.context.routineRunId &&
        this.pausedResolve &&
        new ApprovalPausesRepo(this.deps.db).get(id)
      )
        return this.resolve(
          id,
          decision,
          remember,
          preauthorize,
          by,
          rememberSecrets,
          connectorConsent,
          allowConversation,
          allowTaskWeb,
          allowSession,
          modelOptionId,
          rememberDirectRun,
        );
      throw new RpcError(-32602, "Approval has expired");
    }
    if (notification && !canShowNotificationActions(waiter.approval, result))
      throw new RpcError(-32602, "approval_changed");
    if (island && (result.risk === "danger" || result.reason === OUTSIDE_SANDBOX_REASON))
      throw new RpcError(-32602, "approval_requires_card");
    if (result.decision === "deny") {
      if (modelOption) throw new RpcError(-32602, "video_approval_changed");
      waiter.finish("denied", false, result);
      throw new RpcError(-32602, "Permission is now disallowed");
    }
    if (
      allowConversation &&
      (result.risk !== "normal" ||
        result.conversationWebDomain !== waiter.approval.conversationWebDomain ||
        (this.offersPhone(waiter.approval) && !this.phones.scope(waiter.context, result)) ||
        (this.offersCommand(waiter.approval) && !this.commands.scope(waiter.context, result)))
    )
      throw new RpcError(-32602, "Conversation consent changed");
    if (
      allowTaskWeb &&
      (!result.taskWebReadAvailable ||
        result.risk !== "normal" ||
        this.taskScope(waiter.context) !== waiter.taskWebScope)
    )
      throw new RpcError(-32602, "Task website consent changed");
    if (
      allowSession &&
      (result.risk !== "normal" || result.editorSessionShape !== waiter.editorSessionShape)
    )
      throw new RpcError(-32602, "Session command consent changed");
    if (
      allowRun &&
      ((result.category ?? waiter.approval.category) !== waiter.approval.category ||
        !this.runAllowable(waiter.context, result, true, waiter.approval.category))
    )
      throw new RpcError(-32602, "Round consent changed");
    if (by === "task" && (result.decision !== "allow" || result.reason !== "task_web_read"))
      return { ok: true as const };
    // Automatic release is not a user answer. Leave mandatory confirmation pending,
    // returning normally so the YOLO release loop does not reject it in its recovery path.
    if (by === "yolo" && yoloMustAsk(result)) return { ok: true as const };
    if (
      connectorConsent !== undefined &&
      (!result.canRemember ||
        result.risk === "danger" ||
        result.grantScope?.kind !== "connector" ||
        result.grantScope.connectorId !== waiter.approval.connectorConsent?.connectorId)
    )
      throw new RpcError(-32602, "Connector consent changed");
    if (
      rememberDirectRun &&
      (result.decision !== "ask" ||
        result.reason !== OUTSIDE_SANDBOX_REASON ||
        !result.conversationCommand ||
        result.secretUses?.length)
    )
      throw new RpcError(-32602, "Direct-run consent changed");
    if (
      remember &&
      (!waiter.approval.canRemember || !result.canRemember || result.risk === "danger")
    )
      throw new RpcError(-32602, "This approval cannot be remembered");
    if (
      rememberSecrets.length &&
      (!waiter.approval.canRememberSecrets ||
        !result.canRememberSecrets ||
        result.risk === "danger" ||
        new Set(rememberSecrets).size !== rememberSecrets.length ||
        rememberSecrets.some(
          (name) =>
            !result.secretUses?.some(
              (use) =>
                use.name === name &&
                waiter.approval.secretUses?.some(
                  (shown) => shown.name === name && shown.revision === use.revision,
                ),
            ),
        ))
    )
      throw new RpcError(-32602, "Secret consent changed or cannot be remembered");
    try {
      waiter.finish(
        "allowed",
        remember,
        result,
        preauthorize,
        notification ? "notification" : by,
        rememberSecrets,
        connectorConsent,
        undefined,
        allowConversation,
        allowTaskWeb,
        allowSession,
        modelOption,
        rememberDirectRun,
        allowRun,
        trustProjectFolder,
        preflightApproved,
      );
      selection?.commit();
      if (allowRun) {
        const runId = waiter.context.runId;
        const oldest = this.runCategories.keys().next().value;
        if (!this.runCategories.has(runId) && this.runCategories.size >= 512 && oldest)
          this.runCategories.delete(oldest);
        const categories = this.runCategories.get(runId) ?? new Set<string>();
        categories.add(waiter.approval.category);
        this.runCategories.set(runId, categories);
        if (
          waiter.approval.isolation.reason === "windows_unisolated" &&
          waiter.approval.explanation?.some((step) => step.code === "windows_ordinary_command")
        ) {
          const first = this.runDirect.values().next().value;
          if (!this.runDirect.has(runId) && this.runDirect.size >= 512 && first)
            this.runDirect.delete(first);
          this.runDirect.add(runId);
        }
      }
      const sessionKey = allowSession ? this.webScope(waiter.context) : undefined;
      if (sessionKey && waiter.editorSessionShape) {
        // Bounded like the website consent above; eviction narrows authority and asks again.
        const oldest = this.editorSessions.keys().next().value;
        if (!this.editorSessions.has(sessionKey) && this.editorSessions.size >= 512 && oldest)
          this.editorSessions.delete(oldest);
        const shapes = this.editorSessions.get(sessionKey) ?? new Set<string>();
        const first = shapes.values().next().value;
        if (shapes.size >= 200 && first) shapes.delete(first);
        shapes.add(waiter.editorSessionShape);
        this.editorSessions.set(sessionKey, shapes);
      }
      if (
        allowTaskWeb &&
        waiter.taskWebScope &&
        this.taskScope(waiter.context) === waiter.taskWebScope
      ) {
        const first = this.taskWebScopes.values().next().value;
        if (this.taskWebScopes.size >= 512 && first) this.taskWebScopes.delete(first);
        this.taskWebScopes.add(waiter.taskWebScope);
        // Other members may already have a card; re-evaluate them under the same live scope.
        for (const [pendingId, pending] of this.waiting) {
          if (pending.taskWebScope !== waiter.taskWebScope) continue;
          void this.resolve(pendingId, "allow", false, false, "task").catch(() => {
            this.deps.logger.warn("Task website approval release unavailable");
          });
        }
      }
      const phone =
        allowConversation && this.offersPhone(waiter.approval)
          ? this.phones.scope(waiter.context, result)
          : undefined;
      if (phone) this.phones.grant(phone);
      const command =
        allowConversation && this.offersCommand(waiter.approval)
          ? this.commands.scope(waiter.context, result)
          : undefined;
      if (command) this.commands.grant(command);
      if (allowConversation) {
        const key = this.webScope(waiter.context);
        if (key && result.conversationWebDomain) {
          // Bounded memory; eviction narrows authority and merely asks again.
          const oldest = this.conversationSites.keys().next().value;
          if (!this.conversationSites.has(key) && this.conversationSites.size >= 512 && oldest)
            this.conversationSites.delete(oldest);
          const domains = this.conversationSites.get(key) ?? new Set<string>();
          const first = domains.values().next().value;
          if (domains.size >= 100 && first) domains.delete(first);
          domains.add(result.conversationWebDomain);
          this.conversationSites.set(key, domains);
        }
      }
    } catch (error) {
      if (error instanceof ApprovalChangedError)
        waiter.finish(
          "denied",
          false,
          explainPolicyResult(
            {
              ...result,
              decision: "deny",
              reason: "changed",
              canRemember: false,
            },
            "boundary",
            "changed",
          ),
        );
      throw error;
    }
    return { ok: true as const };
  }
  /** Revised words void only this live task's outstanding cards. Preserve its card limits and
   * leave detached approvals and work with a separate lifetime for their own explicit controls. */
  withdrawForCorrection(runId: string) {
    for (const waiter of [...this.waiting.values()])
      if (waiter.lifetimeRunId === runId && waiter.approval.runId === runId)
        waiter.finish("cancelled");
  }
  cancel(runId?: string) {
    if (runId) this.runCardCounts.delete(runId);
    else this.runCardCounts.clear();
    for (const waiter of [...this.waiting.values()])
      if (!runId || waiter.lifetimeRunId === runId) waiter.finish("cancelled");
  }
  async addWritableFolder(id: string, parent: AbortSignal) {
    const waiter = this.waiting.get(id);
    if (!waiter?.folderChange) throw new RpcError(-32601, "approval_folder_unsupported");
    if (waiter.folderChanging) throw new RpcError(-32011, "folder_picker_busy");
    const signal = AbortSignal.any([parent, waiter.signal, AbortSignal.timeout(650_000)]);
    const assertPending = () => {
      signal.throwIfAborted();
      if (
        this.waiting.get(id) !== waiter ||
        this.repo.get(id)?.status !== "pending" ||
        Date.now() >= Date.parse(waiter.approval.expiresAt)
      )
        throw new RpcError(-32602, "approval_no_longer_pending");
    };
    assertPending();
    waiter.folderChanging = true;
    try {
      const change = await waiter.folderChange(signal, assertPending);
      assertPending();
      if (!change) return { added: false };
      const result = await waiter.evaluate();
      assertPending();
      if (result.decision === "deny" || result.reason !== "outside_workplace_write")
        throw new RpcError(-32602, "workspace_boundary_changed");
      waiter.finish(
        "denied",
        false,
        explainPolicyResult(
          { ...result, decision: "deny", reason: "workspace_folder_added", canRemember: false },
          "boundary",
          "workspace_folder_added",
        ),
        false,
        "user",
        [],
        undefined,
        change,
      );
      this.deps.peer.emit("sidebar.changed", { conversationKey: `dm:${waiter.context.botId}` });
      this.deps.peer.emit("bots.changed", { botId: waiter.context.botId, reason: "updated" });
      this.deps.peer.emit("changes.changed", {
        conversationKey: `dm:${waiter.context.botId}`,
        topicId: waiter.context.conversationId,
        reason: "folder",
      });
      return { added: true };
    } finally {
      waiter.folderChanging = false;
    }
  }
  cancelBot(botId: string) {
    for (const waiter of [...this.waiting.values()])
      if (waiter.context.botId === botId) waiter.finish("cancelled");
  }
  /**
   * Cancels the approvals still waiting in these runs (each writes its own cancelled record), for a
   * stopped plan whose runs may have ended without settling them.
   */
  cancelRuns(runIds: ReadonlySet<string>) {
    for (const runId of runIds) this.runCardCounts.delete(runId);
    for (const waiter of [...this.waiting.values()])
      if (runIds.has(waiter.lifetimeRunId) || runIds.has(waiter.context.runId))
        waiter.finish("cancelled");
  }
}

const PROJECT_MARKERS = [".git", "package.json", "pyproject.toml", "Cargo.toml", "go.mod"] as const;

/** Detects whether a folder holds common project markers for the repeat-card trust suggestion. */
function isProjectFolder(dir: string | undefined): boolean {
  if (!dir) return false;
  try {
    for (const marker of PROJECT_MARKERS) {
      if (existsSync(join(dir, marker))) return true;
    }
    const entries = readdirSync(dir);
    let hasDocs = false;
    let hasReadme = false;
    for (const name of entries) {
      if (name.endsWith(".sln")) return true;
      const lower = name.toLowerCase();
      if (lower === "docs") hasDocs = true;
      if (lower === "readme.md") hasReadme = true;
      if (hasDocs && hasReadme) return true;
    }
    return false;
  } catch {
    // Missing or unreadable directories simply do not qualify as project folders.
    return false;
  }
}
