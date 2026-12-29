// Owns a chat run from model dispatch to the committed reply and terminal event.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { PromptContext, SessionEvent } from "@pibot/agent";
import {
  AgentError,
  type AgentRuntime,
  type BotSession,
  computerSpeedUp,
  forkRetrySession,
  inspectRetrySession,
  mapAgentError,
  type OpenSessionOptions,
  responseMaxTokens,
} from "@pibot/agent";
import { windowsDisplayPath } from "@pibot/execution";
import type { Logger } from "@pibot/observability";
import {
  AppChoicePauseSchema,
  type Bot,
  type ImageContent,
  type ImageGenerationOptions,
  type ImageOperation,
  type KernelEvents,
  type KernelMethods,
  type Message,
  MessageSchema,
  type Peer,
  QUESTION_DISMISSED,
  RpcError,
} from "@pibot/protocol-base";
import {
  BotSessionsRepo,
  BotsRepo,
  ChatAdditionsRepo,
  ConversationRetriesRepo,
  ConversationsRepo,
  ExecutionRepo,
  MessagesRepo,
  RunEventsRepo,
  RunRecoveryRepo,
  RunsRepo,
  transaction,
} from "@pibot/storage";
import {
  replyInChatOnly,
  sentenceCorrection,
} from "../../conversations/chat/assignment-revision.ts";
import { ChatReplies } from "../../conversations/chat/chat-replies.ts";
import { initialImportedHistory } from "../../conversations/chat/imported-history.ts";
import { instantTurns } from "../../conversations/chat/instant-turns.ts";
import { abortable } from "../../core/abort.ts";
import { channelUntrustedContext } from "../../core/external-request.ts";
import type { ToolRunContext } from "../../core/local-types.ts";
import { botSystemPrompt } from "../../core/personas/bot.ts";
import { workplacePrompt } from "../../core/personas/workplace.ts";
import { type BrainRedactor, redactValue } from "../../core/privacy.ts";
import { runPermissionScope, runPermissions } from "../../core/run-permissions.ts";
import type { LocalService } from "../../local-service.ts";
import {
  resolveRunWorkplace,
  topicWorkplaceSnapshot,
  withWorkplaceErrors,
} from "../../resources/workplaces/run-workplace.ts";
import { workspaceFiles } from "../../resources/workplaces/workspace-files.ts";
import { AutoCheckRun } from "../checks/auto-check-run.ts";
import { instantCommand } from "../computer/instant-command.ts";
import { assertComputerProgress, computerReadingWindow } from "../computer/progress.ts";
import {
  CONNECTION_CONTINUATION_LIMIT,
  DRAIN_CERTIFY_TIMEOUT_MS,
  OUTPUT_CONTINUATION_LIMIT,
} from "../continuation/continuation-limits.ts";
import {
  autoReviewPrompt,
  connectionContinuation,
  deliveryFileReminder,
  emptyReplyReminder,
  outputLimitContinuation,
} from "../continuation/continuation-prompts.ts";
import { deliveryOnlyInReply } from "../continuation/delivery-reply.ts";
import { promisedWithoutTools } from "../continuation/execution-observation.ts";
import { attachNamedOutputs } from "../continuation/named-outputs.ts";
import { pastRepeatedFailure } from "../continuation/repeated-failure.ts";
import { textToolCallCorrection, textToolCallMarker } from "../continuation/text-tool-call.ts";
import {
  awaitPendingMemberReplies,
  TodoFollowThrough,
} from "../continuation/todo-follow-through.ts";
import { failAgentRun } from "../external-agents/unavailable-run.ts";
import { instantLevel } from "../levels/device-levels.ts";
import { mentionsLevels } from "../levels/level-words.ts";
import { detectDeliveredFileEdits } from "../memory/delivered-file-edits.ts";
import { memoryProjectPath } from "../memory/project.ts";
import { restrictRunMemory } from "../memory/run-privacy.ts";
import { DispatchRunModel, dispatchStartupFailure } from "../models/dispatch-run-model.ts";
import { runModelOverride, validateModelOverride, withModelOverride } from "../models/run-model.ts";
import { runProjectNotes } from "../notes/project-notes.ts";
import {
  asksForCard,
  demonstrationCard,
  permissionChoice,
  requestAfterStop,
} from "../questions/card-request.ts";
import { spokenChoicesFact } from "../questions/spoken-choices.ts";
import { reviewerBrain, taskReviewer } from "../review/review-reviewer.ts";
import { workQualityFacts, workQualityReceipt } from "../review/work-quality-run.ts";
import { ownTurn, spokenBrowserFact } from "../tools/browser/spoken-browser.ts";
import { commandScanGuidance } from "../tools/command-guidance.ts";
import { unavailableConnectionSummary } from "../tools/connectors/connection-summary.ts";
import { hiddenFolderRule } from "../tools/hidden-folders.ts";
import { groupAuthorization } from "../tools/local-prepare.ts";
import { greetingOnly } from "../tools/local-run/calculation-output.ts";
import { noteUntrustedContent } from "../tools/untrusted-content.ts";
import { DeliveryRun } from "../workflows/delivery-run.ts";
import { deliverySources } from "../workflows/delivery-sources.ts";
import { checkReplyCitations } from "../workflows/reply-citations.ts";
import { roleDeliveryRun } from "../workflows/role-delivery.ts";
import {
  cheapChildrenAvailable,
  childModelTier,
  workflowLimits,
  workflowPriced,
} from "../workflows/workflow-budget.ts";
import { resolveWorkflowFolder, type WorkflowFolder } from "../workflows/workflow-folder.ts";
import { workflowPipeline } from "../workflows/workflow-pipeline.ts";
import type { WorkflowRun } from "../workflows/workflow-prepare.ts";
import { workflowSkillText, workflowSystemBlock } from "../workflows/workflow-text.ts";
import { chatMemoryRecall } from "./chat-memory-recall.ts";
import { verifiedDailyResult } from "./corrected-order.ts";
import { createModelSlowWatch, type ModelSlow } from "./model-slow.ts";
import { roleHandoffPrompts } from "./prompts/role-handoff.ts";
import { routineTopicReference } from "./routine-topic-reference.ts";
import { abortRun } from "./run-queue-shared.ts";
import { runStateFacts } from "./run-state-facts.ts";
import { recordSessionTail } from "./session-tail.ts";
import { numberedHandoffs, roleHandoff, spokenHandoffs } from "./spoken-handoffs.ts";

export interface ChatRun {
  externalRequest?: boolean;
  projectBackground?: boolean;
  backgroundResults?: string;
  worktreeReview?: import("../workspaces/types.ts").WorktreeReceipt;
  /** The person has just said this; not so when an old message is sent or answered again. */
  justSaid?: boolean;
  parentFollowThrough?: { planVersion: number };
  executionTaskId?: string;
  budgetRootRunId?: string;
  /** Outer orchestration budget only; unlike `workflow`, its body is not added to the prompt. */
  budgetWorkflow?: Pick<WorkflowRun, "contract">;
  enforceBudgetCost?: boolean;
  /** Resumes an interrupted run (journal attempt scope, trusted runtime note). */
  resume?: { fromRunId: string; note: string };
  imageOperation?: ImageOperation;
  imageGeneration?: ImageGenerationOptions;
  /** The workflow skill this run executes (body injected, delivery checked after). */
  workflow?: WorkflowRun;
  /** A child task a workflow run spawned with `model: "cheap"` (from its authority). */
  modelTier?: "cheap";
  routine?: {
    id: string;
    source: "routine" | "trial";
    /** False when the event that started it put text from outside into the request. */
    ownWords: boolean;
    /** The messenger group that gets the result. */
    audience?: string;
    name: string;
    approvalWaitMs: number;
    sessionFile: string;
    summary?: string;
    /** The owner's ledger facts for this run (trusted, Pi Bot's own records). */
    ledger?: string;
    resumeFacts?: string;
    resumeDecision?: ToolRunContext["routineResume"];
    workplace?: ToolRunContext["routineWorkplace"];
    clock: import("../unattended/clock.ts").RoutineClock;
  };
  runId: string;
  botId: string;
  messageId: string;
  conversationId: string;
  groupId?: string;
  threadId?: string;
  cycleId?: string;
  taskId?: string;
  aborted: boolean;
  parking?: boolean;
  approvalPause?: string;
  routineFailureCode?: string;
  controller: AbortController;
  signal: AbortSignal;
  stopCause?: import("@pibot/protocol-base").RunStopCause;
  /** In-memory redacted stream snapshot ahead of the periodic SQLite checkpoint. */
  liveReply?: () => { messageId: string; content: string; progressTextStart?: number } | undefined;
  session?: BotSession;
  selectedModel?: { provider: string; id: string };
  finished: Promise<void>;
  aborting?: Promise<void>;
  /** How long a stop waits for the end; an external agent's process takes longer than a session. */
  stopLimitMs?: number;
}

export interface RunDependencies {
  db: DatabaseSync;
  dataDir: string;
  agent: AgentRuntime;
  peer: Peer<typeof KernelMethods, typeof KernelEvents>;
  logger: Logger;
  redactor: BrainRedactor;
  local?: LocalService;
  language(): "zh" | "en";
  finished(run: ChatRun): void;
}

/**
 * Input folders the user picked for a workflow are readable for this run without a second
 * approval (they chose them in the form). File inputs keep asking: making a file readable would
 * mean opening its whole parent folder.
 */
function workflowReadRoots(workflow: WorkflowRun): Pick<ToolRunContext, "workflowReadRoots"> {
  const folders = [
    ...new Set(workflow.inputs.flatMap((i) => (i.kind === "folder" ? [i.value] : []))),
  ];
  return folders.length
    ? { workflowReadRoots: folders.map((path) => ({ id: randomUUID(), path })) }
    : {};
}

/**
 * The model this run was opened with, kept on its reply so the receipt can name it. A
 * workflow's `cheap` tier may run on the auxiliary model; the session reports the real one.
 */
function runModel(bot: Bot, session?: BotSession): { runModel?: { provider: string; id: string } } {
  if (session?.model) return { runModel: session.model };
  if (!bot.modelProvider || !bot.modelId) return {};
  return { runModel: { provider: bot.modelProvider, id: bot.modelId } };
}

/**
 * The plan this run starts from. A group member answering a question may advance the plan it
 * already had; only the plan it found tells that apart from starting one, and the plan row is
 * overwritten before the run reaches its completion check.
 */
function planAtStart(
  db: DatabaseSync,
  run: ChatRun,
): { planAtStart?: { goal: string; version: number } } {
  if (!run.groupId || !run.taskId) return {};
  const plan = new ExecutionRepo(db).todo({ botId: run.botId, conversationId: run.conversationId });
  return { planAtStart: { goal: plan.goal, version: plan.version } };
}

/** Note: the plan's open items when this run ends, so a later run cannot change them. */
function planAtEnd(
  db: DatabaseSync,
  run: ChatRun,
  calledTools: readonly string[] | undefined,
): { planAtEnd?: { open: number; total: number } } {
  if (!calledTools?.includes("todo_update")) return {};
  const plan = new ExecutionRepo(db).todo({ botId: run.botId, conversationId: run.conversationId });
  if (!plan) return {};
  return {
    planAtEnd: {
      open: plan.items.filter((item) => item.status === "pending" || item.status === "in_progress")
        .length,
      total: plan.items.length,
    },
  };
}

