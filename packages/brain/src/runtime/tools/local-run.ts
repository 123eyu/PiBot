import {
  automaticOutsidePatterns,
  OUTSIDE_SANDBOX_REASON,
  OUTSIDE_WRITE_REASON,
} from "@pibot/policy";
import { ImageContentSchema } from "@pibot/protocol-base";
import { checkedImage, imageMime } from "../../conversations/attachments/attachment-files.ts";
import { imageDimensions } from "../../conversations/attachments/image-dimensions.ts";
import { ToolTimer } from "../../core/tool-timing.ts";
import { PLAN_LINES, planStepOf } from "../computer/computer-tools.ts";
import { planArgumentStream } from "../computer/plan-stream.ts";
import type { ComputerUsePort } from "../computer/port.ts";
import { STUCK_AFTER_STOP_MS } from "../continuation/continuation-limits.ts";
import { observeProjectNotes } from "../notes/project-notes-observe.ts";
import { handoffTools } from "../queue/spoken-handoffs.ts";
import { observeDelivery } from "../review/delivery-observer.ts";
import { noteOpenedBrowser } from "./browser/chosen-browser.ts";
import { commandHandleEnvironment, validateCommandHandles } from "./browser/secret-handles.ts";
import { inUserBrowser, spokenBrowser } from "./browser/spoken-browser.ts";
import { noteDependency } from "./dependency-notices.ts";
import { groupPlanFailure } from "./group-plan-failure.ts";
import { approvalFolderChange } from "./local-run/approval-folder.ts";
import { commandPair } from "./local-run/calculation-output.ts";
import {
  activityStep,
  blockedStep,
  emitStep,
  failInputStep,
  runSyntheticStep,
} from "./local-run/local-run-activity.ts";
import {
  authorizeComputerStep,
  authorizeStep,
  consentCardStep,
  loginTitleStep,
} from "./local-run/local-run-authorization.ts";
import {
  allowPageStep,
  assertDispatchStep,
  executeStep,
  fallbackSearchStep,
  validSearchStep,
  writeLockRootsStep,
} from "./local-run/local-run-execution.ts";
import {
  type State,
  ToolAuthorizationError,
  WRITE_FILE_TOOLS,
} from "./local-run/local-run-shared.ts";
import { parallelToolCall, ToolBatch } from "./local-run/tool-batch.ts";
import { recordSandboxNotices } from "./sandbox-notices.ts";
export type LocalRunOperations = ReturnType<LocalRun["operationContext"]>;

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  LocalToolActivity,
  LocalToolCall,
  LocalToolDefinition,
  LocalToolPorts,
  LocalToolResult,
  ToolSetSnapshot,
} from "@pibot/agent";
import { mapAgentError } from "@pibot/agent";
import {
  ExecError,
  type ExecutionTarget,
  type RunCommandOptions,
  rememberableSystemService,
  type SandboxBlock,
  samePathSpelling,
} from "@pibot/execution";
import {
  containsPath,
  type Platform,
  type PolicyResult,
  soleInvokedProgram,
  TELEMETRY_DENY_HOSTS,
  USER_REFERENCED_REASON,
} from "@pibot/policy";
import {
  type AuditDetail,
  CAPABILITIES,
  type CapabilityId,
  officeRenderOutputPath,
  RpcError,
  type ToolStatus,
} from "@pibot/protocol-base";
import { BotsRepo, SettingsRepo, transaction } from "@pibot/storage";
import type {
  BrowserToolPort,
  PreparedToolView,
  ToolCallView,
  ToolRuntime,
} from "@pibot/tools/runtime";
import { RunWebCache } from "@pibot/tools/web";
import { extractAttachment } from "../../conversations/attachments/extract-attachment.ts";
import { redactAiConfig } from "../../core/ai-config-redaction.ts";
import { collaborationRefusal } from "../../core/assignment-refusal.ts";
import { auditText, auditToolFields } from "../../core/audit-fields.ts";
import { GroupToolError } from "../../core/collaboration-tool-error.ts";
import { externalRequest } from "../../core/external-request.ts";
import type { PreparedTool, ToolRunContext } from "../../core/local-types.ts";
import {
  isAcpCreationTool,
  mainAcpCreationTopic,
  mainDirectTopic,
} from "../../core/main-direct.ts";
import { commandAttachmentFiles } from "../../core/messenger-group.ts";
import { runPermissionScope, runPermissions } from "../../core/run-permissions.ts";
import { toolPermissionCategory } from "../../core/tool-category.ts";
import { auditYolo, runYolo } from "../../core/yolo.ts";
import type { SearchRecipient } from "../../integrations/search/search-service.ts";
import type { LocalService } from "../../local-service.ts";
import {
  FolderLockError,
  folderLockText,
  type WriteLockOwner,
} from "../../resources/workplaces/folder-write-lock.ts";
import { CheckReceipts, type CheckScope, type PendingCheck } from "../checks/check-receipts.ts";
import { isComputerTool } from "../computer/computer-grants-policy.ts";
import { visualComputerTools } from "../computer/computer-tools.ts";
import { runPostWriteHook } from "../hooks/bot-hooks.ts";
import { levelsOffered } from "../levels/device-levels.ts";
import { memoryProjectPath } from "../memory/project.ts";
import { canAskUser } from "../questions/user-question-tools.ts";
import { createBrowserToolPort } from "./browser/browser-adapter.ts";
import { onlyLooks } from "./browser/browser-dispatch.ts";
import { isBrowserTool, visualBrowserTools } from "./browser/browser-tools.ts";
import { speechStep } from "./browser/speech-step.ts";
import { removeStagedUploads, stageUploads } from "./browser/upload-staging.ts";
import {
  commandBrowserOpenGuidance,
  commandFailureGuidance,
  commandProcessGuidance,
  commandReadGuidance,
} from "./command-guidance.ts";
import { connectorCapabilityDefinition } from "./connectors/capability-adapter.ts";
import {
  connectionAliases,
  connectionCommandTools,
  translateConnectionCall,
} from "./connectors/connection-commands.ts";
import { connectorToolIndex } from "./connectors/connector-index.ts";
import { ConnectorSchemaError } from "./connectors/connector-schema.ts";
import { ConnectorToolError, connectorError } from "./connectors/connector-tools.ts";
import { desktopRequest } from "./desktop-request.ts";
import { hiddenFolderRule, mayConcernHiddenFolder } from "./hidden-folders.ts";
import { auditInput } from "./input-audit.ts";
import { ToolJournalError } from "./journal/journal.ts";
import {
  authorizationSnapshot,
  groupAuthorization,
  type PrepareOptions,
  prepareTool,
} from "./local-prepare.ts";
import { outsideSandboxPermit, SandboxBlockRegistry } from "./outside-sandbox.ts";
import { searchPathAuthorizer } from "./search-path-authorizer.ts";
import { runnerHidesTool, runnerLinkLost, targetSupportsTool } from "./target-tools.ts";
import { scopedToolCatalog } from "./tool-catalog.ts";
import { authorizationCheckText } from "./tool-error-text.ts";
import { ToolGroupHistory } from "./tool-group-history.ts";
import {
  blockedReason,
  commandDescription,
  isCollaboration,
  questionPendingFailure,
  toolSummary,
} from "./tools.ts";

const builtinToolCapabilities = new Map<string, CapabilityId>(
  CAPABILITIES.flatMap((capability) =>
    capability.builtinTools.map((tool) => [tool, capability.id] as const),
  ),
);

/** What else a stopped run has to close after a call was already waited for. */
const LEFT_CLEANUP_MS = 300;
/** Looking through a stopped run's changed files writes nothing; it cannot keep a folder longer. */
const CHANGES_WAIT_MS = 30_000;
/** The end of a finished run aborts its signal as well; only a stop may leave anything behind. */
const isStop = (signal: AbortSignal) =>
  signal.aborted && (signal.reason as { code?: unknown } | undefined)?.code !== "completed";
const LEFT_BEHIND =
  "这一步没有正常结束，已强制停止。它可能已经生效：先看一眼结果，不要自己重做 / This step did not end normally and was stopped by force. It may have taken effect: look at the result first and do not repeat it on your own";

