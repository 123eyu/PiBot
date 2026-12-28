import type { LocalToolCall, LocalToolResult } from "@pibot/agent";
import type { PolicyResult } from "@pibot/policy";
import type {
  Approval,
  ComputerApp,
  ComputerStep,
  ComputerStepAction,
  ComputerStepHandoff,
  ComputerStepMethod,
  ComputerStepPage,
  ComputerStepResult,
  Grant,
} from "@pibot/protocol-base";
import type { AuditRepo, GrantsRepo } from "@pibot/storage";
import type { ApprovalService } from "../../core/approvals.ts";
import type { LocalDependencies, ToolRunContext } from "../../core/local-types.ts";
import type { ComputerInput } from "./input.ts";

/** Only the run data used by computer operation; queue, execution and authorization stay private. */
export type ComputerRunContext = Pick<
  ToolRunContext,
  | "runWorkplace"
  | "externalRequest"
  | "botId"
  | "runId"
  | "messageId"
  | "conversationId"
  | "groupId"
  | "threadId"
  | "signal"
  | "language"
  | "executionTaskId"
  | "permissionGroupId"
  | "routineRunId"
  | "routineSource"
  | "delegatedHumanApproval"
  | "routineApprovalWaitMs"
  | "routineClock"
  | "executionClock"
  | "computerElements"
  | "computerFailures"
  | "browserFailures"
  | "computerProgress"
  | "computerHandoffDeclined"
  | "computerCombosTold"
  | "computerShots"
  | "modelAcceptsImages"
  | "sayVerified"