export async function generateRun(
  deps: RunDependencies,
  run: ChatRun,
  text: string,
  sessionFile: string | null,
  storedBot: Bot,
  images: ImageContent[],
  memoryQuery = text,
  userCommand?: string,
) {
  // Non-blocking TLS warm-up before the first turn's preflight or policy checks.
  deps.local?.judgment?.warm?.();
  // A read-only review child chosen to be reviewed by another Bot thinks with that Bot's
  // model and persona; identity, permissions and scope stay the author's (see review-reviewer.ts).
  const reviewer =
    run.executionTaskId && deps.local ? taskReviewer(deps.local, run.executionTaskId) : undefined;
  const reviewedBot = reviewer ? reviewerBrain(storedBot, reviewer) : storedBot;
  // A workflow fixes its own thinking level (⑥); the Bot record is untouched.
  const thinking = run.workflow?.contract.model?.thinking;
  let override = runModelOverride(deps.db, storedBot, run);
  const dispatched =
    deps.local?.models?.dispatchModels && !reviewer
      ? new DispatchRunModel(deps, run, reviewedBot, override, images.length > 0)
      : undefined;
  const routing = dispatched?.active ? dispatched : undefined;
  // A dispatched run uses its routed model for both workflow prompts and compaction.
  const fixedDispatchModel = !!routing;
  if (override) run.selectedModel = { provider: override.provider, id: override.id };
  let bot = override
    ? withModelOverride(reviewedBot, override)
    : thinking
      ? { ...reviewedBot, thinkingLevel: thinking }
      : reviewedBot;
  // An external agent thinks with its own account and model; the capability runs the turn.
  // A review of its code by another Bot is that Bot's thinking in Pi Bot's own runtime.
  if (storedBot.kind === "agent" && !reviewer) {
    if (run.externalRequest) return failAgentRun(deps, run, "agent_external_request");
    if (deps.local?.externalAgentProvider)
      return deps.local.externalAgentProvider.run(deps, run, text, storedBot, images);
    return failAgentRun(deps, run, "agent_unavailable");
  }
  const imageRun = !!run.imageOperation || bot.category === "image";
  if (imageRun && deps.local?.imageProvider) {
    return deps.local.images.run(
      deps,
      run,
      text,
      bot,
      images,
      routing &&
        (async (hasImages, error, executionClock) => {
          const failure =
            error === undefined
              ? undefined
              : dispatchStartupFailure(error, bot.modelProvider ?? "");
          if (error !== undefined && !failure) return undefined;
          const selected = await routing.resolve(failure, hasImages, executionClock);
          if (selected) bot = selected.bot;
          return selected?.bot;
        }),
    );
  }
  const conversationId = run.conversationId;
  const runs = new RunsRepo(deps.db);
  const authorizedPerson = restrictRunMemory(runs, run.runId, run.resume?.fromRunId);
  // Group plan dispatch carries a group task id, not the internal execution-task authority.
  const taskSession = !!(authorizedPerson || run.executionTaskId || (run.groupId && run.taskId));
  const route = {
    botId: run.botId,
    conversationId,
    ...(run.groupId ? { groupId: run.groupId } : {}),
    ...(run.threadId ? { threadId: run.threadId } : {}),
  };
  const conversations = new ConversationsRepo(deps.db);
  let activityPhase = "";
  let activityAt = 0;
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  type RunActivity =
    | { phase: "waiting_model"; slow?: ModelSlow }
    | { phase: "preparing_tool"; tool: string; characters: number; slow?: ModelSlow }
    | { phase: "executing_tool"; tool: string };
  let pendingActivity: { messageId: string; activity: RunActivity } | undefined;
  let shownActivity: { messageId: string; activity: RunActivity | { phase: "clear" } } | undefined;
  // "Model is slow…" / "Network is slow…" on the activity row (and the island, through it).
  const modelSlow = createModelSlowWatch((slow) => {
    if (!shownActivity) return;
    const { messageId, activity } = shownActivity;
    publishRunActivity(
      messageId,
      activity.phase === "preparing_tool"
        ? { ...activity, slow }
        : { phase: "waiting_model", slow },
      true,
    );
  });
  const publishRunActivity = (
    messageId: string,
    activity: RunActivity | { phase: "clear" },
    fromSlowWatch = false,
  ) => {
    if (run.executionTaskId) return;
    if (!fromSlowWatch) {
      const last = shownActivity?.activity;
      modelSlow.activity(
        activity.phase,
        activity.phase !== last?.phase ||
          (activity.phase === "preparing_tool" &&
            last.phase === "preparing_tool" &&
            activity.characters !== last.characters),
      );
      shownActivity = { messageId, activity };
    }
    const now = Date.now();
    if (activity.phase === "clear") {
      clearTimeout(activityTimer);
      activityTimer = undefined;
      pendingActivity = undefined;
      if (activityPhase === "clear") return;
    } else if (activity.phase === activityPhase && now - activityAt < 500) {
      pendingActivity = { messageId, activity };
      activityTimer ??= setTimeout(
        () => {
          activityTimer = undefined;
          const pending = pendingActivity;
          pendingActivity = undefined;
          if (pending) publishRunActivity(pending.messageId, pending.activity);
        },
        500 - (now - activityAt),
      );
      return;
    } else {
      clearTimeout(activityTimer);
      activityTimer = undefined;
      pendingActivity = undefined;
    }
    activityPhase = activity.phase;
    activityAt = now;
    deps.peer.emit("chat.activity", {
      ...route,
      runId: run.runId,
      messageId,
      ...activity,
      ...(activity.phase === "waiting_model" && computerReadingWindow(toolContext)
        ? { readingWindow: true }
        : {}),
    });
  };
  const replies = new ChatReplies(
    deps.db,
    run,
    deps.peer,
    deps.redactor,
    (id) => {
      tools?.setMessage(id);
      // Same re-take as LocalRun.setMessage: the group snapshot names the reply message.
      const held =
        !!toolContext.groupId &&
        !!deps.local &&
        groupAuthorization(deps.local, toolContext) === toolContext.groupAuthorization;
      toolContext.messageId = id;
      toolContext.assistantReply = undefined;
      if (held && deps.local)
        toolContext.groupAuthorization = groupAuthorization(deps.local, toolContext);
    },
    publishRunActivity,
    // Execution sub-tasks are internal records, so only visible chats split per reply.
    !run.executionTaskId,
    run.executionTaskId
      ? undefined
      : (replying) => deps.local?.deps.liveActivityReplying?.(run.runId, replying),
  );
  let timer: ReturnType<typeof setInterval> | undefined;
  let tools: ReturnType<LocalService["run"]> | undefined;
  let delivery: DeliveryRun | undefined;
  let resourceGroupId: string | undefined;
  const startsWithForeignContent =
    !!run.externalRequest ||
    channelUntrustedContext(deps.db, run.runId) ||
    (!!run.workflow && run.workflow.provenance !== "own" && run.workflow.provenance !== "builtin");
  // Held until the tool call that verified it is over: a reply message cannot open during one.
  let verified: string | undefined;
  const toolContext: ToolRunContext = {
    externalRequest: run.externalRequest,
    currentReplyText: () => replies.runContent,
    sayVerified: (said) => {
      verified = said;
    },
    memoryQuery,
    authorizedPerson,
    untrustedContent: {
      seen: startsWithForeignContent || !!run.backgroundResults || images.length > 0,
      external: startsWithForeignContent,
    },
    ...(run.workflow ? workflowReadRoots(run.workflow) : {}),
    quality: workQualityFacts(),
    browserFailures: {},
    worktreeReview: run.worktreeReview,
    todoRun: {
      armed: !!run.parentFollowThrough,
      planVersion: run.parentFollowThrough?.planVersion,
      progress: new Set(),
      codeChanges: 0,
    },
    ...planAtStart(deps.db, run),
    executionTaskId: run.executionTaskId,
    budgetRootRunId: run.budgetRootRunId,
    ...(run.workflow ? { workflowSkillId: run.workflow.skillId } : {}),
    ...(run.resume ? { resumedFromRunId: run.resume.fromRunId } : {}),
    imageResultSources: new Set<string>(),
    ...route,
    runId: run.runId,
    messageId: run.messageId,
    cycleId: run.cycleId,
    taskId: run.taskId,
    signal: run.signal,
    language: deps.language(),
    isParking: () => !!run.parking,
    ...(!run.routine && !run.executionTaskId
      ? {
          pauseForApproval: (id: string) => {
            run.approvalPause = id;
            abortRun(run, { code: "approval_paused" });
          },
        }
      : {}),
    runActivity: publishRunActivity,
    ...(run.routine
      ? {
          routineRunId: run.routine.id,
          routineResume: run.routine.resumeDecision,
          routineSource: run.routine.source,
          routineOwnWords: run.routine.ownWords,
          routineAudience: run.routine.audience,
          routineName: run.routine.name,
          routineWorkplace: run.routine.workplace,
          routineClock: run.routine.clock,
          routineApprovalWaitMs: run.routine.approvalWaitMs,
        }
      : {}),
  };
  let groupSnapshot: PromptContext | undefined;
  let projectNotes: string | undefined;
  let routineReference: string | undefined;
  let routineReferenceId: string | undefined;
  let workplace: string | undefined;
  let wslLocalRun = false;
  // Ids of memory notes injected into this run's prompts, listed on its receipt.
  const usedMemoryIds = new Set<string>();
  let runSucceeded = false;
  const recall = chatMemoryRecall(
    run.externalRequest || authorizedPerson ? undefined : deps.local?.memory,
    run.runId,
    run.signal,
    () =>
      deps.logger.warn(
        JSON.stringify({
          module: "memory",
          event: "recall_measurement_failed",
          runId: run.runId,
          botId: run.botId,
        }),
      ),
    {
      botId: run.botId,
      groupId: run.groupId,
      projectPath: () => memoryProjectPath(toolContext),
    },
  );
  const backgroundRequests = new Set<string>();
  let loggedCatalog: string | undefined;
  /** Some response used the normal route because the providers "Faster" uses could not answer. */
  let fastRouteSkipped = false;
  let stalledCompaction = false;
  /** The model kept calling tools after its choice card; the program ends the turn for it. */
  let questionEnded = false;
  const choices = deps.local?.computerUse?.appChoices;
  let choiceSaved = false;
  const endForAppChoice = () => {
    if (!toolContext.todoRun?.paused?.appChoice || !choices?.has(run.runId)) return;
    questionEnded = true;
    throw new AgentError("repeated_operation");
  };
  const rememberUsed = (ids: readonly string[]) => {
    for (const id of ids) usedMemoryIds.add(id);
  };
  let workflowPlace: WorkflowFolder | undefined;
  let displayPath = (path: string) => path;
  let childTier: "cheap" | undefined;
  /**
   * The files this run produced reach the chat however it ends (finished, failed or stopped):
   * maintainers 2026-11-20, a run that failed after writing three files must not lose them. The reply
   * already stands, so a file that cannot be attached only loses its card and is logged.
   */
  const deliverOutputs = (reply: string, signal: AbortSignal, declared: string[] = []) =>
    deps.local
      ? attachNamedOutputs({
          local: deps.local,
          context: toolContext,
          reply,
          signal,
          declared,
        }).catch((error: unknown) => {
          if (signal.aborted) return undefined;
          deps.logger.warn(
            JSON.stringify({
              module: "attachments",
              event: "delivery_failed",
              botId: run.botId,
              runId: run.runId,
              code: error instanceof Error ? error.name : "unknown",
            }),
          );
          return undefined;
        })
      : Promise.resolve(undefined);
  try {
    if (!authorizedPerson && run.projectBackground && deps.local) {
      run.signal.throwIfAborted();
      const current = runs.get(run.runId);
      const background = current && deps.local.background.continuation.project(current);
      if (background) {
        run.backgroundResults = [run.backgroundResults, background.reference]
          .filter(Boolean)
          .join("\n\n");
        text = `${text}\n\n${background.text}`;
      }
    }
    // Missing optional capabilities still settle through the queue's normal error/finally path.
    if (imageRun) throw new AgentError("image_unsupported");
    run.signal.throwIfAborted();
    if (routing) {
      const selection = await routing.resolve();
      if (selection) ({ bot, override } = selection);
    } else if (override) {
      try {
        ({ bot } = await validateModelOverride(
          { agent: deps.agent },
          reviewedBot,
          override,
          () => images.length > 0 || conversations.hasImages(conversationId),
          run.signal,
        ));
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        throw new AgentError(
          error.message === "model_override_image_input_required"
            ? "image_unsupported"
            : "no_model",
        );
      }
    }
    if (deps.local) {
      const source = deps.local.tasks.source(toolContext);
      const priced = await workflowPriced(
        deps,
        bot,
        run.workflow,
        run.signal,
        !!override || fixedDispatchModel,
      );
      const budgetPriced = run.enforceBudgetCost
        ? true
        : await workflowPriced(
            deps,
            bot,
            run.budgetWorkflow,
            run.signal,
            !!override || fixedDispatchModel,
          );
      const baseLimits = deps.local.execution.get({
        botId: source.botId,
        conversationId: source.conversationId ?? conversationId,
      }).limits;
      deps.local.budgets.begin(
        toolContext,
        workflowLimits(
          workflowLimits(baseLimits, run.budgetWorkflow, budgetPriced),
          run.workflow,
          priced,
        ),
      );
      if (run.modelTier && !run.workflow && !override && !fixedDispatchModel)
        childTier = await childModelTier(
          deps,
          deps.local.budgets.repo.get(run.budgetRootRunId ?? run.runId),
          run.signal,
        );
    }
    if (!run.externalRequest) deps.local?.memory.active(bot.id);
    if (deps.local) {
      runPermissions(deps.local, toolContext);
      resourceGroupId = runPermissionScope(deps.local, toolContext);
      toolContext.capabilities = deps.local.capabilities.resolve({
        botId: toolContext.botId,
        ...(resourceGroupId ? { groupId: resourceGroupId } : {}),
      });
    }
    if (run.groupId) {
      if (!deps.local?.collaboration) throw new RpcError(-32602, "Group context unavailable");
      const before = groupAuthorization(deps.local, toolContext);
      const collaboration = deps.local.collaboration;
      if (!authorizedPerson && !run.worktreeReview)
        groupSnapshot = await withWorkplaceErrors(() =>
          collaboration.prepare(toolContext, run.signal),
        );
      if (before !== groupAuthorization(deps.local, toolContext))
        throw new RpcError(-32602, "Group identity changed");
      toolContext.groupAuthorization = before;
    }
    if (deps.local) {
      toolContext.topicWorkplace = run.executionTaskId
        ? undefined
        : topicWorkplaceSnapshot(deps.local, toolContext);
      const local = deps.local;
      const place = await withWorkplaceErrors(() =>
        resolveRunWorkplace(local, toolContext, run.signal),
      );
      if (
        place.boundary.location?.target.startsWith("runner:") &&
        (run.worktreeReview || (run.workflow && !run.groupId))
      )
        throw new RpcError(-32601, "runner_workflow_unsupported");
      local.setRunWorkplace(toolContext, place);
      if (
        !run.externalRequest &&
        !authorizedPerson &&
        !run.routine &&
        !run.executionTaskId &&
        (!place.boundary.location || place.boundary.location.target === "local") &&
        local.memory?.captureExecutionEvent
      ) {
        try {
          await detectDeliveredFileEdits({
            db: deps.db,
            dataDir: deps.dataDir,
            platform: local.deps.platform,
            redactor: deps.redactor,
            memory: local.memory,
            run: {
              runId: run.runId,
              botId: run.botId,
              conversationId,
              ...(run.groupId ? { groupId: run.groupId } : {}),
            },
            allowedRoots: place.boundary.roots.map((root) => root.canonicalPath),
            seenEdits: local.deliveredEditObserved,
            signal: AbortSignal.any([run.signal, AbortSignal.timeout(2_000)]),
          });
        } catch {
          // Best-effort observation of prior delivered file edits must never block or fail a chat run.
        }
      }
      if (local.deps.platform === "win32" && place.boundary.location?.target === "local") {
        wslLocalRun = local.wslIsolation?.isActiveSync() === true;
        const folders = place.displayFolders ?? place.value.folders;
        displayPath = (path) => windowsDisplayPath(path, folders);
      }
      workplace = workplacePrompt(
        deps.language(),
        displayPath(place.boundary.primaryPath),
        displayPath(place.cwd),
        place.boundary.writeRoots.map(displayPath),
        // Without these a Bot asked about "my Documents" searched its own folder and then asked
        // the person to paste the path (Mac acceptance 12-04).
        place.boundary.location?.target === "local"
          ? {
              home: displayPath(local.deps.userHome),
              desktop: displayPath(join(local.deps.userHome, "Desktop")),
              documents: displayPath(join(local.deps.userHome, "Documents")),
              downloads: displayPath(join(local.deps.userHome, "Downloads")),
            }
          : undefined,
      );
      if (run.workflow) {
        workflowPlace = await resolveWorkflowFolder(
          place.boundary.primaryPath,
          run.workflow,
          run.signal,
          undefined,
          workspaceFiles(local, place.boundary),
        );
        // A resume of this run writes into the same period folder.
        new RunRecoveryRepo(deps.db).place(run.runId, workflowPlace);
      }
    }
    if (run.workflow && !workflowPlace) throw new AgentError("internal");
    if (run.workflow && workflowPlace && run.groupId)
      toolContext.workflowPipeline = {
        pipeline: workflowPipeline(run.workflow, workflowPlace),
        assigned: false,
      };
    if (run.worktreeReview && deps.local) {
      const result = await deps.local.reviews.start(
        toolContext,
        "scm-review",
        { scope: "uncommitted" },
        run.signal,
      );
      run.signal.throwIfAborted();
      replies.event({
        type: "delta",
        text:
          deps.language() === "zh"
            ? "已启动所选工作区的独立只读审查。"
            : "Independent read-only review started for the selected worktree.",
      });
      replies.flush();
      const updates = transaction(deps.db, () => {
        const updates = replies.finish("done", {
          stopReason: "stop",
          worktreeRootId: run.worktreeReview?.rootId ?? null,
          review: result.text,
        });
        runs.finish(run.runId, "done", "stop");
        return updates;
      });
      replies.publishUpdates(updates);
      deps.peer.emit("chat.done", {
        ...route,
        runId: run.runId,
        messageId: run.messageId,
        stopReason: "stop",
      });
      return;
    }
    const local = deps.local;
    const entries =
      (await local?.skills?.promptEntries(bot.id, resourceGroupId, deps.language(), run.signal)) ??
      [];
    run.signal.throwIfAborted();
    const imported =
      !run.groupId &&
      !taskSession &&
      !run.routine &&
      !!conversations.get(conversationId)?.importSource;
    const directChatEligible =
      !run.groupId &&
      !run.threadId &&
      !run.routine &&
      !run.workflow &&
      !run.executionTaskId &&
      !run.resume &&
      !run.worktreeReview &&
      !run.externalRequest &&
      !authorizedPerson &&
      !imported &&
      !run.backgroundResults &&
      !userCommand?.startsWith("/");
    const freshDirectChat =
      directChatEligible &&
      !new BotSessionsRepo(deps.db).get(bot.id, conversationId) &&
      runs.list({ conversationId, botId: bot.id }, { limit: 2 }).every((r) => r.id === run.runId);
    // Keep 0-tool topics at 0 tools across pure-chat follow-ups (preserving the prompt-cache
    // prefix), and append tools monotonically the first time a turn needs them.
    const continueNoTools = Boolean(
      directChatEligible && local?.preflightNoTools.has(conversationId),
    );
    // The volume and "open Notes" need a tool; nobody has to be asked about that.
    const said = userCommand ?? memoryQuery ?? text;
    if (!run.groupId && !run.externalRequest && !run.routine && !userCommand) {
      const id = runs.get(run.runId)?.userMessageId;
      const source = id ? new MessagesRepo(deps.db).get(id) : undefined;
      if (
        source?.usage &&
        typeof source.usage === "object" &&
        "dispatch" in source.usage &&
        source.usage.dispatch &&
        replyInChatOnly(source.content)
      )
        toolContext.textOnly = true;
    }
    const own = directChatEligible && local ? ownTurn(local, toolContext) : undefined;
    const prior =
      own?.spoken === true
        ? runs
            .list({ botId: bot.id, conversationId }, { before: run.runId, limit: 12 })
            .find((r) => r.sessionFile || r.stopReason === "user_stopped")
        : undefined;
    const isolateStopped = own?.spoken === true && requestAfterStop(said, prior?.stopReason);
    if (own && typeof own.questionMessageId === "string") {
      const card = new MessagesRepo(deps.db).get(own.questionMessageId);
      const source = card?.runId && runs.get(card.runId)?.userMessageId;
      if (
        permissionChoice(said) ||
        (source && asksForCard(new MessagesRepo(deps.db).get(source)?.content ?? ""))
      )
        toolContext.choiceOnly = "answer";
    } else if (own && asksForCard(said)) toolContext.choiceOnly = "ask";
    let assignments: ReturnType<typeof numberedHandoffs>;
    if (
      own?.spoken === true &&
      bot.isMain &&
      !toolContext.choiceOnly &&
      /交给|派给|分给|委托|安排给|让/u.test(said)
    ) {
      const roster = new BotsRepo(deps.db).list().filter((b) => !b.archivedAt && !b.isMain);
      const ids = spokenHandoffs(said, roster);
      if (ids) {
        toolContext.spokenTargets = ids;
        if (!images.length && run.justSaid && !own.questionMessageId && userCommand)
          assignments = numberedHandoffs(said, roster);
      } else if (run.justSaid && userCommand && !own.questionMessageId && !images.length) {
        toolContext.spokenRouting = roleHandoff(said);
      }
    }
    const fixed =
      computerSpeedUp("INSTANT") && !images.length ? instantCommand(said, [bot.name]) : undefined;
    // "Switch to English" reads like an app too: only the installed ones tell.
    const opensApp = async () => {
      if (fixed?.kind !== "open_app" || !directChatEligible || !local?.computerUse?.opensApp)
        return false;
      // The computer part only answers for a run it can look up; `run` below keeps the same one.
      local.retainRunContext(toolContext);
      try {
        return await local.computerUse.opensApp(toolContext, said, run.signal);
      } catch {
        // Only a shortcut: without it the message goes the usual way.
        run.signal.throwIfAborted();
        return false;
      }
    };
    const needsTool =
      !!toolContext.choiceOnly ||
      !!toolContext.spokenTargets ||
      !!toolContext.spokenRouting ||
      mentionsLevels(said, [bot.name]) ||
      (await opensApp());
    if ((freshDirectChat || continueNoTools) && local?.judgment && !needsTool) {
      const userText = (userCommand ?? memoryQuery ?? text).trim();
      let keepNoTools = false;
      if (userText) {
        try {
          const answers = await local.judgment.ask(
            "preflight.tools",
            { content: { message: deps.redactor.redact(userText).slice(0, 2000) } },
            {
              tools: {
                type: "noul",
                instructions:
                  "Does this message require calling any tool (files, commands, browser, computer, phone, connected apps, or memory) rather than just replying in chat?",
              },
            },
            { signal: run.signal },
          );
          const answer = answers.tools;
          if (answer && answer !== "unknown" && answer.type === "noul" && answer.answer <= 0.25) {
            keepNoTools = true;
            toolContext.preflightNoTools = true;
          }
        } catch {
          // Optional preflight judgment failures fall back to normal tool loading.
        }
      }
      if (keepNoTools) {
        if (local.preflightNoTools.size >= 256) {
          const oldest = local.preflightNoTools.values().next().value;
          if (oldest !== undefined) local.preflightNoTools.delete(oldest);
        }
        local.preflightNoTools.add(conversationId);
      } else {
        local.preflightNoTools.delete(conversationId);
      }
    } else if (local?.preflightNoTools.has(conversationId)) {
      local.preflightNoTools.delete(conversationId);
    }
    run.signal.throwIfAborted();
    tools = local?.run(toolContext, userCommand);
    const choiceAnswered =
      toolContext.choiceOnly === "answer" && typeof own?.questionAnswerText === "string";
    if (choiceAnswered || (assignments && tools)) {
      const zh = deps.language() === "zh";
      const lines: string[] = [];
      if (assignments && tools) {
        // Each step has its own authorization and receipt. Never ask the model
        // to retry the batch after a partial success or an interrupted gate.
        for (const [i, { name, ...input }] of assignments.entries()) {
          run.signal.throwIfAborted();
          const step = await tools.runSynthetic(
            { id: randomUUID(), tool: "send_to_bot", input },
            run.signal,
          );
          run.signal.throwIfAborted();
          const recipient = deps.redactor.redact(name);
          if (!step.allowed || step.result.isError || !step.result.details?.open_topic) {
            lines.push(
              zh
                ? `第 ${i + 1} 项（${recipient}）未确认派发成功，已中止本次派发。请查看操作记录。`
                : `No confirmed receipt for task ${i + 1} (${recipient}). Dispatch stopped. Check the activity log.`,
            );
            break;
          }
          lines.push(
            zh ? `第 ${i + 1} 项已派发给${recipient}。` : `Task ${i + 1} assigned to ${recipient}.`,
          );
        }
      }
      const answer = lines.length
        ? lines.join("\n")
        : zh
          ? "已记录这次选择。没有授予权限，也没有执行操作。"
          : "Choice recorded. No permission granted or action taken.";
      replies.event({ type: "delta", text: answer });
      replies.flush();
      const updates = transaction(deps.db, () => {
        const changes = replies.finish("done", { stopReason: "stop", instant: true });
        runs.finish(run.runId, "done", "stop");
        return changes;
      });
      replies.publishUpdates(updates);
      deps.peer.emit("chat.done", {
        ...route,
        runId: run.runId,
        messageId: run.messageId,
        stopReason: "stop",
      });
      return;
    }
    const demo = toolContext.choiceOnly === "ask" && demonstrationCard(said);
    if (demo && tools) {
      const step = await tools.runSynthetic(
        { id: randomUUID(), tool: "ask_user", input: demo },
        run.signal,
      );
      if (step.allowed && toolContext.todoRun?.paused?.question) {
        questionEnded = true;
        throw new AgentError("repeated_operation");
      }
    }
    // Said in the run state when the person was asked about an app before the run and said no.
    let viewNote: string | undefined;
    let instantRefused = false;
    // A message that is one fixed command ("scroll down", "open Notes") is one ordinary tool call,
    // with its gate, card, step row and audit, and no model. Whether the words can mean that here
    // is decided there: an app of that name is installed, or the Bot has just operated one.
    if (
      !toolContext.choiceOnly &&
      !toolContext.spokenTargets &&
      !toolContext.spokenRouting &&
      computerSpeedUp("INSTANT") &&
      directChatEligible &&
      !images.length &&
      local &&
      tools
    ) {
      // Only as it is being said: asked for again with a click, "10 louder" goes to the model.
      const level =
        run.justSaid && tools.toolGroups().available.includes("levels")
          ? instantLevel(local, toolContext, userCommand ?? text)
          : undefined;
      const instant: InstantCall | undefined =
        level ??
        (tools.toolGroups().available.includes("computer")
          ? await local.computerUse?.instantStep?.(toolContext, userCommand ?? text, run.signal, {
              // Only the message itself: something said to the task later is no order to open.
              spoken: run.justSaid === true && ownTurn(local, toolContext)?.spoken === true,
            })
          : undefined);
      const step =
        instant &&
        (await tools.runSynthetic(
          { id: randomUUID(), tool: instant.tool, input: instant.input },
          run.signal,
        ));
      const late = instant?.done?.() ?? false;
      endForAppChoice();
      run.signal.throwIfAborted();
      // The words that overtook it come next, as a message of their own: a model that only knows
      // the first ones could do the step after all.
      const overtaken = (step?.allowed ? step.result.details?.overtaken : late)
        ? step?.allowed && step.result.details?.opened
          ? instant?.behind
          : instant?.overtaken
        : undefined;
      // A key that may have gone out is not the model's to press again.
      const unsure =
        step?.allowed &&
        step.result.isError &&
        !step.result.details?.leftToModel &&
        !step.result.details?.nothingSent
          ? instant?.unsure
          : undefined;
      // Refused: the person still gets an answer, from the model, which is told what was refused.
      if (instant && step && !step.allowed && !overtaken) {
        instantRefused = true;
        viewNote = instantRefusedNote(instant, step.reason, deps.language());
      }
      // The person was asked for this one, so the model only tells them why it did not come up.
      if (instant?.input.front && step?.allowed && step.result.isError && !overtaken) {
        instantRefused = true;
        viewNote = instantNotShownNote(instant, step.result.text, deps.language());
      }
      // "10 louder" sent twice would be 20, so the model has to know that it was tried. A step held
      // back for what the person said meanwhile is not the model's to do from their first words.
      if (
        instant &&
        step?.allowed &&
        step.result.isError &&
        !overtaken &&
        !unsure &&
        !step.result.details?.leftToModel &&
        (level || step.result.details?.nothingSent)
      ) {
        instantRefused = true;
        viewNote = instantFailedNote(instant, step.result.text, deps.language());
      }
      // A step that failed is the model's to sort out too.
      const answer =
        overtaken ??
        unsure ??
        (step?.allowed && !step.result.isError ? (instant?.said ?? step.result.text) : undefined);
      if (instant && answer !== undefined) {
        replies.event({ type: "delta", text: answer });
        replies.flush();
        const updates = transaction(deps.db, () => {
          // `instant` is how the next model turn finds what it has not seen (`instantTurns`).
          const updates = replies.finish("done", { stopReason: "stop", instant: true });
          runs.finish(run.runId, "done", "stop");
          return updates;
        });
        replies.publishUpdates(updates);
        deps.peer.emit("chat.done", {
          ...route,
          runId: run.runId,
          messageId: run.messageId,
          stopReason: "stop",
        });
        return;
      }
    }
    // A picked Pi Bot skill still means "use this skill", the same request the old menu
    // wrote out in the draft. Keep it in this turn's context, after the cached system prefix.
    const skillCommand =
      !tools?.connectionInstruction() && userCommand?.startsWith("/")
        ? local?.skills
            ?.commandEntries?.(bot.id, resourceGroupId, run.signal)
            .toSorted((a, b) => b.name.length - a.name.length)
            .find(({ name }) => {
              const tail = userCommand.slice(name.length + 1);
              return (
                userCommand.slice(1, name.length + 1).toLowerCase() === name.toLowerCase() &&
                (!tail || /^\s/u.test(tail))
              );
            })
        : undefined;
    let modelText = toolContext.spokenTargets
      ? text +
        "\n\n[Pi Bot] This is an ordered assignment, not a message. Use team_directory, then send_to_bot once per assignment in the original order. Use these verified recipient IDs in order: " +
        JSON.stringify(toolContext.spokenTargets) +
        ". Preserve all quantities and restrictions. Never send a chat message instead, and never repeat a successful dispatch."
      : text;
    if (userCommand && skillCommand?.id && skillCommand.promptArguments) {
      let args = userCommand.slice(skillCommand.name.length + 1).trimStart();
      // The group composer can qualify the command with the Bot picked from its slash menu.
      const mention = `@${storedBot.name}`;
      if (
        resourceGroupId &&
        args.slice(0, mention.length).toLowerCase() === mention.toLowerCase() &&
        (!args[mention.length] || /^\s/u.test(args[mention.length] ?? ""))
      )
        args = args.slice(mention.length);
      const expansion = await local?.skills?.expandPrompt?.(
        bot.id,
        resourceGroupId,
        skillCommand.id,
        args,
        run.signal,
      );
      if (expansion !== undefined)
        modelText = text.includes(userCommand)
          ? text.replace(userCommand, () => expansion)
          : `${expansion}\n\n${text}`;
    }
    // Dismissal sends nothing. Only the next user turn tells the model what happened.
    if (choices && userCommand !== undefined && !run.groupId) {
      const before = runs.get(run.runId)?.userMessageId;
      const previous =
        before && new MessagesRepo(deps.db).list(conversationId, { before, limit: 1 })[0];
      const usage = previous && previous.role === "assistant" && previous.usage;
      const pause =
        usage && typeof usage === "object" && !Array.isArray(usage)
          ? AppChoicePauseSchema.safeParse(usage.executionPause).data
          : undefined;
      if (pause?.answer?.text === QUESTION_DISMISSED) {
        const note =
          deps.language() === "zh"
            ? "用户关闭了上一次的应用选择卡，没有选择应用。"
            : "The user closed the previous app choice without picking an app.";
        modelText = `${note}\n\n${modelText}`;
      }
    }
    const executionPrompt = () =>
      local &&
      [
        tools?.connectionInstruction(),
        tools?.preloadedToolsInstruction(),
        skillCommand &&
          (deps.language() === "zh"
            ? `用户指定使用技能 ${JSON.stringify(deps.redactor.redact(skillCommand.name))}。`
            : `The user selected the skill ${JSON.stringify(deps.redactor.redact(skillCommand.name))}.`),
        viewNote,
        spokenBrowserFact(local, toolContext),
        toolContext.choiceOnly ? undefined : spokenChoicesFact(local, toolContext),
        runStateFacts(local, toolContext),
        local.execution.prompt(toolContext),
      ]
        .filter(Boolean)
        .join("\n\n");
    const sessionDir = join(deps.dataDir, "bots", bot.id, "sessions");
    const recordModel = () =>
      transaction(deps.db, () =>
        new RunEventsRepo(deps.db).append({
          runId: run.runId,
          conversationId,
          kind: "model.selected",
          payload: {
            provider: bot.modelProvider,
            model: bot.modelId,
            thinkingLevel: bot.thinkingLevel,
            tier:
              override || fixedDispatchModel
                ? "main"
                : (run.workflow?.contract.model?.tier ?? childTier ?? "main"),
          },
        }),
      );
    const connectionStatus = () => {
      const groupId = toolContext.permissionGroupId ?? toolContext.groupId;
      return unavailableConnectionSummary(
        local?.connectors,
        groupId ? { kind: "group", id: groupId } : { kind: "bot", id: bot.id },
      );
    };
    // The windows of a desktop task go into its first request.
    let currentView: Promise<string | undefined> | undefined;
    let started = false;
    const startingView = () => {
      // Only at the start: a request that goes on with this run follows the model's own reads.
      if (started) return currentView;
      started = true;
      // After a refused step the same message would only bring the same card again.
      if (!computerSpeedUp("FIRST_VIEW") || instantRefused) return undefined;
      if (!local?.computerUse?.firstView || resourceGroupId || run.routine || run.resume)
        return undefined;
      const running = tools;
      if (!running?.toolGroups().active.includes("computer")) return undefined;
      currentView = local.computerUse
        .firstView(toolContext, userCommand ?? text, run.signal, {
          // An app the message names and the person has not
          // allowed yet is read (and so asked about) before the first request.
          ...(computerSpeedUp("ASK_FIRST")
            ? {
                ask: async (app: string) => {
                  // The gate reads `cardOnly`: not passed by a conversation that approves
                  // everything (computer-grants.ts).
                  const call = {
                    id: randomUUID(),
                    tool: "ui_tree",
                    input: { app },
                    cardOnly: true,
                  };
                  const step = await running.runSynthetic(call, run.signal);
                  return step.allowed
                    ? { allowed: true, text: step.result.text, failed: !!step.result.isError }
                    : { allowed: false, reason: step.reason };
                },
              }
            : {}),
        })
        .then((first) => {
          // Screen content is untrusted from here on, as after a ui_tree call.
          if (first?.view) {
            noteUntrustedContent(toolContext);
            // Also for the conversation, as `noteOutsideAccess` does after a ui_tree call: this
            // read has no tool row, and a routine proposed later must still wait for its card.
            const access = local.outsideAccess.for(toolContext);
            access.external = true;
            access.otherExternal = true;
          }
          if (first?.declined) viewNote = declinedNote(first.declined, deps.language());
          return first?.view;
        });
      return currentView;
    };
    let firstPromptBoundary: { entryId: string; file: string } | undefined;
    let replacementSessionFile: string | undefined;
    let responseStarted = false;
    const openOptions: Omit<OpenSessionOptions, "model" | "thinkingLevel"> = {
      ...(routing ? { assertModelRecipient: routing.assertRecipient } : {}),
      ...(imported
        ? {
            initialHistory: () =>
              initialImportedHistory(
                deps.db,
                conversationId,
                runs.get(run.runId)?.userMessageId ?? run.messageId,
                deps.redactor,
                run.signal,
              ),
          }
        : {}),
      ...(directChatEligible && !isolateStopped
        ? {
            turnsWithoutModel: () =>
              instantTurns(
                deps.db,
                conversationId,
                runs.get(run.runId)?.userMessageId ?? run.messageId,
                deps.redactor,
              ),
          }
        : {}),
      ...((fixedDispatchModel || (!run.groupId && !run.routine)) && run.messageId
        ? {
            retryBoundary: {
              messageId: run.messageId,
              record: (entryId: string, file: string, messageId?: string) => {
                if (fixedDispatchModel && !messageId) firstPromptBoundary = { entryId, file };
                if (!run.groupId && !run.routine)
                  new ConversationRetriesRepo(deps.db).bind(
                    messageId ?? run.messageId,
                    file,
                    entryId,
                  );
              },
            },
          }
        : {}),
      botId: bot.id,
      homeDir: join(deps.dataDir, "bots", bot.id, "home"),
      sessionDir,
      sessionFile:
        (authorizedPerson ? undefined : run.routine?.sessionFile) ??
        (taskSession || isolateStopped
          ? join(sessionDir, `${conversationId}-${run.runId}.jsonl`)
          : (new BotSessionsRepo(deps.db).get(bot.id, conversationId) ??
            sessionFile ??
            join(
              sessionDir,
              imported ? `${conversationId}-${run.runId}.jsonl` : `${conversationId}.jsonl`,
            ))),
      ...(override || fixedDispatchModel ? { compactWithSelectedModel: true } : {}),
      ...(run.workflow && workflowPlace
        ? {
            workflowPrompt: deps.redactor.redact(
              workflowSystemBlock(
                run.workflow,
                {
                  folder: displayPath(workflowPlace.folder),
                  ...(workflowPlace.previous
                    ? {
                        previous: {
                          ...workflowPlace.previous,
                          folder: displayPath(workflowPlace.previous.folder),
                        },
                      }
                    : {}),
                },
                deps.language(),
                cheapChildrenAvailable(deps.db),
              ),
            ),
            workflowSkill: {
              name: run.workflow.name,
              ...(run.workflow.version ? { version: run.workflow.version } : {}),
              provenance: run.workflow.provenance ?? "imported",
              text: deps.redactor.redact(workflowSkillText(run.workflow, deps.language())),
            },
            modelTier:
              override || fixedDispatchModel
                ? "main"
                : (run.workflow.contract.model?.tier ?? "main"),
          }
        : childTier
          ? { modelTier: childTier }
          : {}),
      ...(tools ? { localTools: recall.tools(tools.ports) } : {}),
      // Only this Bot's enabled skills, read fresh for every run (no disk discovery).
      ...(tools && local
        ? {
            skills: {
              entries,
              language: deps.language(),
            },
          }
        : {}),
      signal: run.signal,
      waitForDispatch: () => local?.computerUse?.waitForDispatch?.(run.runId, run.signal),
      ...(local
        ? {
            requestObserver: {
              metrics: local.budgets.observer(toolContext).metrics,
              mayLeaveUnanswered: () =>
                local.budgets.observer(toolContext).mayLeaveUnanswered?.() ?? true,
              beforeRequest: (request) => {
                endForAppChoice();
                if (
                  request.kind === "response" &&
                  (toolContext.compactionProgress?.count ?? 0) >= 3
                ) {
                  stalledCompaction = true;
                  throw new AgentError("repeated_operation");
                }
                // A spoken choice is already persisted and read by the client. Another
                // response would rebuild the tool prefix just to ask the user to wait.
                // Keep the existing coordinator guard for non-voice and delegated runs.
                if (
                  request.kind === "response" &&
                  toolContext.todoRun?.paused?.question &&
                  ((run.justSaid && ownTurn(local, toolContext)?.spoken === true) ||
                    (toolContext.todoRun.afterQuestionCalls ?? 0) >= 2)
                ) {
                  questionEnded = true;
                  throw new AgentError("repeated_operation");
                }
                assertComputerProgress(toolContext, "request");
                local.budgets.observer(toolContext).beforeRequest(request);
                if (request.toolSet)
                  deps.logger.info(
                    JSON.stringify({
                      module: "agent-tools",
                      event: "model_request",
                      audit: true,
                      botId: run.botId,
                      runId: run.runId,
                      requestId: request.id,
                      kind: request.kind,
                      ...request.toolSet,
                      visible:
                        loggedCatalog === request.toolSet.catalogVersion
                          ? undefined
                          : request.toolSet.visible,
                      visibleCount: request.toolSet.visible.length,
                    }),
                  );
                if (request.toolSet) loggedCatalog = request.toolSet.catalogVersion;
                if (request.kind === "response") {
                  local.tasks.promptStarted(run.runId);
                  local.background.continuation.validateProjection(run.runId);
                  backgroundRequests.add(request.id);
                }
              },
              settled: (request) => {
                local.budgets.observer(toolContext).settled(request);
                if (backgroundRequests.delete(request.id)) {
                  responseStarted ||= request.complete || !!request.outputObserved;
                  if (request.complete) local.background.continuation.confirmProjection(run.runId);
                }
              },
              normalRoute: () => {
                fastRouteSkipped = true;
              },
              // Hashes, counts and item types only; explains prompt-cache misses on the
              // user's machine without any prompt text.
              cacheDiagnostic: (line) =>
                deps.logger.info(
                  JSON.stringify({
                    module: "agent-cache",
                    event: "cache_request",
                    botId: run.botId,
                    runId: run.runId,
                    ...line,
                  }),
                ),
            },
          }
        : {}),
      unattended: !!run.routine,
      onCompaction: (event) => {
        if (event.part) {
          if (!run.aborted && !run.signal.aborted && !run.executionTaskId)
            deps.peer.emit("chat.compaction", { ...route, runId: run.runId, ...event.part });
          return;
        }
        if (event.phase === "end" && event.outcome === "done") {
          toolContext.compactionProgress ??= { count: 0, reads: [] };
          toolContext.compactionProgress.count++;
        }
        if (event.phase === "end")
          transaction(deps.db, () =>
            new RunEventsRepo(deps.db).append({
              runId: run.runId,
              conversationId,
              kind: "compaction.finished",
              payload: {
                reason: event.reason,
                entryCount: event.entryCount,
                durationMs: event.durationMs,
                outcome: event.outcome,
                failure: event.failure?.code,
              },
            }),
          );
        if (event.phase !== "start")
          deps.logger[event.failure || event.outcome === "error" ? "warn" : "info"](
            JSON.stringify({
              module: "chat",
              event: "compaction",
              phase: event.phase,
              audit: true,
              botId: run.botId,
              runId: run.runId,
              reason: event.reason,
              entryCount: event.entryCount,
              durationMs: event.durationMs,
              outcome: event.outcome,
              provider: bot.modelProvider,
              model: bot.modelId,
              ...(event.failure ? { failure: event.failure } : {}),
              ...(event.metrics ? { metrics: event.metrics } : {}),
            }),
          );
        if (run.aborted || run.signal.aborted || event.phase === "progress") return;
        if (!run.executionTaskId)
          deps.peer.emit("chat.status", {
            ...route,
            runId: run.runId,
            messageId: run.messageId,
            state: "running",
            compacting: event.phase === "start",
          });
      },
      systemPrompt: (model, providerName) => {
        // Before tools are read: screenshot tools are offered only to image-capable models.
        // The per-reply cap, not the model's ceiling: a 128k-output model still answers in at
        // most 32k tokens, and the truncation hint sizes its chunks from this.
        tools?.useModel(
          model.input,
          model.maxTokens === undefined ? undefined : responseMaxTokens(model.maxTokens),
        );
        const search = local?.deps.search?.get();
        const system = botSystemPrompt(
          bot,
          deps.language(),
          model,
          providerName,
          {
            definitions: tools?.ports.definitions ?? [],
            resident: local?.deps.resident,
            levels: local ? runPermissions(local, toolContext).levels : undefined,
            search: search ? { provider: search.provider } : null,
            memoryMode: resourceGroupId ? "ask" : (bot.memoryMode ?? "auto"),
            group: !!resourceGroupId,
            // Only runs with a resolved workplace can act on the scratch-file advice.
            workplace: !!workplace,
          },
          local?.deps.capabilityTools ?? { specs: {}, groups: [] },
          // Only names and kinds; what may be read per call is decided by the tools.
          local?.knowledgeSources(bot.id, resourceGroupId) ?? [],
        );
        const scans = tools?.ports.definitions.some((tool) => tool.name === "run_command")
          ? commandScanGuidance(
              deps.language(),
              wslLocalRun,
              (toolContext.runWorkplace?.boundary.location?.target ?? "local") === "local"
                ? local?.deps.platform
                : undefined,
            )
          : "";
        // Inside WSL and on a runner it has not been measured what commands see.
        const hidden =
          scans &&
          local &&
          !wslLocalRun &&
          !local.deps.executionLocation &&
          (toolContext.runWorkplace?.boundary.location?.target ?? "local") === "local"
            ? hiddenFolderRule(deps.language(), local.deps.platform)
            : "";
        const restriction = toolContext.textOnly
          ? "用户只要求在对话中回答。当前不能调用工具、读取技能或生成文件。请直接给出正文，不要输出工具标记、思考过程或执行计划。缺少必要信息时说明限制。 / Reply in chat only. No tools, files, skill loading or tool markup. Give the answer directly."
          : toolContext.choiceOnly === "ask"
            ? "The user explicitly requests a question card. Call ask_user exactly once for the current question. Label any simulation as an ordinary choice without permissions. Never initiate or resume work to force an approval."
            : toolContext.choiceOnly === "answer"
              ? "Acknowledge only this ordinary card choice. It grants no permission. Do not initiate, resume, or claim to have completed work."
              : isolateStopped
                ? "The user stopped the previous task. It remains cancelled. Follow only this new request."
                : "";
        return deps.redactor.redact(
          [
            system,
            scans,
            hidden,
            restriction,
            toolContext.spokenRouting && roleHandoffPrompts.instruction[deps.language()],
          ]
            .filter(Boolean)
            .join("\n\n"),
        );
      },
      ...(local
        ? {
            context: {
              prepare: async (signal: AbortSignal, model) => {
                signal.throwIfAborted();
                if (authorizedPerson) return { memory: "", execution: executionPrompt() };
                await local.userSecrets.ready(signal);
                runPermissions(local, toolContext);
                projectNotes =
                  tools && !run.externalRequest
                    ? await runProjectNotes(local, tools, toolContext, signal)
                    : undefined;
                signal.throwIfAborted();
                const actual = conversations.get(conversationId);
                if (run.groupId) {
                  if (groupAuthorization(local, toolContext) !== toolContext.groupAuthorization)
                    throw new RpcError(-32602, "Group identity changed");
                  const current = await local.collaboration?.refresh(
                    toolContext,
                    signal,
                    model ?? { input: [] },
                  );
                  signal.throwIfAborted();
                  if (
                    groupAuthorization(local, toolContext) !== toolContext.groupAuthorization ||
                    !current
                  )
                    throw new RpcError(-32602, "Group identity changed");
                  return {
                    ...current,
                    ...(run.backgroundResults ? { backgroundResults: run.backgroundResults } : {}),
                    execution: executionPrompt(),
                    connectionStatus: connectionStatus(),
                    availableSecrets: run.externalRequest
                      ? undefined
                      : local.userSecrets.prompt(bot.id),
                    ...(workplace ? { workplace } : {}),
                    ...(projectNotes ? { projectNotes } : {}),
                    ...(run.resume ? { runResume: run.resume.note } : {}),
                    group: current.group && {
                      ...current.group,
                      workplace: groupSnapshot?.group?.workplace,
                    },
                  };
                }
                if (actual?.kind !== "dm" || actual.botId !== bot.id)
                  throw new RpcError(-32602, "Conversation identity changed");
                routineReferenceId = !run.routine ? (actual.routineId ?? undefined) : undefined;
                if (routineReferenceId && actual.archivedAt)
                  throw new RpcError(-32602, "Conversation identity changed");
                routineReference = routineReferenceId
                  ? routineTopicReference(
                      deps.db,
                      { ...route, runId: run.runId, signal },
                      deps.redactor,
                    )
                  : undefined;
                if (routineReference) noteUntrustedContent(toolContext);
                const memoryReq = {
                  groupOnly: run.externalRequest,
                  query: memoryQuery,
                  authorizedPerson,
                  runId: run.runId,
                  runSignal: run.signal,
                  signal,
                  project: memoryProjectPath(toolContext),
                  onUsed: rememberUsed,
                };
                const memoryParts = resourceGroupId
                  ? ((await local.groupMemory.recallParts?.(resourceGroupId, bot.id, memoryReq)) ??
                    local.groupMemory.promptParts?.(resourceGroupId, bot.id, memoryReq) ?? {
                      base: local.groupMemory.prompt(resourceGroupId, bot.id, memoryReq),
                      recalled: "",
                    })
                  : run.externalRequest
                    ? { base: "", recalled: "" }
                    : ((await local.memory.recallParts?.(bot.id, memoryReq)) ??
                      local.memory.promptParts?.(bot.id, memoryReq) ?? {
                        base: local.memory.prompt(bot.id, memoryReq),
                        recalled: "",
                      });
                // Here, not only in `refresh`: the run's context blocks are fixed from this snapshot
                // (ReferenceLayout.reset), so a view first returned by a refresh was never shown.
                const view = await startingView();
                return {
                  ...(routineReference ? { routineTopicReference: routineReference } : {}),
                  ...(run.backgroundResults ? { backgroundResults: run.backgroundResults } : {}),
                  memory: memoryParts.base,
                  ...(memoryParts.recalled ? { memoryRecall: memoryParts.recalled } : {}),
                  ...(view ? { currentView: view } : {}),
                  execution: executionPrompt(),
                  connectionStatus: connectionStatus(),
                  availableSecrets: run.externalRequest
                    ? undefined
                    : local.userSecrets.prompt(bot.id),
                  ...(workplace ? { workplace } : {}),
                  ...(projectNotes ? { projectNotes } : {}),
                  ...(run.routine?.resumeFacts ? { routineResume: run.routine.resumeFacts } : {}),
                  ...(run.resume ? { runResume: run.resume.note } : {}),
                  ...(run.routine?.ledger ? { routineLedger: run.routine.ledger } : {}),
                  ...(run.routine?.summary ? { routineSummary: run.routine.summary } : {}),
                };
              },
              ...(run.groupId
                ? {
                    refresh: async (signal, model) => {
                      signal.throwIfAborted();
                      if (authorizedPerson) return { memory: "", execution: executionPrompt() };
                      if (groupAuthorization(local, toolContext) !== toolContext.groupAuthorization)
                        throw new RpcError(-32602, "Group identity changed");
                      const current = await local.collaboration?.refresh(
                        toolContext,
                        signal,
                        model ?? { input: [] },
                      );
                      signal.throwIfAborted();
                      if (groupAuthorization(local, toolContext) !== toolContext.groupAuthorization)
                        throw new RpcError(-32602, "Group identity changed");
                      if (!current) throw new RpcError(-32602, "Group context unavailable");
                      return {
                        ...current,
                        execution: executionPrompt(),
                        connectionStatus: connectionStatus(),
                        availableSecrets: local.userSecrets.prompt(bot.id),
                        ...(workplace ? { workplace } : {}),
                        ...(projectNotes &&
                        runPermissions(local, toolContext).levels.read_file !== "never"
                          ? { projectNotes }
                          : {}),
                        ...(run.resume ? { runResume: run.resume.note } : {}),
                        group: current.group && {
                          ...current.group,
                          workplace: groupSnapshot?.group?.workplace,
                        },
                      };
                    },
                  }
                : {
                    refresh: async (signal: AbortSignal) => {
                      signal.throwIfAborted();
                      if (authorizedPerson) return { memory: "", execution: executionPrompt() };
                      if (routineReferenceId) {
                        const actual = conversations.get(conversationId);
                        if (
                          actual?.kind !== "dm" ||
                          actual.botId !== bot.id ||
                          actual.routineId !== routineReferenceId ||
                          actual.archivedAt
                        )
                          throw new RpcError(-32602, "Conversation identity changed");
                      }
                      const memoryReq = {
                        groupOnly: run.externalRequest,
                        query: memoryQuery,
                        authorizedPerson,
                        runId: run.runId,
                        runSignal: run.signal,
                        signal,
                        project: memoryProjectPath(toolContext),
                        onUsed: rememberUsed,
                      };
                      const memoryParts = resourceGroupId
                        ? ((await local.groupMemory.recallParts?.(
                            resourceGroupId,
                            bot.id,
                            memoryReq,
                          )) ??
                          local.groupMemory.promptParts?.(resourceGroupId, bot.id, memoryReq) ?? {
                            base: local.groupMemory.prompt(resourceGroupId, bot.id, memoryReq),
                            recalled: "",
                          })
                        : run.externalRequest
                          ? { base: "", recalled: "" }
                          : ((await local.memory.recallParts?.(bot.id, memoryReq)) ??
                            local.memory.promptParts?.(bot.id, memoryReq) ?? {
                              base: local.memory.prompt(bot.id, memoryReq),
                              recalled: "",
                            });
                      // Never read here: what a refresh reads first is not shown, but would count
                      // as shown and could bring a card for nothing.
                      const view = await currentView;
                      return {
                        ...(routineReference ? { routineTopicReference: routineReference } : {}),
                        memory: memoryParts.base,
                        ...(memoryParts.recalled ? { memoryRecall: memoryParts.recalled } : {}),
                        ...(view ? { currentView: view } : {}),
                        execution: executionPrompt(),
                        connectionStatus: connectionStatus(),
                        availableSecrets: run.externalRequest
                          ? undefined
                          : local.userSecrets.prompt(bot.id),
                        ...(workplace ? { workplace } : {}),
                        ...(projectNotes &&
                        runPermissions(local, toolContext).levels.read_file !== "never"
                          ? { projectNotes }
                          : {}),
                        ...(run.routine?.resumeFacts
                          ? { routineResume: run.routine.resumeFacts }
                          : {}),
                        ...(run.resume ? { runResume: run.resume.note } : {}),
                        ...(run.routine?.ledger ? { routineLedger: run.routine.ledger } : {}),
                        ...(run.routine?.summary ? { routineSummary: run.routine.summary } : {}),
                      };
                    },
                  }),
              redact: (text: string) => deps.redactor.redact(text),
            },
          }
        : {}),
    };
    const open = () =>
      deps.agent.openSession({
        ...openOptions,
        model: { provider: bot.modelProvider as string, id: bot.modelId as string },
        thinkingLevel: bot.thinkingLevel,
        ...(replacementSessionFile ? { sessionFile: replacementSessionFile } : {}),
      });
    const selectFallback = async (error: unknown) => {
      if (!routing?.active || run.signal.aborted || run.approvalPause) return false;
      const issue = dispatchStartupFailure(error, bot.modelProvider ?? "");
      if (!issue) return false;
      const replacement = await routing.resolve(issue, undefined, toolContext.executionClock);
      if (!replacement) return false;
      ({ bot, override } = replacement);
      return true;
    };
    const openSession = async () => {
      for (;;) {
        recordModel();
        try {
          // Setup owns listeners and the transcript. The Bot stays locked until it settles.
          run.session = await open();
        } catch (error) {
          if (!(await selectFallback(error))) throw error;
          continue;
        }
        run.signal.throwIfAborted();
        toolContext.toolInputSession = {
          id: run.session.sessionFile,
          model: runModel(bot, run.session).runModel,
        };
        if (run.routine || taskSession) {
          /* Run-owned sessions never replace ordinary topic follow-up sessions. */
        } else if (run.groupId)
          new BotSessionsRepo(deps.db).set(bot.id, conversationId, run.session.sessionFile);
        else conversations.update(conversationId, { piSessionFile: run.session.sessionFile });
        runs.session(run.runId, run.session.sessionFile);
        if (run.aborted) throw new AgentError("aborted");
        return run.session;
      }
    };
    let session = await openSession();
    timer = setInterval(() => {
      try {
        replies.checkpoint();
      } catch {
        deps.logger.error("Chat checkpoint failed");
        run.aborted = true;
        abortRun(run, { code: "checkpoint_failed" });
        if (run.session) {
          run.aborting ??= run.session.abort();
          void run.aborting.catch(() => deps.logger.warn("Session abort failed"));
        }
      }
    }, 500);
    deps.logger.info(
      JSON.stringify({
        module: "chat",
        event: "send",
        audit: true,
        botId: run.botId,
        runId: run.runId,
        imageCount: images.length,
        // Which model ran: retros could not tell which provider/model a run used.
        ...(run.session?.model ? { model: run.session.model } : {}),
      }),
    );
    let hasVisibleOutputOrAddition = false;
    /** The sentence a plan verified, shown the way the model's own next reply would be. */
    const showVerified = () => {
      const said = verified;
      verified = undefined;
      if (said === undefined || run.aborted || run.signal.aborted) return undefined;
      hasVisibleOutputOrAddition = true;
      recall.observe({ kind: "reply", text: said });
      replies.event({ type: "replyStart" });
      replies.event({ type: "delta", text: said });
      replies.flush();
      return said;
    };
    const onEvent = (event: SessionEvent) => {
      // For the tool run alone; never shown or stored.
      if (event.type === "toolArguments") {
        tools?.toolArguments(event);
        return;
      }
      if (!run.aborted && !run.signal.aborted) modelSlow.event(event);
      if (event.type === "reconnect") {
        deps.logger.info(
          JSON.stringify({
            module: "chat",
            event: "model_reconnect",
            audit: true,
            botId: run.botId,
            runId: run.runId,
            phase: event.phase,
            attempt: event.attempt,
            maxAttempts: event.maxAttempts,
            ...(event.phase === "start"
              ? { delayMs: event.delayMs, reason: event.reason, status: event.status }
              : { outcome: event.outcome }),
          }),
        );
        if (run.aborted || run.signal.aborted) return;
        if (!run.executionTaskId)
          deps.peer.emit("chat.status", {
            ...route,
            runId: run.runId,
            messageId: run.messageId,
            state: "running",
            reconnecting:
              event.phase === "start"
                ? { attempt: event.attempt, maxAttempts: event.maxAttempts }
                : null,
          });
        return;
      }
      // A stopped run still owes the renderer its transient-state clear.
      if (event.type === "activity" && event.activity.phase === "clear") {
        replies.event(event);
        return;
      }
      if (run.aborted || run.signal.aborted) return;
      // Another tool of the same turn kept the model going; what it says comes after.
      if (event.type === "replyStart") showVerified();
      if (event.type === "delta" || event.type === "addition") hasVisibleOutputOrAddition = true;
      if (event.type === "delta") recall.observe({ kind: "reply", text: event.text });
      if (event.type === "replyStart") recall.observe({ kind: "replyEnd" });
      replies.event(event);
    };
    type PromptValue = Awaited<ReturnType<BotSession["prompt"]>>;
    let outputContinuations = 0;
    let connectionContinuations = 0;
    const pastFailure = pastRepeatedFailure<PromptValue>(
      (next) => session.prompt(deps.redactor.redact(next), onEvent),
      () => {
        // The next step of a group, a parent task, a routine or a workflow goes by how this run
        // ended: having given up must stay an error there.
        const judged =
          run.groupId || run.taskId || run.executionTaskId || run.routine || run.workflow;
        if (judged || run.approvalPause || run.aborted || run.signal.aborted) return "no";
        if (toolContext.todoRun?.paused) return "no";
        const refused = deps.db
          .prepare(
            `SELECT 1 FROM tool_calls t JOIN messages m ON m.id = t.message_id
             WHERE m.run_id = ? AND t.status = 'blocked' LIMIT 1`,
          )
          .get(run.runId);
        return refused ? "words" : "yes";
      },
      (time) => {
        replies.flush();
        deps.logger.info(
          JSON.stringify({
            module: "chat",
            event: "repeated_failure_continuation",
            audit: true,
            botId: run.botId,
            runId: run.runId,
            attempt: time,
          }),
        );
      },
    );
    /**
     * One model request with the program's checks, plus — when the cap cut the answer — up to
     * two continuations inside the same reply. The run keeps its budget and permissions; only
     * the receipt counts how often this happened.
     */
    const ask = async (next: string, withImages?: ImageContent[]): Promise<PromptValue> => {
      let value = await pastFailure(() =>
        session.prompt(deps.redactor.redact(next), onEvent, withImages),
      );
      replies.flush();
      const said = toolContext.todoRun?.paused?.appChoice ? undefined : showVerified();
      // The turn ended with the tool: this sentence is its answer.
      if (said !== undefined) value = { ...value, stopReason: "stop", finalText: said };
      for (;;) {
        if (run.approvalPause || run.aborted || value.stopReason === "aborted")
          throw new AgentError("aborted");
        assertComputerProgress(toolContext, "reply");
        if (value.stopReason === "error") throw new AgentError("provider_error");
        endForAppChoice();
        if (value.stopReason === "length" && value.interrupted && !run.signal.aborted) {
          if (connectionContinuations >= CONNECTION_CONTINUATION_LIMIT)
            throw new AgentError("network");
          connectionContinuations += 1;
          deps.logger.info(
            JSON.stringify({
              module: "chat",
              event: "connection_continuation",
              audit: true,
              botId: run.botId,
              runId: run.runId,
              attempt: connectionContinuations,
            }),
          );
          replies.continueSameReply();
          value = await pastFailure(() =>
            session.prompt(deps.redactor.redact(connectionContinuation()), onEvent),
          );
          replies.flush();
          continue;
        }
        if (
          value.stopReason !== "length" ||
          run.signal.aborted ||
          outputContinuations >= OUTPUT_CONTINUATION_LIMIT
        )
          return value;
        outputContinuations += 1;
        deps.logger.info(
          JSON.stringify({
            module: "chat",
            event: "output_continuation",
            audit: true,
            botId: run.botId,
            runId: run.runId,
            attempt: outputContinuations,
            repeatedThinking: value.repeatedThinking === true,
          }),
        );
        // Same reply, not a new one: the user reads one answer that was cut and continued.
        replies.continueSameReply();
        const repeated = value.repeatedThinking === true;
        value = await pastFailure(() =>
          session.prompt(deps.redactor.redact(outputLimitContinuation(repeated)), onEvent),
        );
        replies.flush();
      }
    };
    let result: PromptValue;
    for (;;) {
      try {
        result = await ask(modelText, images);
        break;
      } catch (error) {
        // Retry only the first request before anything visible or tool execution. Branch at the
        // SDK's boundary so the replacement never receives a duplicate prompt or failed reply.
        if (
          questionEnded ||
          toolContext.todoRun?.paused?.appChoice ||
          !routing?.active ||
          responseStarted ||
          hasVisibleOutputOrAddition ||
          new ChatAdditionsRepo(deps.db).pending(run.runId) > 0 ||
          tools?.modelToolCalls() ||
          !(await selectFallback(error))
        )
          throw error;
        if (firstPromptBoundary) {
          const input = {
            sessionFile: firstPromptBoundary.file,
            sessionDir,
            boundary: firstPromptBoundary.entryId,
            startedAt: "",
            finishedAt: "",
            signal: run.signal,
          };
          const inspected = await inspectRetrySession(input);
          const branch = await forkRetrySession({ ...input, expectedHash: inspected.hash });
          replacementSessionFile = branch.sessionFile;
          firstPromptBoundary = undefined;
        }
        session.dispose();
        run.session = undefined;
        session = await openSession();
      }
    }
    if (tools && deps.local) {
      const local = deps.local;
      // Markup in the reply is not a tool call. Ask once for the real call before the
      // text is treated as the answer; a tool that really ran alongside the markup is untouched.
      const marker =
        result.stopReason === "stop"
          ? textToolCallMarker(result.finalText ?? replies.content, [
              ...(toolContext.textOnly ? ["tool_call"] : []),
              ...local.toolDefinitions.map((tool) => tool.name),
              ...Object.keys(local.deps.capabilityTools.specs),
            ])
          : null;
      if (marker && !result.calledTools?.includes(marker)) {
        deps.logger.info(
          JSON.stringify({
            module: "chat",
            event: "text_tool_call",
            audit: true,
            botId: run.botId,
            runId: run.runId,
            tool: marker,
          }),
        );
        replies.segment();
        result = await ask(
          toolContext.textOnly
            ? "上条回复包含未执行的工具标记。本次仅可用已有信息直接在对话中回答，请给出正文。不要调用工具、输出工具标记或声称已经执行操作。"
            : textToolCallCorrection(marker),
        );
      }
      // A text reply is not a handoff. Give Pi one chance to route an explicit request
      // only if nothing was attempted. Never replay a gate, a partial batch or a steer.
      if (
        toolContext.spokenRouting &&
        !marker &&
        !/[?？]|请指定|请选择|无法委派|无法派发|不能派发|没有合适|cannot dispatch|unable to delegate/iu.test(
          result.finalText ?? replies.content,
        ) &&
        result.stopReason === "stop" &&
        !run.signal.aborted &&
        !run.aborted &&
        !run.approvalPause &&
        !toolContext.todoRun?.paused &&
        !result.calledTools?.length &&
        tools.modelToolCalls() === 0 &&
        !new ChatAdditionsRepo(deps.db).said(run.runId).length &&
        !new ChatAdditionsRepo(deps.db).pending(run.runId)
      ) {
        replies.segment();
        result = await ask(roleHandoffPrompts.reminder[deps.language()]);
      }
      // The delivery rule asks for a file, but a long document-shaped reply can still be
      // the whole answer. One fixed reminder, once per run, only when no write really succeeded.
      if (
        !toolContext.textOnly &&
        !toolContext.spokenRouting &&
        deliveryOnlyInReply({
          stopReason: result.stopReason,
          reply: result.finalText ?? replies.content,
          wroteFiles: tools.successfulFileWrites(),
          hasWorkplace: !!toolContext.runWorkplace?.cwd,
          inGroup: !!run.groupId,
          userText: text,
          writeFileNever: runPermissions(local, toolContext).levels.write_file === "never",
        })
      ) {
        deps.logger.info(
          JSON.stringify({
            module: "chat",
            event: "delivery_in_reply",
            audit: true,
            botId: run.botId,
            runId: run.runId,
          }),
        );
        replies.segment();
        result = await ask(deliveryFileReminder());
      }
      // A completed turn that showed nothing: no text and no tool call (a card, a pause or a file
      // is a tool call, so those never count). Ask once through the same channel.
      if (
        result.stopReason === "stop" &&
        !(result.finalText ?? replies.content).trim() &&
        !replies.content.trim() &&
        tools.modelToolCalls() === 0
      ) {
        deps.logger.info(
          JSON.stringify({
            module: "chat",
            event: "empty_reply",
            audit: true,
            botId: run.botId,
            runId: run.runId,
          }),
        );
        replies.segment();
        result = await ask(emptyReplyReminder());
      }
      const prompt = async (next: string) => {
        replies.segment();
        return ask(next);
      };
      const driver = new TodoFollowThrough({
        local: deps.local,
        run,
        context: toolContext,
        toolGroups: () => tools?.toolGroups() ?? { active: [], available: [] },
        toolCalls: () => tools?.modelToolCalls() ?? 0,
        replyText: () => replies.content,
      });
      let firstCheck = true;
      let checkedChanges = -1;
      let checkHalted = false;
      delivery =
        local.collaboration?.deliveryRun?.(toolContext, run.workflow) ??
        (run.workflow && workflowPlace
          ? new DeliveryRun({
              sources: () =>
                deliverySources(
                  deps.db,
                  run.runId,
                  run.workflow?.inputs,
                  local.collaboration?.deliveryProvenance?.(run.runId),
                  toolContext.runWorkplace?.cwd,
                  toolContext.runWorkplace
                    ? workspaceFiles(local, toolContext.runWorkplace.boundary)
                    : undefined,
                ),
              workflow: run.workflow,
              folder: workflowPlace.folder,
              office: () => local.officeProvider,
              language: deps.language(),
              signal: run.signal,
              logger: deps.logger,
              runId: run.runId,
              botId: run.botId,
            })
          : roleDeliveryRun(local, toolContext, bot, text));
      const calledTools = new Set(result.calledTools ?? []);
      for (;;) {
        if (deps.local.background.waitingRun(run.runId)) break;
        if (
          toolContext.todoRun?.paused?.question &&
          local.collaboration?.deliveryProvenance?.(run.runId)
        ) {
          // A plan step's question is not a failed delivery; wait for its answer before checking.
          delivery = undefined;
          break;
        }
        // Check every code-changing pass once; no new SDK owner, locks or budget are created.
        const check = new AutoCheckRun({
          local: deps.local,
          run,
          context: toolContext,
          tools,
          replies,
          language: deps.language(),
          prompt,
        });
        const changes = toolContext.todoRun?.codeChanges ?? 0;
        if (checkedChanges !== changes) {
          result = await check.drive(result, firstCheck);
          checkedChanges = toolContext.todoRun?.codeChanges ?? 0;
        }
        for (const tool of result.calledTools ?? []) calledTools.add(tool);
        firstCheck = false;
        checkHalted = check.halted;
        if (check.halted || run.aborted || result.stopReason !== "stop") {
          if (check.halted && toolContext.todoRun?.armed) {
            toolContext.todoRun.paused = { reason: "check_blocked", summary: "" };
            deps.local.noteParentContinuation(toolContext);
          }
          break;
        }
        // Once nothing else follows, the delivery check may send one fix round back.
        // Not while this run's hand-offs are out; the sign-off run checks instead.
        const next =
          driver.next(result) ??
          (toolContext.workflowPipeline?.assigned ? undefined : await delivery?.next());
        if (!next) break;
        result = await prompt(next);
      }
      // Check only an admitted spoken revision in the receiver's own run.
      // No redispatch, re-opening a paused task or replay of tools.
      if (
        result.stopReason === "stop" &&
        !run.groupId &&
        !run.externalRequest &&
        !run.routine &&
        !run.aborted &&
        !run.signal.aborted &&
        !run.approvalPause &&
        !toolContext.todoRun?.paused &&
        !local.background.waitingRun(run.runId) &&
        !tools.successfulFileWrites()
      ) {
        const additions = new ChatAdditionsRepo(deps.db);
        const sourceId = runs.get(run.runId)?.userMessageId;
        const source = sourceId ? new MessagesRepo(deps.db).get(sourceId) : undefined;
        if (
          source?.usage &&
          typeof source.usage === "object" &&
          "dispatch" in source.usage &&
          source.usage.dispatch &&
          additions.spoken(run.runId) &&
          !additions.pending(run.runId)
        ) {
          const change = deps.db
            .prepare(`SELECT content,json_extract(usage,'$.spoken') spoken FROM messages
            WHERE run_id=? AND role='user' AND json_extract(usage,'$.chatAddition.state') IN ('received','processed')
            AND json_extract(usage,'$.chatAddition.mode')='steer' ORDER BY rowid DESC LIMIT 1`)
            .get(run.runId);
          const fix =
            change?.spoken === 1 &&
            sentenceCorrection(String(change.content), result.finalText ?? replies.content);
          if (fix) {
            const previousTextOnly = toolContext.textOnly;
            toolContext.textOnly = true;
            try {
              replies.segment();
              result = await session.prompt(fix, onEvent);
            } finally {
              toolContext.textOnly = previousTextOnly;
            }
          }
        }
      }
      // Once per turn, after a normal end that changed files, the reviewer looks at it.
      // Review children (execution tasks) and groups never ask; the coordinator dispatches there.
      if (
        bot.autoReview &&
        !run.groupId &&
        !run.executionTaskId &&
        !run.aborted &&
        !checkHalted &&
        result.stopReason === "stop" &&
        !toolContext.todoRun?.paused &&
        !deps.local.background.waitingRun(run.runId) &&
        !calledTools.has("review_start") &&
        (tools?.successfulFileWrites() || (toolContext.todoRun?.codeChanges ?? 0) > 0)
      ) {
        deps.logger.info(
          JSON.stringify({
            module: "chat",
            event: "auto_review",
            audit: true,
            botId: run.botId,
            runId: run.runId,
          }),
        );
        result = await prompt(autoReviewPrompt());
        for (const tool of result.calledTools ?? []) calledTools.add(tool);
      }
      const review = workQualityReceipt(toolContext.quality);
      result = {
        ...result,
        calledTools: [...calledTools],
        ...(review
          ? {
              usage: {
                ...(result.usage && typeof result.usage === "object" && !Array.isArray(result.usage)
                  ? result.usage
                  : { usage: result.usage ?? null }),
                workQuality: review,
              },
            }
          : {}),
      };
      // A turn that ends cleanly with member replies still owed waits for them (A109 ledger);
      // follow-through may not have run (no plan, plan mode), so the end of the turn decides.
      if (result.stopReason === "stop" && !run.aborted && !run.signal.aborted)
        awaitPendingMemberReplies(deps.local, toolContext);
      // Final state of this run, including pauses raised by tool boundaries (browser takeover).
      deps.local.noteParentContinuation(toolContext);
      if (toolContext.todoRun?.paused) replies.pause(toolContext.todoRun.paused);
      if (
        deps.local.tasks.isContinuation(run.runId) &&
        deps.local.execution.mode(toolContext) === "plan"
      )
        replies.pause({ reason: "review_summary", summary: "" });
    }
    // Do not publish a model's greeting as the result of a completed calculation.
    // Use only this receiver's own output, never reasoning or another task's messages.
    if (
      tools &&
      result.stopReason === "stop" &&
      !run.groupId &&
      !run.routine &&
      !run.externalRequest &&
      !run.aborted &&
      !run.signal.aborted &&
      !toolContext.todoRun?.paused &&
      greetingOnly(result.finalText ?? replies.content)
    ) {
      const pair = tools.calculationPair();
      const sourceId = runs.get(run.runId)?.userMessageId;
      const source = pair && sourceId ? new MessagesRepo(deps.db).get(sourceId) : undefined;
      if (
        pair &&
        source?.role === "user" &&
        source.conversationId === conversationId &&
        source.usage &&
        typeof source.usage === "object" &&
        "dispatch" in source.usage &&
        source.usage.dispatch &&
        !new ChatAdditionsRepo(deps.db).said(run.runId).length &&
        !new ChatAdditionsRepo(deps.db).pending(run.runId)
      ) {
        const answer = verifiedDailyResult(source.content, pair, deps.language());
        if (answer) {
          replies.event({ type: "replyStart" });
          replies.event({ type: "delta", text: answer });
          replies.flush();
          result = { ...result, finalText: answer };
        }
      }
    }
    // Recorded before finishing; a failed delivery keeps every artifact and the reply as they are.
    const deliveryRecord = toolContext.workflowPipeline?.assigned
      ? undefined
      : await delivery?.record();
    // Also a reply cut by length or a provider error that came back as a result, not a throw.
    const delivered = run.signal.aborted
      ? undefined
      : await deliverOutputs(
          result.finalText ?? replies.content,
          run.signal,
          result.stopReason === "stop" &&
            deliveryRecord?.status === "passed" &&
            run.workflow &&
            workflowPlace
            ? run.workflow.contract.deliverables.map((item) =>
                join(workflowPlace?.folder ?? "", item.path),
              )
            : [],
        );
    run.signal.throwIfAborted();
    toolContext.assistantReply = tools?.reply();
    const modelToolCalls = tools?.modelToolCalls() ?? result.calledTools?.length ?? 0;
    const zeroToolPromise =
      result.stopReason === "stop" &&
      promisedWithoutTools(result.finalText ?? replies.content, modelToolCalls);
    if (zeroToolPromise && !toolContext.todoRun?.paused && !toolContext.todoRun?.yieldedToMembers)
      replies.pause({
        reason: "blocked",
        summary: "",
        observation: "promised_without_tools",
      });
    tools?.finish();
    publishRunActivity(toolContext.messageId, { phase: "clear" });
    const usage = MessageSchema.shape.usage.parse(redactValue(result.usage ?? null, deps.redactor));
    const finalReply = result.finalText?.trim()
      ? result.finalText
      : (toolContext.assistantReply ?? result.finalText ?? replies.content);
    const replyCitations =
      run.groupId &&
      !run.workflow &&
      result.stopReason === "stop" &&
      ["researcher", "data-analyst"].includes(bot.role?.id ?? "") &&
      !deps.local?.collaboration?.deliveryProvenance?.(run.runId)
        ? await checkReplyCitations(
            [finalReply, new MessagesRepo(deps.db).get(run.messageId)?.content ?? ""],
            deliverySources(deps.db, run.runId),
            run.signal,
          )
        : undefined;
    // The original schema has no stop_reason column; preserve it with the usage JSON.
    const truncated = result.stopReason === "length";
    const memory =
      !authorizedPerson &&
      !truncated &&
      !run.externalRequest &&
      !run.executionTaskId &&
      !run.routine &&
      !run.threadId
        ? deps.local?.memoryExtraction
        : undefined;
    let updates: Message[] = [];
    const completed = transaction(deps.db, () => {
      run.signal.throwIfAborted();
      if (zeroToolPromise)
        new RunEventsRepo(deps.db).append({
          runId: run.runId,
          conversationId,
          kind: "run.execution_observation",
          payload: { code: "promised_without_tools", toolCalls: 0 },
        });
      const groupExecution =
        !authorizedPerson && result.stopReason === "stop"
          ? deps.local?.collaboration?.groupExecution?.(toolContext)
          : undefined;
      updates = replies.finish(
        truncated ? "error" : "done",
        {
          ...(usage && typeof usage === "object" && !Array.isArray(usage) ? usage : { usage }),
          ...(outputContinuations ? { outputContinuations } : {}),
          ...(fastRouteSkipped ? { fastRouteSkipped } : {}),
          ...runModel(bot, run.session),
          ...(usedMemoryIds.size ? { memoryIds: [...usedMemoryIds].slice(0, 200) } : {}),
          ...(replyCitations ? { replyCitations } : {}),
          ...planAtEnd(deps.db, run, result.calledTools),
          ...(deliveryRecord ? { delivery: deliveryRecord } : {}),
          ...(delivered?.overflow ? { attachmentOverflow: delivered.overflow } : {}),
          ...(groupExecution ? { groupExecution } : {}),
          stopReason: deps.redactor.redact(result.stopReason),
          ...(zeroToolPromise
            ? { executionObservation: { code: "promised_without_tools", toolCalls: 0 } }
            : {}),
          ...(run.routine ? { finalReply: deps.redactor.redact(finalReply) } : {}),
          ...(run.threadId && result.stopReason === "stop"
            ? {
                taskReply: deps.redactor
                  .redact(finalReply)
                  .slice(0, 100_000)
                  .replace(/[\uD800-\uDBFF]$/u, ""),
              }
            : {}),
        },
        truncated ? "output_limit" : undefined,
        result.stopReason === "stop" || result.stopReason === "toolUse",
      );
      runs.finish(
        run.runId,
        truncated ? "error" : "done",
        deps.redactor.redact(result.stopReason),
        truncated ? "output_limit" : undefined,
      );
      runSucceeded = !truncated;
      memory?.recordRunReceipt(run.botId, run.messageId);
      return truncated
        ? undefined
        : deps.local?.background.waitingRun(run.runId)
          ? undefined
          : deps.local?.collaboration?.completeRun?.(
              toolContext,
              deps.redactor.redact(result.finalText ?? replies.content),
              result.stopReason,
              result.calledTools,
            );
    });
    // Queue after recording the Bot's own writes so extraction can dedupe against them.
    if (memory && result.stopReason === "stop") {
      const sourceId = runs.get(run.runId)?.userMessageId;
      if (sourceId) memory.correction(conversationId, sourceId);
    }
    replies.publishUpdates(updates);
    deps.peer.emit("inbox.changed", {});
    completed?.();
    if (!run.executionTaskId && truncated)
      deps.peer.emit("chat.error", {
        ...route,
        runId: run.runId,
        messageId: run.messageId,
        code: "output_limit",
        message: "output_limit",
      });
    else if (!run.executionTaskId)
      deps.peer.emit("chat.done", {
        ...route,
        runId: run.runId,
        messageId: run.messageId,
        ...(usage === null ? {} : { usage }),
        stopReason: result.stopReason,
      });
    if (truncated) deps.logger.warn(`Chat output limit ${run.runId}`);
    else deps.logger.info(`Chat done ${run.runId}`);
  } catch (error) {
    if (run.parking) return;
    // The person's stop wins over a pause that was still being saved.
    if (run.approvalPause && runs.get(run.runId)?.stopReason !== "user_stopped") {
      abortRun(run, { code: "approval_paused" });
      replies.flush();
      const updates = transaction(deps.db, () => {
        replies.pause({ reason: "approval", summary: "" });
        const updates = replies.finish(
          "aborted",
          { stopReason: "approval_paused", ...runModel(bot, run.session) },
          undefined,
          false,
        );
        runs.finish(run.runId, "aborted", "approval_paused", null);
        return updates;
      });
      replies.publishUpdates(updates);
      deps.peer.emit("chat.done", {
        ...route,
        runId: run.runId,
        messageId: run.messageId,
        stopReason: "approval_paused",
        usage: updates.find((message) => message.id === run.messageId)?.usage ?? null,
      });
      return;
    }
    const cancelled = run.aborted || run.signal.aborted;
    const questionPause =
      questionEnded &&
      (!toolContext.todoRun?.paused?.appChoice ||
        (choices?.has(run.runId) && mapAgentError(error) === "repeated_operation"))
        ? toolContext.todoRun?.paused
        : undefined;
    if ((stalledCompaction || questionPause) && !cancelled) {
      replies.flush();
      let pause = questionPause;
      // A group step that stops here is told apart from one that simply did not finish, so its
      // card can say what did not fit and offer a narrower retry.
      let stopped: { observation: "compaction_no_progress"; reads?: string } | undefined;
      if (!pause) {
        abortRun(run, { code: "compaction_no_progress" });
        const reading = deps.redactor
          .redact((toolContext.compactionProgress?.reads ?? []).join(", "))
          .slice(0, 300);
        // File names, not absolute paths: the card has one line for them (PROGRESS.md, CODEMAP.md).
        const names = deps.redactor
          .redact(
            [
              ...new Set(
                (toolContext.compactionProgress?.reads ?? []).map(
                  (path) => path.split(/[\\/]/).at(-1) || path,
                ),
              ),
            ].join(", "),
          )
          .slice(0, 300);
        stopped = { observation: "compaction_no_progress", ...(names ? { reads: names } : {}) };
        pause = {
          reason: "blocked",
          summary:
            deps.language() === "zh"
              ? `已暂停：连续压缩 3 次，期间没有成功写文件或推进 TODO。正在读取：${reading || "文件与工具结果"}。请缩小任务或指定需要的片段。`
              : `Paused after 3 consecutive compactions without a successful file write or TODO progress. Reading: ${reading || "files and tool results"}. Narrow the task or select the needed excerpts.`,
        };
        if (toolContext.todoRun) toolContext.todoRun.paused = pause;
      } else
        deps.logger.info(
          JSON.stringify({
            module: "chat",
            event: "question_turn_ended",
            botId: run.botId,
            runId: run.runId,
            calls: toolContext.todoRun?.afterQuestionCalls ?? 0,
          }),
        );
      if (pause.appChoice) {
        const { wanted } = pause.appChoice;
        const sentence =
          deps.language() === "zh"
            ? `不确定「${wanted}」是哪个应用。请在电脑上的这个对话里选一个。`
            : `It is not clear which app "${wanted}" is. Please choose one in this chat on the computer.`;
        replies.event({ type: "replyStart" });
        replies.event({ type: "delta", text: sentence });
        replies.flush();
      }
      deps.local?.noteParentContinuation(toolContext);
      tools?.finish();
      const updates = transaction(deps.db, () => {
        replies.pause({ ...pause, ...stopped });
        const updates = replies.finish("done", {
          stopReason: "stop",
          ...runModel(bot, run.session),
        });
        runs.finish(run.runId, "done", "stop");
        return updates;
      });
      choiceSaved = !!pause.appChoice;
      replies.publishUpdates(updates);
      if (!run.executionTaskId)
        deps.peer.emit("chat.done", {
          ...route,
          runId: run.runId,
          messageId: run.messageId,
          stopReason: "stop",
        });
      return;
    }
    try {
      tools?.finish();
    } catch {
      deps.logger.error("Tool finalization failed");
    }
    const budgetReason = deps.local?.budgets.repo.get(
      run.budgetRootRunId ?? run.runId,
    )?.exhaustedReason;
    abortRun(run, {
      code:
        budgetReason === "repeated_operation"
          ? "repeated_operation"
          : budgetReason
            ? "budget_exhausted"
            : "error",
    });
    const actualError = mapAgentError(error);
    let code =
      !cancelled && actualError === "permission_denied"
        ? "permission_denied"
        : budgetReason === "repeated_operation"
          ? "repeated_operation"
          : budgetReason
            ? "budget_exhausted"
            : cancelled
              ? "aborted"
              : mapAgentError(error);
    const providerError =
      error instanceof AgentError && error.code === code && code !== "aborted" ? error : undefined;
    const status = providerError?.httpStatus;
    const detail = providerError?.providerDetail;
    // The run's own signal may be the reason it ended; delivery gets a short one of its own.
    const delivered = await deliverOutputs(
      replies.content,
      AbortSignal.any([
        ...(deps.local ? [deps.local.shutdown.signal] : []),
        AbortSignal.timeout(15_000),
      ]),
    );
    // Stopped while the files were still being delivered: it ends as stopped, not as failed.
    if (runs.get(run.runId)?.stopReason === "user_stopped") code = "aborted";
    replies.flush();
    const updates = transaction(deps.db, () => {
      const updates = replies.finish(
        code === "aborted" ? "aborted" : "error",
        {
          stopReason: code === "aborted" ? "aborted" : "error",
          ...runModel(bot, run.session),
          ...(delivered?.overflow ? { attachmentOverflow: delivered.overflow } : {}),
          ...(status || detail
            ? { providerFailure: { ...(status && { status }), ...(detail && { detail }) } }
            : {}),
          ...(providerError?.fastRoute ? { fastRouteFailed: true } : {}),
        },
        code,
      );
      runs.finish(
        run.runId,
        code === "aborted" ? "aborted" : "error",
        code === "aborted" ? "aborted" : "error",
        code,
      );
      return updates;
    });
    replies.publishUpdates(updates);
    if (!run.executionTaskId)
      deps.peer.emit("chat.error", {
        ...route,
        runId: run.runId,
        messageId: run.messageId,
        code,
        message: code,
      });
    deps.logger.warn(
      // The budget's own reason (which limit) — one run stopped at 220 tools / 128 requests,
      // under both default limits, and the log could not say why.
      `Chat ${run.runId} ${code}${status ? ` status=${status}` : ""}${budgetReason ? ` budget=${budgetReason}` : ""} model=${bot.modelProvider ?? "?"}/${bot.modelId ?? "?"}`,
    );
  } finally {
    if (!choiceSaved) choices?.close(run.runId);
    choices?.ended(run.runId);
    modelSlow.stop();
    recall.finish({ succeeded: runSucceeded });
    deps.local?.background.continuation.releaseProjection(run.runId);
    clearInterval(timer);
    replies.interruptAdditions();
    abortRun(run, run.stopCause ?? { code: "completed" });
    try {
      tools?.finish();
    } catch {
      deps.logger.error("Tool finalization failed");
    }
    if (run.session && run.signal.aborted) {
      const session = run.session;
      run.aborting ??= session.abort();
      // A rejected abort means either "the request already died" or "the SDK is stuck". Only the
      // session can tell those apart by reporting idle, and certifying idle from the session keeps a
      // failed network request from becoming the permanent "drain failed" isolation. A
      // session without that probe offers nothing to certify with, so the old behaviour stands: the
      // abort error propagates and the run stays isolated.
      const confirmDrain = async () => {
        try {
          await run.aborting;
        } catch (error) {
          if (!session.waitForIdle) throw error;
          await abortable(
            session.waitForIdle(),
            AbortSignal.timeout(DRAIN_CERTIFY_TIMEOUT_MS),
          ).catch(() => {
            // Unconfirmable idle must stay isolated: propagation is what marks the drain failed.
            deps.logger.warn(`SDK idle unconfirmed ${run.runId}`);
            throw new Error("session_drain_unconfirmed");
          });
        }
      };
      await confirmDrain();
    }
    try {
      if (run.session)
        await recordSessionTail(deps.db, deps.dataDir, deps.logger, {
          runId: run.runId,
          botId: run.botId,
          conversationId: run.conversationId,
          sessionFile: run.session.sessionFile,
        });
    } finally {
      try {
        run.session?.dispose();
      } catch {
        deps.logger.warn("Session disposal failed");
      }
      deps.finished(run);
      deps.local?.budgets.end(toolContext);
      void deps.local?.logs.prune(run.botId);
    }
  }
}