export class LocalRun implements ToolRuntime {
  private backgroundPoll?: { id: string; value: string; count: number };
  observeBackground(id: string, _value: string) {
    const snapshot = this.local.background.toolOutput(this.context.botId, id, 20_000);
    const value = createHash("sha256")
      .update(JSON.stringify([snapshot.row.outputLines, snapshot.output]))
      .digest("hex");
    const previous = this.backgroundPoll;
    const count = previous?.id === id && previous.value === value ? previous.count + 1 : 1;
    this.backgroundPoll = { id, value, count };
    return count >= 3;
  }
  readonly ports: LocalToolPorts;
  private readonly groupHistory: ToolGroupHistory;
  readonly webFetchCache = new RunWebCache();
  private readonly capabilities: NonNullable<ToolRunContext["capabilities"]>;
  readonly checkReceipts = new CheckReceipts(
    { readCheckpoint: (...args) => this.target.readCheckpoint(...args) },
    (scope) => {
      const resources = this.local.background.resources();
      return (
        !this.closed &&
        !this.remote &&
        !this.context.signal.aborted &&
        this.local.autoCheck.active(this.context) &&
        this.context.runWorkplace?.cwd === scope.cwd &&
        authorizationSnapshot(this.local, this.context.botId, this.context) ===
          scope.authorization &&
        !resources.starting &&
        !resources.roots.some((root) =>
          scope.roots.some(
            (other) =>
              containsPath(root, other, this.local.deps.platform) ||
              containsPath(other, root, this.local.deps.platform),
          ),
        )
      );
    },
  );
  checkScope(): CheckScope | undefined {
    const workplace = this.context.runWorkplace;
    if (!workplace) return;
    return {
      cwd: workplace.cwd,
      roots: [
        workplace.cwd,
        ...workplace.boundary.roots.map((r) => r.canonicalPath).filter((r) => r !== workplace.cwd),
      ],
      authorization: authorizationSnapshot(this.local, this.context.botId, this.context),
    };
  }
  async reuseCheck(command: string, signal: AbortSignal) {
    const scope = this.checkScope();
    return scope ? this.checkReceipts.reuse(command, scope, signal) : undefined;
  }
  private readonly states = new Map<string, State>();
  private readonly batch = new ToolBatch();
  private readonly pendingSearches = new Set<string>();
  private readonly requestedAcpCreations = new Set<string>();
  private readonly deferredWebReads = new Map<string, string>();
  /** One read hint per run; a run is one conversation turn, not one tool call. */
  private readHintShown = false;
  private browserOpenHintShown = false;
  private processHintShown = false;
  private closed = false;
  /** Calls that had not come back when their stopped run ended; `acting`: past its approval. */
  private readonly left: { id: string; settled: Promise<void>; acting: boolean }[] = [];
  /** Calls that have not settled yet, whoever still waits for them. */
  private readonly underway = new Map<string, { settled: Promise<void>; acting: () => boolean }>();
  /**
   * After a stop a call has a moment to come back by itself. One that does not is left behind, so
   * that the chat goes on: its late answer is dropped, and `finish` keeps what it may still use.
   * Without a stop nothing is ever cut short.
   */
  private orLeftBehind<T>(
    call: LocalToolCall,
    work: Promise<T>,
    acting: () => boolean,
    instead: () => T,
  ): Promise<T> {
    const { signal } = this.context;
    const settled = work.then(
      () => {},
      () => {},
    );
    const entry = { settled, acting };
    this.underway.set(call.id, entry);
    void settled.then(() => {
      if (this.underway.get(call.id) === entry) this.underway.delete(call.id);
    });
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const leave = () => {
        // A parked run comes back under the same id, so its calls have to end first; parking that
        // fails leaves an ordinary stop behind.
        if (this.context.isParking?.()) {
          timer = setTimeout(leave, STUCK_AFTER_STOP_MS);
          return;
        }
        // Once it answered, only looks at the result are left; those keep no folder.
        const answered = !!this.states.get(call.id)?.result;
        this.left.push({ id: call.id, settled, acting: acting() && !answered });
        this.local.deps.logger.error(
          JSON.stringify({
            module: "tool-gate",
            event: "tool_left_behind",
            botId: this.context.botId,
            runId: this.context.runId,
            tool: call.tool,
          }),
        );
        try {
          resolve(instead());
        } catch (error) {
          reject(error);
        }
      };
      const stopped = () => {
        if (isStop(signal)) timer = setTimeout(leave, STUCK_AFTER_STOP_MS);
      };
      const back = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stopped);
      };
      if (signal.aborted) stopped();
      else signal.addEventListener("abort", stopped, { once: true });
      work.then(
        (value) => {
          back();
          resolve(value);
        },
        (error) => {
          back();
          reject(error);
        },
      );
    });
  }
  /** What a call left behind answers: it may have done its work, and nobody could see it. */
  private leftResult(call: LocalToolCall): LocalToolResult {
    const state = this.state(call);
    // It had already answered; only what follows the step hangs.
    if (state.result) return state.result;
    state.leftBehind = true;
    state.result = { text: LEFT_BEHIND, isError: true };
    return state.result;
  }
  folderChange(prepared: PreparedTool, committed: () => void) {
    return approvalFolderChange(
      this.local,
      this.context,
      prepared,
      () => {
        if (this.closed || !this.batch.isIdle()) throw new RpcError(-32011, "topic_workplace_busy");
      },
      () => {
        this.clearCommandChecks();
        committed();
      },
    );
  }
  private modelInput?: readonly string[];
  private discovery?: ToolSetSnapshot["discovery"];
  private readonly lockOwner: WriteLockOwner;
  private browserTools?: BrowserToolPort;
  /** This run handed a page chat attachments under their own names (removed when it finishes). */
  private uploadsStaged = false;
  /** Per tool call: a clock of its own that stops while one of its cards waits (browser_run). */
  private readonly approvalClocks = new Map<string, <T>(work: () => Promise<T>) => Promise<T>>();
  constructor(
    readonly local: LocalService,
    readonly context: ToolRunContext,
    private readonly connectionCommand?: import("@pibot/protocol-base").ConnectorCommand,
  ) {
    context.toolTiming = (id) => this.timing(id);
    context.sandboxBlocks ??= new SandboxBlockRegistry();
    this.capabilities =
      context.capabilities ??
      local.capabilities.resolve({
        botId: context.botId,
        ...(context.groupId ? { groupId: context.groupId } : {}),
      });
    const commandTools = connectionCommand
      ? connectionCommandTools(local, connectionCommand, {
          botId: context.botId,
          groupId: context.groupId,
          readOnly: local.execution.mode(context) === "plan",
          signal: context.signal,
          selections: this.capabilities,
        })
      : [];
    const aliases = connectionAliases(local, commandTools);
    const directCapabilities = new Set(commandTools.flatMap((tool) => tool.capabilityTool ?? []));
    // Answered once per call: its gate and its execution must see the same input.
    const browserCalls = new Map<string, "spoken" | "typed" | "service">();
    // Keep the model-only name outside the gate. Policy, drafts, receipts and dispatch all
    // see the same connector_call shape as a call made after ordinary discovery.
    const translate = (call: LocalToolCall) => {
      // Apply the common delivery limits before policy/approval as well as at execution.
      const shared = context.spokenRouting?.shared;
      if (
        shared &&
        call.tool === "send_to_bot" &&
        typeof call.input.task === "string" &&
        call.input.task.trim() &&
        !call.input.task.endsWith(shared)
      ) {
        return { ...call, input: { ...call.input, task: `${call.input.task}\n${shared}` } };
      }
      const alias = aliases.get(call.tool);
      if (alias) return translateConnectionCall(call, alias.tool);
      if (call.tool !== "browser_open" && call.tool !== "browser_run") return call;
      let kind = browserCalls.get(call.id);
      if (kind === undefined) {
        const offered = this.ports.definitions.find((tool) => tool.name === call.tool);
        // A connected service that stands in for the browser gets the model's own arguments.
        kind = offered?.capabilityImplementation
          ? "service"
          : spokenBrowser(local, context)
            ? "spoken"
            : "typed";
        browserCalls.set(call.id, kind);
      }
      return kind === "service" ? call : inUserBrowser(call, kind === "typed");
    };
    local.changes.turn.begin(context);
    this.lockOwner = { runId: context.runId, botId: context.botId, lease: randomUUID() };
    let mainDirectAnswer: boolean | undefined;
    const mainDirect = () => (mainDirectAnswer ??= mainDirectTopic(local, context));
    let mainAcpAnswer: boolean | undefined;
    const mainAcpCreation = () => (mainAcpAnswer ??= mainAcpCreationTopic(local, context));
    const guest = externalRequest(local, context);
    const memoryReadAvailable =
      !context.authorizedPerson &&
      local.memoryReadAvailable(
        context.botId,
        runPermissionScope(local, context),
        memoryProjectPath(context),
        context.signal,
      );
    const definitions = local.toolDefinitions.filter(
      (tool) =>
        // Messaging-app contacts: group-scoped memory reads only, inside a linked group.
        (!guest ||
          (tool.name !== "personal_todo" &&
            tool.name !== "delegate_to_agent" &&
            (!tool.name.startsWith("memory_") ||
              (!!context.groupId &&
                (tool.name === "memory_get" || tool.name === "memory_search"))))) &&
        // Non-owner origins (webhooks): no memory, message history or collaboration at all.
        (!context.authorizedPerson ||
          (!tool.name.startsWith("memory_") &&
            tool.name !== "read_messages" &&
            !isCollaboration(tool.name))) &&
        (memoryReadAvailable || (tool.name !== "memory_search" && tool.name !== "memory_get")) &&
        (!context.executionTaskId ||
          (tool.name !== "read_messages" && !isCollaboration(tool.name))) &&
        (!isCollaboration(tool.name) || (!!context.groupId && !!local.collaboration)) &&
        (!runPermissionScope(local, context) || tool.name !== "skill_propose") &&
        // A capability's run bookkeeping (routine_flag_attention) exists only inside such a run.
        (!local.deps.capabilityTools.specs[tool.name]?.unattendedOnly || !!context.routineRunId) &&
        // ACP offers the two creation tools only; policy still checks each individual action.
        (!local.deps.capabilityTools.specs[tool.name]?.mainBotOnly ||
          mainDirect() ||
          (isAcpCreationTool(tool.name) && mainAcpCreation())) &&
        (tool.name !== "delegate_to_agent" || !mainDirect()) &&
        (!context.executionDevice?.target.startsWith("runner:") ||
          local.deps.capabilityTools.specs[tool.name]?.policy.category !== "settings_change") &&
        (!local.deps.capabilityTools.specs[tool.name]?.roleIds ||
          local.deps.capabilityTools.specs[tool.name]?.roleIds?.includes(
            new BotsRepo(local.deps.db).get(context.botId)?.role?.id ?? "",
          )),
    );
    const run = this;
    const groupHistory = new ToolGroupHistory(local, context);
    this.groupHistory = groupHistory;
    this.ports = {
      signal: context.signal,
      get initialToolGroups() {
        return groupHistory.initial();
      },
      get initialToolGroupsAlways() {
        return groupHistory.always();
      },
      activeToolGroups: (groups) => groupHistory.setActive(groups),
      // Read when the session registers tools, after useModel() saw the model.
      get definitions() {
        if (context.preflightNoTools || context.textOnly) return [];
        const offered = run.offered(definitions);
        if (context.spokenTargets || context.spokenRouting)
          return offered
            .filter((tool) => handoffTools.has(tool.name))
            .map((tool) => ({ ...tool, loadGroup: undefined }));
        if (context.choiceOnly)
          return offered.filter((tool) => context.choiceOnly === "ask" && tool.name === "ask_user");
        const catalog = scopedToolCatalog(offered, local.deps.capabilityTools);
        const raw = offered.some((tool) => tool.name === "connector_call")
          ? [...aliases.values()].filter(
              ({ tool }) => tool.readOnly || local.execution.mode(context) !== "plan",
            )
          : [];
        const commandId = connectionCommand?.id;
        const index = connectorToolIndex(local, context, offered);
        run.discovery = index?.snapshot;
        return [
          ...catalog.map((tool) =>
            directCapabilities.has(tool.name) &&
            tool.capabilityImplementation?.connectorId === commandId
              ? { ...tool, loadGroup: undefined }
              : tool.name === "tool_discover" && index
                ? { ...tool, description: `${tool.description}\n${index.text}` }
                : tool,
          ),
          ...raw.map(({ definition }) => definition),
        ];
      },
      get capabilityDefinitions() {
        return run.ports.definitions.filter((tool) => !!tool.capabilityImplementation);
      },
      discoverySnapshot: () => run.discovery,
      permissionsSnapshot: () => {
        const settings = local.tasks.settings(context, runPermissions(local, context));
        const scopeId = runPermissionScope(local, context);
        const digest = (value: unknown) =>
          createHash("sha256").update(JSON.stringify(value)).digest("hex");
        return {
          version: digest(authorizationSnapshot(local, context.botId, context)),
          scope: scopeId ? "group" : "bot",
          scopeId: scopeId ?? context.botId,
          mode: local.execution.mode(context),
          levels: { ...settings.levels },
          yolo: runYolo(local, context),
          grantsVersion: digest(local.grants(context.botId, context)),
          workplaceVersion: digest(context.runWorkplace ?? context.topicWorkplace ?? null),
        };
      },
      callBroken: (id) => this.callBroken(id),
      authorize: async (requested, signal) => {
        if (context.textOnly)
          return { allow: false, reason: "仅在对话中回答。 / Text reply only." };
        if ((context.spokenTargets || context.spokenRouting) && !handoffTools.has(requested.tool))
          return {
            allow: false,
            reason: "请按原顺序派发任务。 / Use send_to_bot for the ordered assignments.",
          };
        if (context.choiceOnly && (context.choiceOnly !== "ask" || requested.tool !== "ask_user"))
          return {
            allow: false,
            reason: "本轮只处理选项，不执行操作。 / Choice only. No actions allowed.",
          };
        if (context.todoRun?.paused?.appChoice)
          return { allow: false, reason: questionPendingFailure().text };
        const call = translate(requested);
        const state = this.state(call);
        // Nothing of it runs any more: `execute` only tells what its steps did.
        if (this.brokenPlans.has(call.id)) {
          state.replyBroken = true;
          return { allow: true };
        }
        try {
          if (
            call.tool === "web_fetch" &&
            this.pendingSearches.size &&
            !this.states.get(call.id)?.synthetic
          ) {
            // pi prepares the entire batch before executing: waiting here would deadlock search.
            signal.throwIfAborted();
            if (this.closed) return { allow: false, reason: "Stopped / 已停止" };
            // Even the staging ticket sees policy; only the user question waits for execution.
            const preflight = await this.prepare(call, signal);
            if (preflight.result.decision === "deny") {
              this.state(call).auditFacts = {
                ...auditToolFields(
                  call,
                  local.deps.redactor,
                  preflight.result,
                  local.deps.capabilityTools,
                ),
                reasonCode: preflight.result.reason,
              };
              return { allow: false, reason: blockedReason(preflight.result.reason) };
            }
            signal.throwIfAborted();
            if (this.closed) return { allow: false, reason: "Stopped / 已停止" };
            this.deferredWebReads.set(call.id, JSON.stringify([call.tool, call.input]));
            this.batch.reserve(call.id, false);
            return { allow: true };
          }
          if (context.executionClock) local.budgets.beforeTool(context, call);
          if (call.tool === "web_search") this.pendingSearches.add(call.id);
          const decision = await local.approvals.serial(
            context.runId,
            signal,
            () => this.authorize(call, signal),
            this.timing(call.id),
          );
          const state = this.states.get(call.id);
          if (decision.allow && state?.prepared && !state.synthetic) {
            state.batchParallel = parallelToolCall(state.prepared, this.platform);
            this.batch.reserve(call.id, state.batchParallel);
          }
          if (!decision.allow) this.pendingSearches.delete(call.id);
          return decision;
        } catch (error) {
          this.pendingSearches.delete(call.id);
          const planFailure = groupPlanFailure(local, context, call, error);
          if (planFailure) {
            this.state(call).result = planFailure;
            this.blocked(call, planFailure.text);
            return { allow: false, reason: planFailure.text };
          }
          signal.throwIfAborted();
          if (error instanceof ExecError)
            return {
              allow: false,
              reason: this.refuseExecutionCheck(call, error),
            };
          // Both callers (the SDK gate and runSyntheticStep) log the throw once through logError;
          // a second line here would double-count and could carry message text.
          if (!(error instanceof ConnectorToolError || error instanceof ConnectorSchemaError))
            throw error;
          const result = connectorError(error.code);
          const state = this.state(call);
          state.result = result;
          state.auditFacts = {
            ...auditToolFields(call, local.deps.redactor, undefined, local.deps.capabilityTools),
            reasonCode: error.code,
          };
          this.blocked(call, result.text);
          return { allow: false, reason: result.text };
        }
      },
      blocked: (call, reason, failed) => {
        this.endPlanStreams(call.id);
        this.blocked(translate(call), reason, failed);
      },
      execute: async (requested, signal, output) => {
        const call = translate(requested);
        const broken = this.brokenPlans.get(call.id);
        if (broken) {
          this.brokenPlans.delete(call.id);
          broken.told();
          const result = { text: broken.text, isError: true };
          this.state(call).result = result;
          return result;
        }
        // From here the computer capability answers for it (`execute` returns the plan's report).
        this.planStreams.delete(call.id);
        try {
          const result = await this.execute(call, signal, output);
          groupHistory.remember(call, result, this.ports.definitions);
          return result;
        } catch (error) {
          const planFailure = groupPlanFailure(local, context, call, error);
          if (planFailure) {
            this.state(call).result = planFailure;
            this.blocked(call, planFailure.text);
            return planFailure;
          }
          if (error instanceof ConnectorToolError || error instanceof ConnectorSchemaError) {
            const result = connectorError(
              error.code,
              error instanceof ConnectorToolError ? error.serviceMessage : undefined,
              error instanceof ConnectorToolError ? error.blockedNetworkMessage : undefined,
            );
            const state = this.state(call);
            state.result = result;
            state.auditFacts = {
              ...auditToolFields(call, local.deps.redactor, undefined, local.deps.capabilityTools),
              reasonCode: error.code,
            };
            // The audited reason stays the fixed text; service wording only reaches the model.
            this.blocked(call, connectorError(error.code).text);
            return result;
          }
          const assignment = collaborationRefusal(call.tool, error);
          // F5: a link that dropped before dispatch is a connection failure, not a policy one.
          const lost = signal.aborted ? undefined : runnerLinkLost(error);
          if (lost)
            this.state(call).auditFacts = { ...this.state(call).auditFacts, reasonCode: lost.code };
          const text = signal.aborted
            ? "已停止 / Stopped"
            : lost
              ? lost.text
              : assignment
                ? assignment
                : error instanceof ToolAuthorizationError
                  ? "工具未获授权 / Tool was not authorized"
                  : error instanceof GroupToolError
                    ? local.deps.redactor.redact(error.message)
                    : error instanceof FolderLockError
                      ? folderLockText(error)
                      : error instanceof ToolJournalError
                        ? "执行登记失败，工具未执行，请稍后重试 / Could not record the execution, so the tool did not run; retry later"
                        : "无法安全执行工具，请检查权限和工作位置 / Could not safely execute the tool; check permissions and workplaces";
          this.local.deps.logger.warn(
            `Tool execution failed bot=${context.botId} run=${context.runId}`,
          );
          this.blocked(call, text);
          return { text, isError: true };
        }
      },
      activity: (event) => {
        const alias = aliases.get(event.tool);
        this.activity(
          alias
            ? {
                ...event,
                ...translateConnectionCall(
                  { id: event.id, tool: event.tool, input: event.input },
                  alias.tool,
                ),
              }
            : event,
        );
      },
      assistantReply: (text) => {
        if (!this.closed && !context.signal.aborted && context.groupId)
          context.assistantReply = local.deps.redactor
            .redact(text)
            .slice(0, 100_000)
            .replace(/[\uD800-\uDBFF]$/u, "");
      },
      errorText: (id) =>
        this.states.get(id)?.result?.text ??
        this.states.get(id)?.failureReason ??
        "未知工具、参数无效或工具执行失败 / Unknown tool, invalid arguments, or tool execution failed",
      redact: (text) => local.deps.redactor.redact(text),
      logError: (entry) =>
        local.deps.logger.error(
          JSON.stringify({
            module: "tool-gate",
            botId: context.botId,
            runId: context.runId,
            ...entry,
          }),
        ),
    };
    const { authorize, execute } = this.ports;
    this.ports.authorize = (requested, signal) => {
      // A computer plan already acts while it is being written.
      const acting = () => this.planStreams.has(requested.id);
      return this.orLeftBehind(requested, authorize(requested, signal), acting, () => {
        if (acting()) this.leftResult(translate(requested));
        return { allow: false, reason: "已停止 / Stopped" };
      });
    };
    this.ports.execute = (requested, signal, output) =>
      this.orLeftBehind(
        requested,
        execute(requested, signal, (text) => {
          if (!this.closed) output?.(text);
        }),
        () => true,
        () => this.leftResult(translate(requested)),
      );
  }
  /**
   * Computer / browser tools only where the host provides them, and screenshot tools only
   * for models that accept images (unknown model = no images). Image Bots never reach here.
   */
  private offered(definitions: LocalToolDefinition[]) {
    const host = this.local.deps.host;
    const images = this.modelInput?.includes("image") === true;
    // Proposing check commands only exists for Bots with the automatic check on.
    const checks = this.local.autoCheck.active(this.context);
    const levels = this.local.tasks.settings(
      this.context,
      runPermissions(this.local, this.context),
    ).levels;
    // Only the brain's own target is known before a tool runs; a runner target may still be
    // offline here, and resolving it would fail the whole turn instead of one call.
    const location = this.context.runWorkplace?.boundary.location;
    const ownTarget =
      !location ||
      location.target === "local" ||
      location.target === this.local.deps.executionLocation?.target
        ? this.local.target
        : undefined;
    const selected = definitions.flatMap((tool) => {
      if (tool.name === "run_command" && ownTarget) {
        const platform = this.local.deps.platform;
        tool = {
          ...tool,
          description: commandDescription(
            platform,
            platform === "win32" && this.local.wslIsolation?.isActiveSync() === true,
          ),
        };
      }
      const capability = builtinToolCapabilities.get(tool.name);
      if (!capability) return [tool];
      const implementation = this.capabilities.get(capability);
      if (implementation === "builtin") return [tool];
      if (!implementation?.startsWith("connector:")) return [];
      const adapted = connectorCapabilityDefinition(this.local, this.context, tool, capability);
      return adapted ? [adapted] : [];
    });
    const executionAllows = this.local.execution.catalogAvailability(this.context);
    const knowledge = this.local.knowledgeSources(this.context.botId, this.context.groupId);
    return selected.filter((tool) => {
      const knowledgeWrite =
        this.local.deps.capabilityTools.specs[tool.name]?.group === "knowledge" &&
        tool.name !== "knowledge_read" &&
        tool.name !== "knowledge_search";
      if (knowledgeWrite && !knowledge.some((source) => source.writable)) return false;
      if (this.local.endpoints && !this.local.endpoints.allows(tool.name, this.context))
        return false;
      if (
        tool.name === "write_stdin" &&
        (this.context.routineSource || this.context.executionTaskId)
      )
        return false;
      if (
        tool.name === "declare_needs" &&
        (this.context.routineRunId ||
          this.context.routineSource ||
          this.context.executionTaskId ||
          externalRequest(this.local, this.context) ||
          location?.target.startsWith("runner:"))
      )
        return false;
      if (tool.name === "skill_propose" && !this.local.skills) return false;
      // A runner target is unresolved here, so filter by the workplace's location instead of
      // target capabilities. The location is fixed per session, so the catalog stays stable.
      if (location?.target.startsWith("runner:") && runnerHidesTool(tool.name)) return false;
      if (ownTarget && !targetSupportsTool(ownTarget, tool.name)) return false;
      // A server/CLI brain has no screen to show a folder on.
      if (tool.name === "reveal_in_folder" && !host.revealPath) return false;
      if (tool.name === "device_levels" && !levelsOffered(this.local, this.context)) return false;
      // Headless hosts without a Trash port cannot move files to the system Trash.
      if (tool.name === "trash_file" && !host.trashPath) return false;
      const category = toolPermissionCategory(tool.name, this.local.deps.capabilityTools);
      if (["ask_user", "personal_todo"].includes(tool.name) && !canAskUser(this.context))
        return false;
      return (
        (knowledgeWrite ||
          !category ||
          levels[category] !== "never" ||
          (["read_file", "list_dir"].includes(tool.name) && levels.read_ai_config !== "never")) &&
        this.local.reviews.allowsTool(this.context, tool.name) &&
        executionAllows(tool.name) &&
        (tool.name !== "check_command_propose" || checks) &&
        // A capability tool that answers with an image (phone_media_get) needs image input too.
        (images || !this.local.deps.capabilityTools.specs[tool.name]?.imageInput) &&
        (!isComputerTool(tool.name) ||
          (!!this.local.computerUse &&
            !!(location?.target.startsWith("runner:")
              ? this.local.executionTargets.get(location.target)?.target.computer
              : host.computer) &&
            (images || !visualComputerTools.includes(tool.name)))) &&
        (!isBrowserTool(tool.name) ||
          (tool.capabilityImplementation
            ? images || !visualBrowserTools.includes(tool.name)
            : !!host.browser && (images || !visualBrowserTools.includes(tool.name)))) &&
        (tool.name !== "browser_login" || (!!host.browser && !!host.credentials)) &&
        // A script drives the same browser as the single tools, so it needs that browser too.
        (tool.name !== "browser_run" || !!host.browser)
      );
    });
  }
  /** The run's model reads images; a script's final screenshot is a snapshot otherwise. */
  acceptsImages() {
    return this.modelInput?.includes("image") === true;
  }
  connectionInstruction(): string | undefined {
    const command = this.connectionCommand;
    if (!command) return;
    const visible = this.ports.definitions.some(
      (tool) =>
        tool.id?.startsWith(`mcp:${command.id}:`) ||
        (!tool.loadGroup && tool.capabilityImplementation?.connectorId === command.id),
    );
    if (!visible) return;
    const name = JSON.stringify(command.name);
    return this.context.language === "zh"
      ? `用户指定使用 ${name}。直接使用本轮提供的工具。`
      : `The user selected ${name}. Use the tools already provided for this turn.`;
  }
  /** Plans being written by the model right now, by tool call id (`plan-stream.ts`). */
  private readonly planStreams = new Map<
    string,
    {
      push(delta: string): void;
      sink?: ReturnType<NonNullable<ComputerUsePort["planStream"]>>;
      held: boolean;
      /** The steps handed over, and the app and window they belong to. */
      head?: { app: string; window?: string };
      steps: Record<string, unknown>[];
    }
  >();
  /** Calls whose reply broke off while they were written; whatever still arrives is not read. */
  private readonly brokenCalls = new Set<string>();
  /** What the steps of such a call did, until the call is answered with it. */
  private readonly brokenPlans = new Map<string, { text: string; told(): void }>();
  /** See LocalToolPorts.callBroken. */
  private async callBroken(id: string): Promise<Record<string, unknown> | undefined> {
    this.brokenCalls.add(id);
    const entry = this.planStreams.get(id);
    this.planStreams.delete(id);
    const done = await entry?.sink?.broken();
    if (!done || !entry?.head) return undefined;
    this.brokenPlans.set(id, done);
    return { ...entry.head, action: "batch", actions: entry.steps };
  }
  /**
   * The model's ui_action arguments as they arrive. A plan's complete steps are handed to the
   * computer capability, which runs each through the ordinary per-step gate; nothing here decides
   * that a step may run. The finished call still passes this run's whole gate before its last
   * acting step and before anything outward.
   */
  toolArguments(event: { id: string; start?: boolean; delta?: string; turn?: true; end?: true }) {
    if (event.turn) {
      // Everything of the reply before has been read by now.
      this.brokenCalls.clear();
      return this.endPlanStreams();
    }
    // A call that ran is no longer in the list; what is left was refused before it got there.
    if (event.end) return this.endPlanStreams(event.id);
    if (this.context.todoRun?.paused?.appChoice || this.brokenCalls.has(event.id)) return;
    if (event.start !== undefined) {
      const entry = { push: (_: string) => {}, held: !event.start, steps: [] } as NonNullable<
        ReturnType<typeof this.planStreams.get>
      >;
      const reader = planArgumentStream((read) => {
        if (entry.held) return;
        if (read.kind === "hold") {
          entry.held = true;
          return;
        }
        const step = planStepOf(read.head, read.step);
        // The same refusals the finished call meets before any card or policy question.
        const open =
          step &&
          !this.closed &&
          !this.context.signal.aborted &&
          this.ports.definitions.some((tool) => tool.name === "ui_action") &&
          this.local.execution.allows(this.context, "ui_action") &&
          !this.local.approvals.deniedOnResume(this.context, {
            id: event.id,
            tool: "ui_action",
            input: {},
          });
        if (!open) {
          entry.held = true;
          return;
        }
        entry.sink ??= this.local.computerUse?.planStream?.(
          { context: this.context, approveFile: async () => undefined },
          {
            call: { id: event.id, tool: "ui_action", input: {} },
            cwd: this.context.runWorkplace?.cwd ?? "",
          },
          read.head,
        );
        if (entry.sink) {
          entry.head ??= read.head;
          entry.steps.push(step as Record<string, unknown>);
          entry.sink.step(step);
        } else entry.held = true;
      }, PLAN_LINES);
      entry.push = reader.push;
      this.planStreams.get(event.id)?.sink?.fail();
      this.planStreams.set(event.id, entry);
      return;
    }
    if (event.delta) this.planStreams.get(event.id)?.push(event.delta);
  }
  /** Plans whose call never ran (refused, invalid, the reply broke off): they end where they are. */
  private endPlanStreams(id?: string) {
    for (const [key, entry] of this.planStreams) {
      if (id !== undefined && key !== id) continue;
      entry.sink?.fail();
      this.planStreams.delete(key);
    }
  }
  toolGroups() {
    return this.groupHistory.snapshot(this.ports.definitions);
  }
  /**
   * Said once in the run state when the computer tools were loaded up front: the discovery list
   * names every group and invites repeated loads, so a model holding the tools still called
   * tool_discover for them in 1 of 4 replays of the trial's first turn (another asked the user
   * instead of acting). The note sits in the per-run state, after the cached prompt prefix.
   */
  preloadedToolsInstruction() {
    if (!this.toolGroups().active.includes("computer")) return undefined;
    const zh = this.context.language === "zh";
    const said: string[] = [];
    if (this.groupHistory.computerPreloaded)
      said.push(
        zh
          ? "电脑工具（computer 组）这次已经加载，在工具列表里可以直接用，不必再 tool_discover。"
          : "The computer tools (group computer) are already loaded for this run and in your tool list; no tool_discover is needed for them.",
      );
    // A model that worked out the same result as a command asked for that instead, and the person
    // got a card for something they had not asked for. Only where an app is plainly the place: said
    // about a file task ("the notes in meeting.md") it would keep the model from the right tools.
    if (desktopRequest(this.context.memoryQuery) === "strong")
      said.push(
        zh
          ? "用户这次要的是在应用里操作：改动用电脑工具在应用里做，不用命令或文件工具代替。"
          : "The person asked for this to be done in an app: make the changes there with the computer tools, not with commands or file tools instead.",
      );
    return said.length ? said.join(zh ? "" : " ") : undefined;
  }
  modelToolCalls() {
    return [...this.states.values()].filter((state) => !state.synthetic).length;
  }
  /**
   * Did a real file write succeed in this run? A refused, failed or automatic-check call
   * does not count, and neither does a planned-but-ungated write, so the reply check only skips a
   * reminder when a deliverable already exists on disk.
   */
  successfulFileWrites() {
    for (const state of this.states.values())
      if (
        state.result &&
        !state.result.isError &&
        (WRITE_FILE_TOOLS.has(state.call.tool) ||
          officeRenderOutputPath(state.call.tool, state.call.input) !== undefined)
      )
        return true;
    return false;
  }
  /** Only pass a bare pair of numbers from a single successful foreground command.
   * Never read command logs or include command text in a dispatch receipt. */
  calculationPair() {
    return commandPair(this.states.values());
  }
  /** A delivery claim is satisfied only by a successful send_file result, never by model prose. */
  successfulFileSends() {
    // These are the only current kernel tools whose successful result creates/reuses an
    // attachment visible to the user. Browser/computer screenshots are model observations.
    const USER_DELIVERY_TOOLS = new Set(["send_file", "image_result"]);
    for (const state of this.states.values())
      if (USER_DELIVERY_TOOLS.has(state.call.tool) && state.result && !state.result.isError)
        return true;
    return false;
  }
  hasShownImageResult() {
    for (const state of this.states.values())
      if (state.result && !state.result.isError && (state.result.images?.length ?? 0) > 0)
        return true;
    return false;
  }
  /** Called with the session's model before tools are registered. */
  useModel(input: readonly string[], maxTokens?: number) {
    this.modelInput = input;
    this.context.modelAcceptsImages = input.includes("image");
    this.context.modelMaxTokens = maxTokens;
  }
  private computerAppName(appId: string): string | undefined {
    const apps = this.local.computerGrants.grantedApps?.(this.context.runId);
    if (!apps?.length) return undefined;
    const lower = appId.toLowerCase();
    return apps.find((item) => item.id.toLowerCase() === lower)?.name;
  }
  private state(call: LocalToolCall): State {
    // Unknown names are untrusted model text, not safe diagnostic metadata.
    if (!this.local.toolDefinitions.some((tool) => tool.name === call.tool))
      call = { ...call, tool: "unknown_tool" };
    const summary = toolSummary(
      call,
      this.local.deps.redactor,
      this.local.deps.capabilityTools,
      (id) => this.computerAppName(id),
    );
    let state = this.states.get(call.id);
    if (!state) {
      const record = this.local.tools.create({
        messageId: this.context.messageId,
        toolCallId: call.id,
        tool: call.tool,
        summary,
        status: "pending",
      });
      state = {
        call,
        timing: new ToolTimer(call.tool === "web_fetch" || call.tool === "web_search"),
        recordId: record.id,
        messageId: this.context.messageId,
        unisolatedApproved: false,
        startSeen: false,
        started: false,
        finished: false,
        onceDomains: new Set(),
        onceUrls: new Set(),
      };
      this.states.set(call.id, state);
    } else {
      state.call = call;
      this.local.tools.update(state.recordId, { summary });
    }
    return state;
  }
  timing(callId: string) {
    return this.states.get(callId)?.timing;
  }
  async prepare(
    call: LocalToolCall,
    signal: AbortSignal,
    recipient?: SearchRecipient,
    options?: PrepareOptions,
  ): Promise<PreparedTool> {
    const prepared = await prepareTool(this.local, this.context, call, signal, recipient, options);
    if (this.remote) void this.target;
    return prepared;
  }
  private authorize(
    call: LocalToolCall,
    signal: AbortSignal,
    confirmation = false,
    recipient = call.tool === "web_search" ? this.local.deps.search?.recipient() : undefined,
  ): Promise<{ allow: boolean; reason?: string }> {
    return this.state(call).timing.measure("policy", () =>
      authorizeStep.call(this.operationContext(), call, signal, confirmation, recipient),
    );
  }
  /** First-login card title with the Bot's (redacted) display name. */
  private consentCard(prepared: PreparedTool) {
    return consentCardStep.call(this.operationContext(), prepared);
  }
  private loginTitle(login: NonNullable<PreparedTool["login"]>, language: "zh" | "en") {
    return loginTitleStep.call(this.operationContext(), login, language);
  }
  /**
   * Operating the computer is decided by the computer gate (grant, card, always-list,
   * routine preauth, blocklist); the ordinary prepare only records what `execute` re-checks.
   */
  private authorizeComputer(
    state: State,
    call: LocalToolCall,
    signal: AbortSignal,
  ): Promise<{ allow: boolean; reason?: string }> {
    return authorizeComputerStep.call(this.operationContext(), state, call, signal);
  }
  validSearch(prepared: PreparedTool) {
    return validSearchStep.call(this.operationContext(), prepared);
  }
  fallbackSearch(prepared: PreparedTool, signal: AbortSignal): Promise<PreparedTool | string> {
    return fallbackSearchStep.call(this.operationContext(), prepared, signal);
  }
  private execute(
    call: LocalToolCall,
    signal: AbortSignal,
    output: (text: string) => void,
  ): Promise<LocalToolResult> {
    if (
      call.tool !== "background_command" ||
      !["wait", "output"].includes(String(call.input.action))
    )
      this.backgroundPoll = undefined;
    const action = async () => {
      // The SDK can authorize a whole batch before the first tool executes.
      if (this.context.todoRun?.paused?.appChoice) {
        const { text } = questionPendingFailure();
        this.blocked(call, text);
        return { text, isError: true };
      }
      const deferred = this.deferredWebReads.get(call.id);
      if (deferred !== undefined) {
        this.deferredWebReads.delete(call.id);
        if (deferred !== JSON.stringify([call.tool, call.input]))
          throw new Error("Deferred tool input changed");
        if (this.context.executionClock) this.local.budgets.beforeTool(this.context, call);
        const decision = await this.local.approvals.serial(
          this.context.runId,
          signal,
          () => this.authorize(call, signal),
          this.timing(call.id),
        );
        if (!decision.allow) {
          const text = decision.reason ?? "Tool was not authorized / 工具未获授权";
          this.blocked(call, text);
          return { text, isError: true };
        }
      }
      const result = await executeStep.call(this.operationContext(), call, signal, output);
      if (!result.isError) noteOpenedBrowser(this.local, this.context, call);
      return result;
    };
    const execute = () => this.timing(call.id)?.measure("exec", action) ?? action();
    if (this.states.get(call.id)?.synthetic) return execute();
    const endQueue = this.timing(call.id)?.enter("queue");
    return this.batch
      .run(call.id, signal, () => {
        endQueue?.();
        return execute();
      })
      .finally(() => {
        endQueue?.();
        this.pendingSearches.delete(call.id);
        this.deferredWebReads.delete(call.id);
      });
  }
  /** Folders a tool may change: file tools lock the root holding the file, commands all. */
  private writeLockRoots(prepared: PreparedTool) {
    return writeLockRootsStep.call(this.operationContext(), prepared);
  }
  /**
   * Holds `roots` for the rest of this run. While another run writes there the tool step shows
   * whom it is waiting for; reads and other tools of waiting Bots continue meanwhile.
   */
  async lockWrite(toolCallId: string, roots: readonly string[], signal: AbortSignal) {
    let waited = false;
    const end = this.timing(toolCallId)?.enter("queue");
    try {
      await this.local.writeLocks.acquire(this.lockOwner, roots, signal, (holder) => {
        waited = true;
        this.waitingForFolder(toolCallId, holder);
      });
    } finally {
      end?.();
    }
    if (waited) this.waitingForFolder(toolCallId);
  }
  /** The proof closes over this tool-run instance's random lease; no caller supplies an owner. */
  async managedConfigurationPublication<T>(
    prepared: PreparedTool,
    signal: AbortSignal,
    operation: (assertCurrent: () => void) => Promise<T>,
  ): Promise<T> {
    const handle = prepared.gitConfiguration?.managed;
    if (
      !handle ||
      handle.binding.call.botId !== this.context.botId ||
      handle.binding.call.runId !== this.context.runId ||
      handle.binding.call.toolCallId !== prepared.call.id ||
      handle.binding.call.conversationId !== this.context.conversationId ||
      handle.binding.call.groupId !== this.context.groupId
    )
      throw new ExecError("authorization_changed");
    const assertCurrentOwner = () => {
      this.assertDispatch(prepared);
      if (!this.local.ownsManagedConfigurationContext(this.context))
        throw new ExecError("authorization_changed");
      this.local.writeLocks.assertOwner(this.lockOwner);
    };
    const proof = Object.freeze({
      call: handle.binding.call,
      assertCurrentOwner,
      ownsQueueEntry: (
        entry: Pick<ToolRunContext, "botId" | "runId" | "signal" | "conversationId" | "groupId"> & {
          drained?: boolean;
        },
      ) =>
        !entry.drained &&
        entry.runId === this.context.runId &&
        entry.botId === this.context.botId &&
        entry.conversationId === this.context.conversationId &&
        entry.groupId === this.context.groupId &&
        this.local.ownsManagedConfigurationContext(this.context, entry.signal),
      acquirePublicationRoots: async (observation: AbortSignal) => {
        assertCurrentOwner();
        await this.lockWrite(
          prepared.call.id,
          [handle.binding.primary.path, handle.binding.common.path],
          observation,
        );
        assertCurrentOwner();
      },
    });
    return handle.withPublicationLease(proof, signal, operation);
  }
  waitingForFolder(toolCallId: string, holder?: WriteLockOwner) {
    const state = this.states.get(toolCallId);
    if (!state || state.finished || this.closed) return;
    this.start(state);
    const name = holder ? (new BotsRepo(this.local.deps.db).get(holder.botId)?.name ?? "") : "";
    this.emit(state, "start", {
      status: "running",
      ...(holder ? { waitingFor: this.local.deps.redactor.redact(name).slice(0, 200) } : {}),
    });
  }
  private start(state: State) {
    if (state.started || state.finished) return;
    state.started = true;
    this.local.tools.update(state.recordId, { status: "running" });
    this.emit(state, "start", { status: "running" });
  }
  /**
   * `paused` runs while a card of this call waits for the person (see approveDerived). Returns
   * the release; a call id has one clock at a time.
   */
  pauseDuringApprovals(callId: string, paused: <T>(work: () => Promise<T>) => Promise<T>) {
    this.approvalClocks.set(callId, paused);
    return () => {
      if (this.approvalClocks.get(callId) === paused) this.approvalClocks.delete(callId);
    };
  }
  /** Waits for a card of this call; a clock the call registered does not run meanwhile. */
  whileApproving<T>(callId: string, work: () => Promise<T>): Promise<T> {
    const paused = this.approvalClocks.get(callId);
    return paused ? paused(work) : work();
  }
  /** See upload-staging.ts; the files go when this run finishes. */
  async stageUploads(
    files: readonly { path: string; name: string | null }[],
    signal: AbortSignal,
  ): Promise<{ paths: string[]; staged: string[] }> {
    if (this.closed) throw new ToolAuthorizationError("Tool run finished");
    this.uploadsStaged = true;
    return stageUploads(
      this.local.deps.dataDir,
      this.context.runId,
      files,
      this.local.deps.platform,
      signal,
    );
  }
  /** Async preparation is not authority: recheck at the final side-effect dispatch. */
  assertDispatch(prepared: PreparedToolView): void {
    assertDispatchStep.call(this.operationContext(), prepared as PreparedTool);
  }
  allowsUnisolated(id: string) {
    return this.states.get(id)?.unisolatedApproved === true;
  }
  writeRoots(prepared: PreparedToolView) {
    const state = this.states.get(prepared.call.id);
    const extra = [...(state?.outsideWriteRoots ?? [])];
    if (
      (prepared.call.tool === "write_file" || prepared.call.tool === "edit_file") &&
      prepared.result.reason === USER_REFERENCED_REASON &&
      prepared.result.path?.path
    ) {
      extra.push(dirname(prepared.result.path.path));
    }
    const analysis = (prepared as PreparedTool).result.analysis;
    // A proven query needs no project writes. Linux must scan writable aliases after adding
    // Git denies; omitting unused writes keeps large read-only queries out of that scan.
    if (
      prepared.call.tool === "run_command" &&
      (this.local.deps.platform === "linux" ||
        (this.local.deps.platform === "darwin" &&
          prepared.boundary?.roots.some((root) => root.role === "readonly"))) &&
      (prepared.boundary?.location?.target ?? "local") === "local" &&
      !prepared.docker &&
      analysis?.readonly &&
      !analysis.incomplete &&
      !analysis.network &&
      !analysis.writes.length &&
      !extra.length
    )
      return [];
    // Base roots first: callers such as the browser use the first root as their download folder.
    return [...new Set([...this.workplaceWriteRoots(prepared), ...extra])];
  }
  /** The run's own write roots, without folders a person opened for one call. */
  private workplaceWriteRoots(prepared: PreparedToolView) {
    const root = this.states.get(prepared.call.id)?.preauthWriteRoot;
    // A routine scope narrows the runtime sandbox as well as the gate's static analysis.
    return root ? [root] : (prepared.boundary?.writeRoots ?? prepared.roots);
  }
  allowPage(call: LocalToolCall, signal: AbortSignal): Promise<boolean> {
    return allowPageStep.call(this.operationContext(), call, signal);
  }

  get target(): ExecutionTarget {
    const location = this.context.runWorkplace?.boundary.location;
    const current = this.local.targetFor(location);
    if (this.selectedTarget && this.selectedTarget !== current)
      throw new RpcError(-32602, "execution_target_changed");
    if (!this.selectedTarget && location?.target.startsWith("runner:")) {
      const name =
        location.target === this.local.deps.executionLocation?.target
          ? location.target
          : this.local.executionTargets.require(location.target).name;
      this.context.executionDevice = { target: location.target, name };
    }
    this.selectedTarget ??= current;
    return this.selectedTarget;
  }
  private selectedTarget?: ExecutionTarget;
  private get remote() {
    return this.context.runWorkplace?.boundary.location?.target.startsWith("runner:") === true;
  }
  get browser(): BrowserToolPort | undefined {
    if (!this.local.deps.host.browser) return undefined;
    if (!this.browserTools) this.browserTools = createBrowserToolPort(this);
    return this.browserTools;
  }
  get platform() {
    return this.context.runWorkplace?.boundary.location?.platform ?? this.local.deps.platform;
  }
  get dataDir() {
    if (this.remote) return this.context.runWorkplace?.cwd ?? this.local.deps.dataDir;
    return this.local.deps.dataDir;
  }
  authorizationMatches(preparedView: PreparedToolView) {
    return (
      authorizationSnapshot(this.local, this.context.botId, this.context) ===
      (preparedView as PreparedTool).authorization
    );
  }
  commandSecretEnvironment(preparedView: PreparedToolView, signal: AbortSignal) {
    const prepared = preparedView as PreparedTool;
    return this.local.userSecrets.environment(prepared.secretUses ?? [], this.context, signal);
  }
  async validateCommandHandles(preparedView: PreparedToolView, signal: AbortSignal) {
    this.assertDispatch(preparedView);
    await validateCommandHandles(this.local, this.context, preparedView as PreparedTool, signal);
    this.assertDispatch(preparedView);
  }
  async commandHandleEnvironment(preparedView: PreparedToolView, signal: AbortSignal) {
    const prepared = preparedView as PreparedTool;
    this.assertDispatch(prepared);
    const resolved = await commandHandleEnvironment(this.local, this.context, prepared, signal);
    this.assertDispatch(prepared);
    return resolved;
  }
  commandAttachmentFiles() {
    return this.remote ? undefined : commandAttachmentFiles(this.local, this.context);
  }
  commandSkillPackageIds() {
    return this.remote
      ? undefined
      : this.local.skills?.packageIds?.(
          this.context.botId,
          runPermissionScope(this.local, this.context),
        );
  }
  async afterSpeech(prepared: PreparedToolView, signal: AbortSignal) {
    const { tool } = prepared.call;
    if (onlyLooks(tool) || parallelToolCall(prepared as PreparedTool, this.platform)) return;
    const step = speechStep(this.local, this.context, prepared as PreparedTool);
    return this.local.computerUse?.afterSpeech?.(this.context, signal, step);
  }
  /** Programs Pi Bot installed for this Bot's skills; best-effort, never blocks the command. */
  async commandSkillToolIds(signal: AbortSignal) {
    if (this.remote || !this.local.skills?.toolIds) return undefined;
    try {
      const ids = await this.local.skills.toolIds(
        this.context.botId,
        runPermissionScope(this.local, this.context),
        signal,
      );
      return ids.length ? ids : undefined;
    } catch {
      signal.throwIfAborted();
      // Without the list the command runs with the ordinary PATH; a missing program then gets
      // the usual explanation and install card.
      this.local.deps.logger.warn(
        JSON.stringify({ module: "execution", event: "skill_tool_lookup_failed" }),
      );
      return undefined;
    }
  }
  async commandSkillSecrets(prepared: PreparedToolView, signal: AbortSignal) {
    const checked = prepared as PreparedTool;
    const uses = checked.skillSecretUses;
    if (!uses?.length) return undefined;
    this.assertDispatch(checked);
    const values = await this.local.userSecrets.environment(uses, this.context, signal);
    const env: Record<string, string> = {};
    const masks: { handle: string; value: string }[] = [];
    for (const { variable, name } of uses) {
      const value = values[name];
      if (!value) throw new ExecError("invalid_input");
      env[variable] = value;
      masks.push({ handle: `«secret:h${randomBytes(16).toString("hex")}»`, value });
    }
    this.assertDispatch(checked);
    return { env, values: masks };
  }
  async commandSkillEnvironment(prepared: PreparedToolView) {
    return (prepared as PreparedTool).commandSkill?.environment;
  }
  commandGroupId() {
    return runPermissionScope(this.local, this.context);
  }
  commandPrivateHosts() {
    // Windows and runners have no Pi Bot sandbox proxy here; policy never asks for them either.
    if (this.remote || this.local.deps.platform === "win32") return [];
    return this.local.privateNetwork.hosts(this.context.runId);
  }
  commandSilentDenyDomains() {
    if (this.remote || this.local.deps.platform === "win32") return [];
    return TELEMETRY_DENY_HOSTS;
  }
  async watchCommandRoots(prepared: PreparedToolView, serial = false) {
    // The desktop filesystem watcher cannot observe a runner; never inspect a same-named local root.
    if (this.remote || (prepared.result.windowsReadProven && !prepared.docker)) return;
    // A folder opened for one call is outside the workplace whose changes this lists;
    // scanning a cache tree there would only cost time. The audit names it instead.
    const roots = this.workplaceWriteRoots(prepared);
    if (serial) {
      for (const root of roots) await this.local.changes.turn.watchCommand(this.context, root);
      return;
    }
    await Promise.all(
      roots.map((root) => this.local.changes.turn.watchCommand(this.context, root)),
    );
  }
  clearCommandChecks() {
    this.checkReceipts.clear();
  }
  async beginCommandCheck(command: string, preparedView: PreparedToolView, signal: AbortSignal) {
    const prepared = preparedView as PreparedTool;
    const scope = this.checkScope();
    if (!scope || prepared.docker || prepared.secretUses?.length) {
      this.checkReceipts.clear();
      return;
    }
    return this.checkReceipts.begin(command, scope, signal);
  }
  finishCommandCheck(check: unknown, toolCallId: string, success: boolean, signal: AbortSignal) {
    return this.checkReceipts.finish(
      check as PendingCheck | undefined,
      toolCallId,
      success,
      signal,
    );
  }
  assertDockerDispatch(preparedView: PreparedToolView) {
    const prepared = preparedView as PreparedTool;
    if (
      this.local.permissions.effective(this.context.botId).dockerRuntime !==
        prepared.docker?.runtime ||
      !this.authorizationMatches(prepared)
    )
      throw new ExecError("docker_permission_changed");
  }
  async missingSkillCli(program: string, signal: AbortSignal) {
    if (this.remote || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(program)) return;
    try {
      const found = await this.local.skills?.cliSkill?.(
        this.context.botId,
        this.context.groupId,
        program,
        signal,
      );
      if (found)
        return {
          kind: "open_skill" as const,
          botId: this.context.botId,
          ...found,
          // Named for system programs too: the card then says which program is missing and
          // offers the copy-able install command and a re-check, not just "may be unavailable".
          program,
        };
    } catch {
      signal.throwIfAborted();
      // Advice is best-effort; never replace the result of a command with a failed lookup.
      this.local.deps.logger.warn(
        JSON.stringify({ module: "execution", event: "skill_cli_lookup_failed" }),
      );
    }
  }
  commandFailureGuidance(
    literal: { program: string; args: string[] } | undefined,
    output: string,
    sandboxBlock?: SandboxBlock,
    outsideSandbox = false,
    sandboxedExecution = false,
    network?: { allowAll: boolean; domains: readonly string[] },
    commands: readonly { program: string }[] = [],
    ranOutsideSandbox = false,
    timedOut = false,
  ) {
    if (
      !timedOut &&
      !this.remote &&
      !this.local.deps.executionLocation &&
      this.platform === "darwin" &&
      (sandboxedExecution || ranOutsideSandbox) &&
      (commands.some(({ program }) => /(?:^|\/)git$/.test(program)) ||
        (literal && /(?:^|\/)git$/.test(literal.program))) &&
      /^xcrun: (?:error: )?(?:invalid active developer path|unable to find utility "git")/m.test(
        output,
      )
    ) {
      noteDependency(this.local, this.context, "git");
      return this.context.language === "zh"
        ? "macOS 无法启动 Git。请用户在执行命令的电脑上修复 Apple 开发者工具，再重试。"
        : "macOS could not start Git. Ask the user to repair Apple’s developer tools on the computer running the command, then retry.";
    }
    return commandFailureGuidance(
      this.platform,
      literal,
      output,
      !this.remote,
      sandboxBlock,
      outsideSandbox,
      sandboxedExecution,
      network,
      timedOut,
    );
  }
  commandReadGuidance(literal: { program: string; args: string[] } | undefined) {
    // Only a returned hint spends the run's one reminder; a non-read must not swallow it.
    if (this.readHintShown) return undefined;
    const hint = commandReadGuidance(this.context.language, literal);
    if (hint) this.readHintShown = true;
    return hint;
  }
  commandBrowserOpenGuidance(literal: { program: string; args: string[] } | undefined) {
    if (this.browserOpenHintShown || spokenBrowser(this.local, this.context)) return undefined;
    const hint = commandBrowserOpenGuidance(this.context.language, literal);
    if (hint) this.browserOpenHintShown = true;
    return hint;
  }
  commandProcessGuidance(programs: readonly string[]) {
    if (this.processHintShown || this.remote || this.local.deps.executionLocation) return undefined;
    const hint = commandProcessGuidance(this.context.language, this.platform, programs);
    if (hint) this.processHintShown = true;
    return hint;
  }
  commandHiddenFolderGuidance(
    prepared: PreparedToolView,
    command: string,
    output: string,
    succeeded: boolean,
  ) {
    // macOS reports a refused read itself. Inside WSL the folders have other paths, and what is
    // hidden there has not been measured.
    if (
      this.platform === "darwin" ||
      this.remote ||
      this.local.deps.executionLocation ||
      prepared.wslBinding
    )
      return undefined;
    const { userHome } = this.local.deps;
    const seen = mayConcernHiddenFolder({ userHome, command, output, succeeded });
    return seen ? hiddenFolderRule(this.context.language, this.platform) : undefined;
  }
  async retrySandboxWebsite(prepared: PreparedToolView, block: SandboxBlock, signal: AbortSignal) {
    const checked = prepared as PreparedTool;
    const state = this.states.get(prepared.call.id);
    const args = prepared.call.input;
    if (
      !state ||
      state.synthetic ||
      !checked.commandSkill ||
      this.remote ||
      this.context.routineSource ||
      args.background ||
      args.outsideSandbox ||
      checked.docker ||
      checked.browserSecretUses?.length ||
      !checked.result.analysis?.literalCommand ||
      !this.context.conversationId
    )
      return undefined;
    const pending = recordSandboxNotices(this.local, this.context, checked, block, signal);
    if (!pending) return undefined;
    this.context.executionClock?.pause("website_approval");
    let confirmed: boolean;
    try {
      confirmed = await pending;
    } finally {
      this.context.executionClock?.resume("website_approval");
    }
    if (!confirmed) return undefined;
    const retry = await this.runSynthetic({ ...prepared.call, id: randomUUID() }, signal);
    return retry.allowed ? retry.result : { text: retry.reason, isError: true };
  }

  /** Remembers the block; true when a run outside the sandbox may be offered. */
  recordSandboxBlock(prepared: PreparedToolView, block: SandboxBlock) {
    recordSandboxNotices(this.local, this.context, prepared as PreparedTool, block);
    const call = prepared.call.input as { command?: unknown; cwd?: unknown };
    if (
      typeof call.command !== "string" ||
      (call.cwd !== undefined && typeof call.cwd !== "string")
    )
      return false;
    const recorded = this.context.sandboxBlocks?.record(
      { command: call.command, cwd: call.cwd as string | undefined },
      (prepared as PreparedTool).cwd,
      block,
    );
    return (
      !!recorded &&
      !this.remote &&
      new SettingsRepo(this.local.deps.db).get().strictSandbox !== true
    );
  }
  sandboxBlockRepeatCount(prepared: PreparedToolView, block: SandboxBlock) {
    const call = prepared.call.input as { command?: unknown; cwd?: unknown };
    return typeof call.command === "string" &&
      (call.cwd === undefined || typeof call.cwd === "string")
      ? (this.context.sandboxBlocks?.repeatCount(
          { command: call.command, cwd: call.cwd as string | undefined },
          block,
        ) ?? 0)
      : 0;
  }
  outsideSandboxPermit(prepared: PreparedToolView) {
    return outsideSandboxPermit(prepared as PreparedTool, this.context.sandboxBlocks, {
      patterns: new SettingsRepo(this.local.deps.db).get().sandboxOutsideCommands ?? [],
      automatic: automaticOutsidePatterns(
        new SettingsRepo(this.local.deps.db).get().sandboxAutoOutsideCommands ?? [],
        prepared.cwd,
      ),
      strict: new SettingsRepo(this.local.deps.db).get().strictSandbox,
      platform: this.local.deps.platform as Platform,
    });
  }
  rememberOutsideCommand(view: PreparedToolView) {
    const prepared = view as PreparedTool;
    const repo = new SettingsRepo(this.local.deps.db);
    const settings = repo.get();
    if (this.remote || settings.strictSandbox || !prepared.confirmedNow) return;
    if (
      prepared.result.reason === "local_service_once" ||
      prepared.result.reason === "system_service_once"
    ) {
      this.context.sandboxBlocks?.consume(
        prepared.call.input as { command: string; cwd?: string },
        prepared.cwd,
      );
      return;
    }
    if (prepared.result.reason === OUTSIDE_WRITE_REASON) {
      const command = (prepared.call.input as { command?: string }).command;
      const program = prepared.result.analysis?.commands?.[0]?.program;
      const paths = prepared.result.outsideWrites ?? [];
      if (!command || !program || !paths.length) return;
      const entries = settings.sandboxAutoWritePaths ?? [];
      const next = paths
        .filter(
          (path) =>
            !entries.some(
              (entry) =>
                entry.folder === prepared.cwd && entry.program === program && entry.path === path,
            ),
        )
        .slice(0, Math.max(0, 256 - entries.length))
        .map((path) => ({ folder: prepared.cwd, program, path, createdAt: Date.now() }));
      if (!next.length) return;
      transaction(this.local.deps.db, () => {
        repo.set({ sandboxAutoWritePaths: [...entries, ...next] });
        this.local.approvals.audit.append({
          botId: this.context.botId,
          runId: this.context.runId,
          kind: "permissions.changed",
          summary: "Remembered command write path / 自动记住命令写入路径",
          detail: { actor: "automatic", reasonCode: "sandbox_write_path_remembered" },
        });
      });
      this.local.deps.peer.emit("settings.changed", repo.get());
      return;
    }
    if (prepared.result.reason !== OUTSIDE_SANDBOX_REASON) return;
    const pattern = prepared.rememberDirectRun;
    const entries = (settings.sandboxAutoOutsideCommands ?? []).filter(
      (entry) =>
        !(entry.source === "auto" && entry.folder === prepared.cwd && entry.pattern === pattern),
    );
    const approvalId = prepared.approvalId;
    if (
      !pattern ||
      !approvalId ||
      this.states.get(prepared.call.id)?.directRunSaveRequested !== approvalId ||
      this.context.signal.aborted ||
      !this.authorizationMatches(prepared) ||
      entries.length >= 256 ||
      automaticOutsidePatterns(entries, prepared.cwd).length >= 32 ||
      entries.some((entry) => entry.pattern === pattern && entry.folder === prepared.cwd)
    )
      return;
    const saved = transaction(this.local.deps.db, () => {
      if (!this.local.approvals.repo.recordDirectRunRemembered(approvalId)) return false;
      repo.set({
        sandboxAutoOutsideCommands: [
          ...entries,
          { pattern, folder: prepared.cwd, source: "user", createdAt: Date.now() },
        ],
      });
      this.local.approvals.audit.append({
        botId: this.context.botId,
        runId: this.context.runId,
        kind: "permissions.changed",
        summary: "Remembered direct-run permission / 已记住直接运行授权",
        detail: {
          actor: "user",
          reasonCode: "sandbox_outside_remembered",
          approvalId,
          toolCallId: prepared.call.id,
        },
      });
      return true;
    });
    if (!saved) return;
    const state = this.states.get(prepared.call.id);
    if (state) state.directRunSaveRequested = undefined;
    this.local.deps.peer.emit("settings.changed", repo.get());
  }
  commandSystemServices(view: PreparedToolView) {
    const prepared = view as PreparedTool;
    if (
      this.remote ||
      this.local.deps.platform !== "darwin" ||
      this.context.routineRunId ||
      prepared.call.tool !== "run_command"
    )
      return undefined;
    const settings = new SettingsRepo(this.local.deps.db).get();
    if (settings.strictSandbox) return undefined;
    const program = prepared.result.analysis?.commands?.[0]?.program;
    if (!program) return undefined;
    const current =
      prepared.result.reason === "system_service_once" && prepared.confirmedNow
        ? this.context.sandboxBlocks?.systemService(
            prepared.call.input as { command: string; cwd?: string },
          )
        : undefined;
    return [
      ...new Set([
        ...(settings.sandboxAutoSystemServices ?? [])
          .filter((entry) => entry.folder === prepared.cwd && entry.program === program)
          .map((entry) => entry.service)
          // Remembered under an older list: a service closed since is skipped, not a failed run.
          .filter(rememberableSystemService),
        ...(current ? [current] : []),
      ]),
    ];
  }
  commandLocalServices(prepared: PreparedToolView) {
    if (
      this.remote ||
      this.local.deps.platform !== "darwin" ||
      this.context.routineRunId ||
      prepared.call.tool !== "run_command"
    )
      return undefined;
    const input = prepared.call.input as { command?: unknown };
    const program = prepared.result.analysis?.commands?.[0]?.program;
    if (typeof input.command !== "string" || !program) return undefined;
    const settings = new SettingsRepo(this.local.deps.db).get();
    if (settings.strictSandbox) return undefined;
    const entries = settings.sandboxAutoLocalServices ?? [];
    const matches = entries.filter(
      (entry) => entry.folder === prepared.cwd && entry.program === program,
    );
    const current = [
      ...new Set([
        ...matches.map((entry) => entry.target),
        ...(prepared.result.reason === "local_service_once" &&
        (prepared as PreparedTool).confirmedNow
          ? [
              this.context.sandboxBlocks?.localService({
                command: input.command,
                cwd: (prepared.call.input as { cwd?: string }).cwd,
              })?.target,
            ].filter((target): target is string => !!target)
          : []),
      ]),
    ];
    if (!current.length) return undefined;
    return {
      ports: current.flatMap((target) => {
        const match = /^(?:127\.0\.0\.1|localhost|::1):(\d+)$/.exec(target);
        return match ? [Number(match[1])] : [];
      }),
      sockets: current.filter((target) => target.startsWith("/")),
    };
  }
  /** The line's one result-bearing program, from the shell analysis policy made. */
  commandCredentialProgram(prepared: PreparedToolView) {
    const command = (prepared.call.input as { command?: unknown }).command;
    if (typeof command !== "string" || this.remote) return undefined;
    return soleInvokedProgram(
      command,
      (prepared as PreparedTool).result.analysis,
      this.local.deps.platform as Platform,
    );
  }
  /** An exec record names every folder a person opened for that one call. */
  private withOpenedRoots(detail: AuditDetail): AuditDetail {
    const opened = detail.toolCallId
      ? this.states.get(detail.toolCallId)?.outsideWriteRoots
      : undefined;
    if (!opened?.length) return detail;
    return {
      ...detail,
      writeRoots: opened
        .slice(0, 16)
        .map((root) => auditText(root, this.local.deps.redactor, 4096)),
    };
  }
  /**
   * A command or file operation may run on another computer; the device name and target go into
   * the record so the audit alone says where it happened. Local work records nothing extra.
   */
  private withDevice(detail: AuditDetail): AuditDetail {
    const device = this.context.executionDevice;
    if (!device) return detail;
    return {
      ...detail,
      deviceName: auditText(device.name, this.local.deps.redactor),
      deviceTarget: device.target,
    };
  }
  auditCommand(phase: "started" | "finished", summary: string, detail: AuditDetail) {
    detail = this.withDevice(detail);
    if (phase === "started") detail = this.withOpenedRoots(detail);
    this.local.approvals.audit.append({
      botId: this.context.botId,
      runId: this.context.runId,
      kind: phase === "started" ? "exec.started" : "exec.finished",
      summary,
      detail,
    });
  }
  prepareForegroundCommand(preparedView: PreparedToolView) {
    if (
      !this.target.supportsCommandPromotion ||
      this.remote ||
      this.context.routineSource ||
      this.states.get(preparedView.call.id)?.synthetic
    )
      return;
    const prepared = preparedView as PreparedTool;
    return this.local.background.foreground.prepare({
      context: this.context,
      prepared,
      assertCurrent: () => this.assertDispatch(prepared),
    });
  }
  startBackgroundCommand(input: {
    prepared: PreparedToolView;
    command: string;
    secretEnv: Record<string, string>;
    skillEnv?: RunCommandOptions["skillEnv"];
    allowUnisolated: boolean;
    auditFields: AuditDetail;
    signal: AbortSignal;
  }) {
    const prepared = input.prepared as PreparedTool;
    return this.local.background.start({
      context: this.context,
      prepared,
      assertAuthorized: () => this.assertDispatch(prepared),
      command: input.command,
      secretEnv: input.secretEnv,
      skillEnv: input.skillEnv,
      file: {
        rootIdentities: prepared.boundary?.roots,
        cwd: prepared.cwd,
        writeRoots: this.writeRoots(prepared),
        denyWriteRoots: prepared.boundary?.denyWriteRoots,
      },
      allowUnisolated: input.allowUnisolated,
      auditFields: this.withOpenedRoots(input.auditFields),
      signal: input.signal,
    });
  }
  listBackgroundCommands(limit: number) {
    return this.local.background.list(this.context.botId, limit);
  }
  getBackgroundCommand(id: string) {
    return this.local.background.toolRecord(this.context.botId, id);
  }
  stopBackgroundCommand(id: string) {
    return this.local.background.stop(this.context.botId, id, "bot");
  }
  backgroundOutput(id: string, maxChars: number) {
    return this.local.background.readOutput(
      this.context.botId,
      id,
      maxChars,
      this.context.conversationId,
    );
  }
  async waitBackgroundOutput(
    id: string,
    maxChars: number,
    seconds: number,
    signal: AbortSignal,
    untilEnd = false,
  ) {
    return this.local.background.waitOutput(
      this.context.botId,
      id,
      maxChars,
      seconds,
      signal,
      this.context.conversationId,
      untilEnd,
    );
  }
  backgroundInputTarget(id: string) {
    return this.local.background.inputTarget(this.context, id);
  }
  get fetchPage() {
    return this.local.deps.fetchPage;
  }
  get proxy() {
    return this.local.deps.proxy;
  }
  get revealPath() {
    return this.local.deps.host.revealPath;
  }
  get trashPath() {
    return this.local.deps.host.trashPath;
  }
  get extractPage(): ToolRuntime["extractPage"] {
    const extract = this.local.deps.extractPage;
    if (!extract) return undefined;
    return (input) =>
      extract({
        ...input,
        ...(this.context.executionClock
          ? { observer: this.local.budgets.observer(this.context) }
          : {}),
      });
  }
  redact(text: string) {
    return this.local.deps.redactor.redact(text);
  }
  recordInputTranslation(callId: string, inputTranslation: string) {
    const state = this.states.get(callId);
    if (!state || state.finished) return;
    const text =
      state.inputTranslation && state.inputTranslation !== inputTranslation
        ? `${state.inputTranslation}\n${inputTranslation}`.slice(0, 8_000)
        : inputTranslation;
    state.inputTranslation = text;
    this.local.tools.update(state.recordId, { inputTranslation: text });
  }
  reportProgress(callId: string, summary: string) {
    const state = this.states.get(callId);
    if (!state || state.finished) return;
    const safe = this.local.deps.redactor.redact(summary).slice(0, 200);
    if (state.progressSummary === safe) return;
    state.progressSummary = safe;
    this.local.tools.update(state.recordId, { summary: safe });
    emitStep.call(this.operationContext(), state, "output", { status: "running" });
  }
  log(level: "info" | "warn", fields: Record<string, unknown>) {
    this.local.deps.logger[level](JSON.stringify(fields));
  }
  async authorizePatchRecovery(
    preparedView: PreparedToolView,
    paths: readonly string[],
    signal: AbortSignal,
  ) {
    const prepared = preparedView as PreparedTool;
    const approved =
      prepared.patchPaths ?? (prepared.result.path ? [prepared.result.path.path] : []);
    for (const path of paths) {
      const current = await this.prepare(
        { ...prepared.call, tool: "write_file", input: { path, content: "" } },
        signal,
      );
      if (
        current.result.decision === "deny" ||
        !current.result.path ||
        !samePathSpelling(current.result.path.path, path) ||
        (current.result.decision === "ask" &&
          !approved.some((approvedPath) => samePathSpelling(approvedPath, path)))
      )
        throw new ExecError("file_conflict", "cleanup_failed");
    }
    this.assertDispatch(prepared);
  }
  async authorizeSearchPath(prepared: PreparedToolView, signal: AbortSignal) {
    const timing = this.timing(prepared.call.id);
    const create = () => searchPathAuthorizer(this, prepared as PreparedTool, signal);
    const authorize = await (timing ? timing.measure("policy", create) : create());
    return (...args: Parameters<typeof authorize>) =>
      timing ? timing.measure("policy", () => authorize(...args)) : authorize(...args);
  }
  /**
   * A file a person allowed outside the workplace is not part of the workplace's change
   * list, whose undo would write there again without a card. The audit records the write.
   */
  private insideRunRoots(path: string) {
    const roots = this.context.runWorkplace?.boundary.roots.map((root) => root.canonicalPath);
    return !roots || roots.some((root) => containsPath(root, path, this.local.deps.platform));
  }
  beforeWrite(path: string): Promise<unknown> {
    if (this.remote || !this.insideRunRoots(path)) return Promise.resolve(undefined);
    return this.local.changes.turn.beforeWrite(this.context, path);
  }
  afterWrite(before: unknown, path: string, root: string) {
    if (this.remote || !before || !containsPath(root, path, this.local.deps.platform))
      return Promise.resolve();
    return this.local.changes.turn.afterWrite(
      this.context,
      before as Awaited<ReturnType<typeof this.local.changes.turn.beforeWrite>>,
      path,
      root,
    );
  }
  auditInput(
    fields: AuditDetail,
    input: { kind: "file"; path: string } | { kind: "web"; domain: string },
  ) {
    auditInput(this.local, this.context, this.withDevice(fields), input);
  }
  observeProjectNotes(prepared: PreparedToolView, path: string, text: string, ownWrite = false) {
    observeProjectNotes(this.local, this.context, prepared, path, text, ownWrite);
  }
  observeFileRead(
    path: string,
    info: { contentType: "image" | "text" | "pdf" | "binary"; mimeType?: string },
  ) {
    observeDelivery(this.local, this.context, () =>
      this.local.evidence.observeFileRead(this.context, path, info),
    );
  }
  auditWritten(entries: readonly { detail: AuditDetail; summary: string }[]) {
    transaction(this.local.deps.db, () => {
      for (const entry of entries)
        this.local.approvals.audit.append({
          botId: this.context.botId,
          runId: this.context.runId,
          kind: "file.written",
          summary: entry.summary,
          detail: this.withDevice(entry.detail),
        });
    });
  }
  auditRevealed(fields: AuditDetail & { path: string }) {
    this.local.approvals.audit.append({
      botId: this.context.botId,
      runId: this.context.runId,
      kind: "file.revealed",
      summary: "Showed in folder / 在文件夹中显示",
      detail: this.withDevice(fields),
    });
  }
  auditTrashed(fields: AuditDetail & { path: string }) {
    this.local.approvals.audit.append({
      botId: this.context.botId,
      runId: this.context.runId,
      kind: "file.trashed",
      summary: "Moved to Trash / 已移到回收站",
      detail: this.withDevice(fields),
    });
  }
  postWrite(call: ToolCallView, signal: AbortSignal) {
    if (this.remote) return Promise.resolve(undefined);
    return runPostWriteHook(this, call, signal);
  }
  afterEdit(root: string, path: string, signal: AbortSignal) {
    // A file outside the workplace is not part of the project being diagnosed.
    if (this.remote || !containsPath(root, path, this.local.deps.platform))
      return Promise.resolve(undefined);
    return this.local.navigation.afterEdit(this.context, root, path, signal);
  }
  markSkillUsed(path: string) {
    if (this.remote) return;
    return this.local.skills?.markUsedAt(
      this.context.botId,
      path,
      runPermissionScope(this.local, this.context),
      this.context.language,
    );
  }
  async skillReadNote(path: string, signal: AbortSignal) {
    // A remote workplace reads its own copy of the skill; local skill rows say nothing about it.
    if (this.remote) return undefined;
    return this.local.skills?.readNote?.(
      this.context.botId,
      path,
      runPermissionScope(this.local, this.context),
      this.context.language,
      signal,
    );
  }
  redactAiConfig(path: string, text: string) {
    return redactAiConfig(path, text);
  }
  async readImage(bytes: Uint8Array, signal: AbortSignal) {
    const buffer = Buffer.from(bytes);
    const mimeType = imageMime(buffer);
    const image = ImageContentSchema.parse({
      type: "image",
      mimeType,
      data: buffer.toString("base64"),
    });
    checkedImage(image.data, image.mimeType);
    const host = this.local.deps.host.attachments;
    if (host) return ImageContentSchema.parse((await host.image(image, signal)).image);
    const dimensions = imageDimensions(buffer, mimeType);
    if (
      !dimensions ||
      Math.max(dimensions.width, dimensions.height) > 1600 ||
      buffer.length > 2 * 1024 * 1024
    )
      throw new RpcError(-32602, "attachment_host_unavailable");
    return image;
  }
  async extractPdf(bytes: Uint8Array, signal: AbortSignal) {
    const parsed = await extractAttachment(Buffer.from(bytes), true, signal, { maxPages: 50 });
    return {
      text: parsed.text,
      totalChars: parsed.totalChars,
      pages: parsed.pages,
      scanned: parsed.scanned,
    };
  }
  admitPdf(path: string) {
    return this.local.collaboration?.admitPdf?.(this.context, path) ?? true;
  }
  mapPageError(error: unknown) {
    return mapAgentError(error);
  }
  /**
   * Audits an operation YOLO let through and marks its step 「YOLO 自动允许」. `call` may be
   * an operation derived from the step (same tool call id), which is what the audit names.
   */
  markYolo(call: LocalToolCall, result: PolicyResult) {
    auditYolo(this.local, this.context, call, result);
    const state = this.states.get(call.id);
    if (!state) return;
    state.yolo = state.yolo === "danger" ? "danger" : result.risk;
    this.local.tools.markYolo(state.recordId, result.risk);
    if (state.started && !state.finished) this.emit(state, "start", { status: "running" });
  }
  private emit(
    state: State,
    phase: LocalToolActivity["phase"],
    extra: {
      output?: string;
      status?: ToolStatus;
      exitCode?: number;
      durationMs?: number;
      waitingFor?: string;
    } = {},
  ): void {
    emitStep.call(this.operationContext(), state, phase, extra);
  }
  private failInput(state: State, failure: NonNullable<State["inputFailure"]>): void {
    failInputStep.call(this.operationContext(), state, failure);
  }
  private refuseExecutionCheck(call: LocalToolCall, error: ExecError): string {
    const state = this.state(call);
    const check = error.check;
    // Log only fixed identifiers. The exception or command can contain user data.
    state.auditFacts = {
      ...state.auditFacts,
      reasonCode: check,
      policySteps: [...(state.auditFacts?.policySteps ?? []), check],
    };
    this.local.deps.logger.warn(
      JSON.stringify({
        module: "tool-gate",
        event: "authorization_check_refused",
        botId: this.context.botId,
        runId: this.context.runId,
        errorCode: error.code,
        check,
      }),
    );
    return authorizationCheckText(error);
  }

  blocked(call: LocalToolCall, reason: string, failed = false): void {
    blockedStep.call(this.operationContext(), call, reason, failed);
    this.batch.skip(call.id);
    this.pendingSearches.delete(call.id);
    this.deferredWebReads.delete(call.id);
  }
  activity(event: LocalToolActivity): void {
    activityStep.call(this.operationContext(), event);
    if (event.phase === "end") {
      this.batch.skip(event.id);
      this.pendingSearches.delete(event.id);
      this.deferredWebReads.delete(event.id);
    }
  }
  /**
   * A step Pi Bot itself starts in this run (the automatic check). It takes exactly the
   * path of a model's tool call — the same gate, card, YOLO, write lock, execution, audit and
   * step record — so there is no second way to run a command.
   */
  runSynthetic(
    call: LocalToolCall,
    signal: AbortSignal,
  ): Promise<{ allowed: true; result: LocalToolResult } | { allowed: false; reason: string }> {
    return runSyntheticStep.call(this.operationContext(), call, signal);
  }
  reply() {
    return this.context.assistantReply;
  }
  setMessage(messageId: string) {
    if (this.closed || [...this.states.values()].some((state) => !state.finished))
      throw new RpcError(-32603, "Tool boundary not drained");
    // A group run's identity snapshot names its reply; a new segment (automatic-check follow-up)
    // moves
    // it, so re-take the snapshot, but only if it still held for the previous reply.
    const held =
      !!this.context.groupId &&
      groupAuthorization(this.local, this.context) === this.context.groupAuthorization;
    this.context.messageId = messageId;
    this.context.assistantReply = undefined;
    if (held) this.context.groupAuthorization = groupAuthorization(this.local, this.context);
  }
  finish = () => {
    this.batch.close();
    this.pendingSearches.clear();
    this.deferredWebReads.clear();
    this.webFetchCache.clear();
    this.checkReceipts.clear();
    this.local.yolo.releaseRun(this.context.runId);
    // Task preflight grants live only in memory for the lifetime of this run.
    this.context.taskPreflightGrants = undefined;
    // Local-network approvals expire with the run (maintainers 2026-11-14); a parked run asks again.
    this.local.privateNetwork.finishRun(this.context.runId);
    this.endPlanStreams();
    if (this.closed) return;
    // A run's computer grant never outlives it; release is idempotent.
    const computer = this.local.computerGrants.release(this.context.runId);
    // Parking keeps the old rule: the same run goes on later and must find everything ended.
    const stopped = isStop(this.context.signal) && !this.context.isParking?.();
    // Parking also ends this process's view of the run: its command watch stops here. The folder
    // lock is released only after the watch stopped, so the next writer's changes never land in
    // this run's "this turn".
    const browser = (this.local.browserProvider?.finishRun(this.context) ?? Promise.resolve()).then(
      () => this.removeStagedUploads(),
    );
    // A command deadline may return before its underlying process drains. Keep its folder
    // lease through exec retirement while letting unrelated Windows sessions continue.
    const commandTarget = this.selectedTarget ?? (this.remote ? undefined : this.target);
    const command = Promise.resolve().then(() => commandTarget?.releaseRun(this.context.runId));
    // Whoever waits for it sees the failure; nobody may be waiting yet when it comes.
    command.catch(() => {});
    const looked = this.local.changes.turn.finish(this.context);
    const turn = stopped
      ? Promise.race([looked.catch(() => {}), sleep(CHANGES_WAIT_MS, undefined, { ref: false })])
      : looked;
    const ordinary = Promise.all([
      turn,
      browser,
      // The computer of a stopped run that could not be given back in time is asked for again.
      stopped ? computer.catch(() => {}) : computer,
    ]).then(() => {});
    // An external agent's turn can be over before such a call counts as left behind.
    const pending = stopped
      ? [...this.underway].map(([id, call]) => ({
          id,
          settled: call.settled,
          acting: call.acting() && !this.states.get(id)?.result,
        }))
      : [];
    const writing = [...this.left, ...pending].flatMap(({ id, settled, acting }) => {
      const prepared = this.states.get(id)?.prepared;
      return acting && (!prepared || this.writeLockRoots(prepared).length) ? [settled] : [];
    });
    const releaseWrite = () =>
      this.local.writeLocks.release(this.lockOwner.runId, this.lockOwner.lease);
    const detached = this.local.background.retainCleanup(
      this.context.runId,
      () => Promise.all([ordinary, command, ...writing]).then(() => {}),
      releaseWrite,
      commandTarget?.windowsCommandCleanupPending?.(this.context.runId)
        ? (this.context.runWorkplace?.boundary.writeRoots ?? [])
        : undefined,
    );
    const ended = detached ? ordinary : Promise.all([ordinary, command]).then(() => {});
    if (stopped)
      this.endStopped(ended, computer, () =>
        // A page whose download could not be ended keeps the folder: it may still write there.
        Promise.all([command, turn, browser, ...writing]).then(() => {
          if (!detached) releaseWrite();
        }),
      );
    else
      this.local.runCleanup.hold(this.context.runId, ended, () => {
        this.local.computerGrants.drained(this.context.runId);
        if (!detached) releaseWrite();
      });
    this.local.credentials.finishRun(this.context.runId);
    if (this.context.isParking?.()) {
      this.context.toolTiming = undefined;
      this.closed = true;
      return;
    }
    if (this.closed) return;
    this.local.approvals.cancel(this.context.runId);
    for (const state of this.states.values())
      if (!state.finished)
        this.activity({ id: state.call.id, tool: state.call.tool, phase: "end", isError: true });
    this.context.toolTiming = undefined;
    this.closed = true;
    this.states.clear();
  };

  /**
   * The end of a stopped run. Its chat goes on once everything ended, or without that after a
   * moment; what others share is handed on only when the part that uses it has really ended: the
   * computer when its host says so, the folders when commands and calls that write are over.
   */
  private endStopped(
    ended: Promise<void>,
    computer: Promise<void>,
    releaseFolders: () => Promise<void>,
  ) {
    const { runId, botId } = this.context;
    const failed = () =>
      this.local.deps.logger.warn(
        JSON.stringify({ module: "tool-gate", event: "stopped_cleanup_failed", botId, runId }),
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.left.length ? LEFT_CLEANUP_MS : STUCK_AFTER_STOP_MS);
    });
    const settled = ended.catch(failed).finally(() => clearTimeout(timer));
    // The queue releases only after its own observers looked at the run's files.
    this.local.runCleanup.hold(runId, Promise.race([settled, late]), () => {
      void computer.then(
        () => this.local.computerGrants.drained(runId),
        // The grants go on asking the host and hand the computer on themselves.
        () => {},
      );
      void releaseFolders().catch(failed);
    });
  }

  /** After the pages stopped acting for this run, so no upload still reads a staged file. */
  private async removeStagedUploads() {
    if (!this.uploadsStaged) return;
    this.uploadsStaged = false;
    try {
      await removeStagedUploads(this.local.deps.dataDir, this.context.runId);
    } catch (error) {
      // The folder holds only links to the person's own attachments, in Pi Bot's data folder;
      // a later upload's sweep removes it. The run's cleanup must not fail on it.
      this.local.deps.logger.warn(
        JSON.stringify({
          module: "browser-upload",
          event: "staged_cleanup_failed",
          botId: this.context.botId,
          runId: this.context.runId,
          errorCode: (error as NodeJS.ErrnoException | undefined)?.code ?? "unknown",
        }),
      );
    }
  }

  // Keep live access to private state: an awaited step must observe later cancellation and scope changes.
  private operationContext() {
    const owner = this;
    return {
      owner,
      activity: owner.activity.bind(owner),
      authorize: owner.authorize.bind(owner),
      authorizeComputer: owner.authorizeComputer.bind(owner),
      blocked: owner.blocked.bind(owner),
      requestedAcpCreations: owner.requestedAcpCreations,
      get closed() {
        return owner.closed;
      },
      set closed(value: LocalRun["closed"]) {
        owner.closed = value;
      },
      consentCard: owner.consentCard.bind(owner),
      get context() {
        return owner.context;
      },
      emit: owner.emit.bind(owner),
      failInput: owner.failInput.bind(owner),
      get local() {
        return owner.local;
      },
      lockWrite: owner.lockWrite.bind(owner),
      loginTitle: owner.loginTitle.bind(owner),
      markYolo: owner.markYolo.bind(owner),
      get ports() {
        return owner.ports;
      },
      prepare: owner.prepare.bind(owner),
      timing: owner.timing.bind(owner),
      start: owner.start.bind(owner),
      state: owner.state.bind(owner),
      get states() {
        return owner.states;
      },
      validSearch: owner.validSearch.bind(owner),
      writeLockRoots: owner.writeLockRoots.bind(owner),
      writeRoots: owner.writeRoots.bind(owner),
    };
  }
}