>;
export interface ComputerStepInput {
  toolCallId: string;
  app: ComputerApp;
  method: ComputerStepMethod;
  stage: "background" | "foreground";
  target: string;
  result: ComputerStepResult;
  image?: import("@pibot/protocol-base").ImageContent;
  action?: ComputerStepAction;
  page?: ComputerStepPage;
  handoff?: ComputerStepHandoff;
}
type Tail<T extends unknown[]> = T extends [unknown, ...infer R] ? R : never;
export interface ComputerRuntime {
  /** Only a live, local user turn may leave a choice in the chat. */
  appChoiceTurn(
    value: ComputerRunContext,
  ): Pick<NonNullable<ToolRunContext["todoRun"]>, "paused"> | undefined;
  confirmAppChoice(input: {
    botId: string;
    conversationId: string;
    messageId: string;
    wanted: string;
    name: string;
    spoken?: true;
    signal: AbortSignal;
    check(): void;
    commit(): void;
    accepted(runId: string): void;
  }): Promise<void>;
  computerHost(
    context: ComputerRunContext,
  ):
    | import("../../core/host-call.ts").HostCall<
        typeof import("@pibot/protocol-base").HostComputerMethods
      >
    | undefined;
  releaseComputerHost(runId: string): void;
  deps: Pick<
    LocalDependencies,
    "db" | "dataDir" | "host" | "redactor" | "logger" | "peer" | "platform"
  >;
  shutdown: { signal: AbortSignal };
  approvals: {
    audit: AuditRepo;
    grants: Pick<GrantsRepo, "create">;
    request(
      context: ComputerRunContext,
      ...args: Tail<Parameters<ApprovalService["request"]>>
    ): ReturnType<ApprovalService["request"]>;
    resolve: ApprovalService["resolve"];
    refuseSpoken: ApprovalService["refuseSpoken"];
    pauseExpiredChat: ApprovalService["pauseExpiredChat"];
  };
  connectionRestriction(
    context: ComputerRunContext,
    tool: string,
    canonicalApps: readonly string[],
  ): string | undefined;
  permissionScope(context: ComputerRunContext): string | undefined;
  isYolo(context: ComputerRunContext): boolean;
  /** Whether the person whose message started this run is there to answer a card. */
  attended(context: ComputerRunContext): boolean;
  /** Whether another Bot or somebody outside started this run. */
  startedByOthers(context: ComputerRunContext): boolean;
  /** Whether the person asked for this themselves, typed or spoken; a routine is not that. */
  ownRequest(context: ComputerRunContext): boolean;
  /** One card for one outward step; the run waits for the person's answer. */
  askOutward: import("./outward-wait.ts").AskOutward;
  grants(botId: string, context: ComputerRunContext): Grant[];
  evaluate(
    context: ComputerRunContext,
    call: { tool: string; apps: string[]; coordinates: boolean; always: ComputerApp[] },
    signal: AbortSignal,
  ): Promise<PolicyResult>;
  preauthorized(context: ComputerRunContext, ids: string[], coordinates: boolean): boolean;
  /** Remember specific apps into this routine's per-app pre-authorizations (never coordinates). */
  rememberPreauth?(context: ComputerRunContext, ids: string[], approvalId: string): void;
  /** Record allowed per-app computer use during a routine's first run / trial. */
  recordAllowed?(context: ComputerRunContext, ids: string[]): void;
  /** Record a non-rememberable computer operation (e.g. coordinates) during a routine's first run. */
  recordNonRememberable?(
    context: ComputerRunContext,
    op: import("@pibot/protocol-base").RoutineNonRememberableOp,
  ): void;
  /** Record a computer step blocked when its approval timed out in a routine run. */
  recordBlockedStep?(
    context: ComputerRunContext,
    step: Omit<
      import("@pibot/protocol-base").RoutineBlockedStep,
      "id" | "status" | "rerunRoutineRunId" | "resolvedAt"
    >,
  ): void;
  source(context: ComputerRunContext): { conversationId?: string };
  onYoloEnabled(conversationId: string, listener: () => void): () => void;
  permissionsChanged(groupId: string): Promise<void>;
  shareScreenshot?(
    context: ComputerRunContext,
    name: string,
    image: import("@pibot/protocol-base").ImageContent,
  ): Promise<string | undefined>;
  observeStep(context: ComputerRunContext, step: ComputerStep, sharedPath?: string): void;
  abortRun(runId: string): Promise<void>;
  /** Speech waiting behind this run is not to start after the person stopped the computer. */
  withdrawSpoken?(runId: string): Promise<void>;
  providerName(botId: string): string | null;
}
export interface ComputerGrantPort {
  authorize(
    context: ComputerRunContext,
    call: LocalToolCall,
    signal: AbortSignal,
  ): Promise<{ allow: boolean; reason?: string; reasonCode?: string; yolo?: "normal" | "danger" }>;
  /** Resolved app display names held by this run's current grant (for step summaries). */
  grantedApps?(runId: string): readonly ComputerApp[];
  release(runId: string): Promise<void>;
  drained(runId: string): void;
  resolveForYolo(approval: Approval): Promise<unknown>;
  runs: { releaseForYolo(): Promise<void>; guard: { changed(): void } };
  isIdle(): boolean;
  dispose(): void;
}
export interface ComputerStepsPort {
  record(context: ComputerRunContext, input: ComputerStepInput): Promise<ComputerStep | undefined>;
  dispose(): Promise<void>;
}
export interface ComputerToolRun {
  context: ComputerRunContext;
  approveFile(path: string, signal: AbortSignal): Promise<string | undefined>;
}
/** Engine consumers never receive services, grant tokens, foreground lock objects or repositories. */
export interface ComputerUsePort {
  /**
   * Only the exact task root can be addressed from a dispatch receipt. A new hold has a new
   * identity, so a correction awaiting admission cannot undo a later pause. Null means free,
   * undefined means the task cannot be controlled here. Tokens never leave the brain.
   */
  waitForDispatch?(runId: string, signal: AbortSignal): Promise<void> | undefined;
  taskHold?(botId: string, runId: string, action?: "pause" | "resume"): symbol | null | undefined;
  appChoices?: {
    has(runId: string): boolean;
    close(runId: string): void;
    ended(runId: string): void;
    /** The window that shows the choices is gone. */
    stop(): void;
    userMessage(conversationId: string): void;
  };
  grants: ComputerGrantPort;
  steps: ComputerStepsPort;
  cancel(): void;
  execute(
    run: ComputerToolRun,
    prepared: { call: LocalToolCall; cwd: string },
    input: ComputerInput,
    signal: AbortSignal,
  ): Promise<LocalToolResult>;
  /**
   * Starts a plan whose call the model is still writing: steps are handed over as they are read
   * and run under the same per-step gate as any plan; `execute` for the finished call returns its
   * report. `fail` ends it when that call never comes; `broken` as well, and waits for what its
   * steps did (undefined: nothing went out). Until `told`, the next computer step tells it.
   */
  planStream?(
    run: ComputerToolRun,
    prepared: { call: LocalToolCall; cwd: string },
    head: { app: string; window?: string },
  ): {
    step(step: unknown): void;
    fail(): void;
    broken(): Promise<{ text: string; told(): void } | undefined>;
  };
  /**
   * Before any tool call that changes something: waits while the person is talking to this Bot.
   * Then the text to answer with instead, when they said something the model has not read, or
   * asked to pause. After words that were lost such steps wait until the person adds to the task or
   * tells it to go on: no page and no command says reliably that it sends, buys or deletes nothing.
   * After a mere "um" only a `step` that goes outside or cannot
   * be undone waits. Returns at once, without a look at anything, for a person who only types.
   */
  afterSpeech?(
    context: ComputerRunContext,
    signal: AbortSignal,
    step?: "ordinary" | "outward" | { press: { role: string; name?: string }; wrote: boolean },
  ): Promise<string | undefined>;
  /** The same at once, for what goes out without the model: such a step is left undone. */
  waitsForWords?(context: Pick<ComputerRunContext, "botId" | "runId">): boolean;
  /** The same for a click of the person's own: only while they speak or have asked it to wait. */
  speaking?(context: Pick<ComputerRunContext, "botId" | "runId">): boolean;
  /** Detect a whole utterance between two checks of the same pending send. */
  speechRevision?(context: Pick<ComputerRunContext, "botId" | "runId">): number;
  /** Whether the message is a fixed command to open one installed app. */
  opensApp?(context: ComputerRunContext, message: string, signal: AbortSignal): Promise<boolean>;
  /** The one step a fixed command stands for ("scroll down"), or undefined to ask the model. */
  instantStep?(
    context: ComputerRunContext,
    message: string,
    signal: AbortSignal,
    /** `spoken`: said in conversation mode at this computer. */
    options?: { spoken?: boolean },
  ): Promise<
    | {
        tool: "open_app" | "keys";
        input: Record<string, unknown>;
        said: string;
        overtaken?: string;
        behind?: string;
        unsure?: string;
        done?(): boolean;
      }
    | undefined
  >;
  /** The windows a desktop task starts from, or undefined when the run should start without. */
  firstView?(
    context: ComputerRunContext,
    message: string,
    signal: AbortSignal,
    options?: {
      /** One ui_tree call for an app through the run's gate; given when asking first is on. */
      ask?(
        app: string,
      ): Promise<{ allowed: boolean; reason?: string; text?: string; failed?: boolean }>;
    },
  ): Promise<{ view?: string; declined?: { app: string; answered: boolean } } | undefined>;
}

export interface ComputerPrepared {
  call: LocalToolCall;
  cwd: string;
}