/**
 * Said once in the run state when the person was asked about an app before the run and did not
 * allow it: without it the model's first call would put the same card in front of them again.
 */
function declinedNote(declined: { app: string; answered: boolean }, language: "zh" | "en") {
  const app = JSON.stringify(declined.app);
  if (language === "zh")
    return declined.answered
      ? `开始前已经问过用户是否允许操作 ${app}，用户拒绝了。不要调用电脑工具操作它，也不要马上再请求一次；告诉用户不操作它的话你能做什么，或问他们想怎么做。`
      : `开始前已经问过用户是否允许操作 ${app}，用户没有回应。不要马上再请求一次；告诉用户这一步需要他们允许，或换个办法。`;
  return declined.answered
    ? `Before this run the person was asked to allow operating ${app} and said no. Do not call computer tools for it and do not ask again right away; tell them what you can do without it, or ask how they would like to go on.`
    : `Before this run the person was asked to allow operating ${app} and did not answer. Do not ask again right away; tell them this step needs their permission, or try another way.`;
}

/** The same for "switch to" an app whose window did not come to the front. */
function instantNotShownNote(
  step: { tool: string; input: Record<string, unknown> },
  result: string,
  language: "zh" | "en",
) {
  const call = `${step.tool} ${JSON.stringify(step.input)}`;
  return language === "zh"
    ? `用户这条消息已经由 Pi Bot 直接执行过（${call}），没有成功。结果：${result}\n不要马上再做同一步；简短如实告诉用户没有切换过去以及原因。`
    : `Pi Bot already carried out this message as one step (${call}) and it did not succeed. Result: ${result}\nDo not repeat the same step right away; tell the person briefly and truthfully that it did not come to the front, and why.`;
}

/** The same for a fixed command about the volume that did not work, or nobody knows whether. */
function instantFailedNote(
  step: { tool: string; input: Record<string, unknown> },
  result: string,
  language: "zh" | "en",
) {
  const call = `${step.tool} ${JSON.stringify(step.input)}`;
  return language === "zh"
    ? `用户这条消息已经由 Pi Bot 直接处理过（${call}）。结果：${result}\n不要马上再做同一步，也不要改用命令；简短如实告诉用户结果。`
    : `Pi Bot already took this message as one step (${call}). Result: ${result}\nDo not repeat the same step right away and do not use commands for it; tell the person the result briefly and truthfully.`;
}

/** One tool call in place of the model; without `said` the result itself is the answer. */
interface InstantCall {
  tool: string;
  input: Record<string, unknown>;
  said?: string;
  /** The answer when the person said something else before it was carried out. */
  overtaken?: string;
  /** The same when it was carried out and only not shown in front any more. */
  behind?: string;
  /** The answer when it went out and nobody knows whether it arrived. */
  unsure?: string;
  /** Once the step is over, refused or not: whether they said something else meanwhile. */
  done?(): boolean;
}

/** The same for a fixed command that Pi Bot carried out itself and that was not allowed. */
function instantRefusedNote(
  step: { tool: string; input: Record<string, unknown> },
  reason: string,
  language: "zh" | "en",
) {
  const call = `${step.tool} ${JSON.stringify(step.input)}`;
  return language === "zh"
    ? `用户这条消息已经由 Pi Bot 直接尝试执行过（${call}），没有获准，什么都没有做。原因：${reason}。不要马上再请求同一步，也不要用命令或别的工具绕过；简短告诉用户没有执行，并问他们想怎么做。`
    : `Pi Bot already tried this message as one step (${call}); it was not allowed and nothing was done. Reason: ${reason}. Do not ask for the same step again right away and do not get around it with commands or other tools; tell the person briefly that it was not done and ask how they would like to go on.`;
}
