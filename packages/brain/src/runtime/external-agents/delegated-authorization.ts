import type { LocalToolCall } from "@pibot/agent";
import type { SandboxBlock } from "@pibot/execution";
import {
  applyWindowsCommandConsent,
  explainPolicyResult,
  type PolicyResult,
  SPOKEN_SCRIPT_CONFIRM,
  WINDOWS_READ_ONLY,
  WINDOWS_REQUIRES_APPROVAL,
  YOLO_NOT_COVERED,
} from "@pibot/policy";
import type { ApprovalFact } from "@pibot/protocol-base";
import { SettingsRepo } from "@pibot/storage";
import { auditAutoAllow } from "../../core/auto-allow.ts";
import type { ToolRunContext } from "../../core/local-types.ts";
import { runYolo } from "../../core/yolo.ts";
import type { LocalService } from "../../local-service.ts";
import { approvedUnchanged, prepareTool, toolFingerprint } from "../tools/local-prepare.ts";
import { SandboxBlockRegistry } from "../tools/outside-sandbox.ts";
import { markSandboxRerun, recordSandboxNotices } from "../tools/sandbox-notices.ts";
import { asksEachTime, refusedInSpokenTask } from "../tools/spoken-command.ts";
import { refuseDelegated, requiresOutsideExecution } from "./delegated-boundary.ts";

export interface DelegatedDecision {
  allowed: boolean;
  /** Fixed reason code for the audit and the agent's step; never display text. */
  reason: string;
}

function requestedFacts(call: LocalToolCall, result: PolicyResult): ApprovalFact[] {
  const path = typeof call.input.path === "string" ? call.input.path : undefined;
  const command = typeof call.input.command === "string" ? call.input.command : undefined;
  return result.facts.map((fact) => {
    if (fact.kind !== "read" && fact.kind !== "write") return fact;
    if (path && fact.value === result.path?.path) return { ...fact, value: path };
    // realpath resolves /proc/self in the brain, although the agent executes in its own process.
    // Only restore a spelling actually present in this request; never rewrite policy facts.
    const prefix = `/proc/${process.pid}/`;
    const original = fact.value.startsWith(prefix)
      ? `/proc/self/${fact.value.slice(prefix.length)}`
      : undefined;
    return original && command?.includes(original) ? { ...fact, value: original } : fact;
  });
}

/**
 * An external agent runs its own tools, but whenever it asks first
 * (`session/request_permission`) the answer goes through Pi Bot's ordinary gate. The action is
 * judged as the Pi Bot tool it resembles (a command as `run_command`, an edit as `write_file`,
 * …), so the Bot's permission levels, remembered grants, YOLO limits, danger rules, the card and
 * the audit are exactly those of a Pi Bot Bot doing the same thing. Pi Bot only answers: the
 * agent performs the action itself, inside the agent's outer sandbox (none on Windows).
 */
export async function authorizeDelegatedAction(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
  options: {
    /** No Pi Bot sandbox around the agent; a command cannot be allowed silently. */
    unisolated: boolean;
    /** Managed Codex asks for commands even when ordinary read-only calls would pass. */
    confirmReadOnlyCommand?: boolean;
    signal: AbortSignal;
    title(language: "zh" | "en"): string;
    inspectOnly?: boolean;
    allowRemember?: boolean;
    /** The delegating Bot's run, whose topic shows the card (see `cardScope`). */
    cardContext?: ToolRunContext;
  },
): Promise<DelegatedDecision> {
  const { signal } = options;
  const judge = async () => {
    const prepared = await prepareTool(
      local,
      { ...context, signal, delegatedHumanApproval: true },
      call,
      signal,
    );
    let result = prepared.result;
    if (options.unisolated && new SettingsRepo(local.deps.db).get().strictSandbox)
      result = refuseDelegated(result, "outside_sandbox_strict");
    if (result.decision !== "deny" && requiresOutsideExecution(result))
      result = refuseDelegated(result, "agent_isolation_required");
    if (result.decision !== "deny" && call.tool === "run_command") {
      if (options.unisolated && result.reason === WINDOWS_READ_ONLY) {
        result = explainPolicyResult(
          { ...result, decision: "ask", reason: WINDOWS_REQUIRES_APPROVAL },
          "boundary",
          WINDOWS_REQUIRES_APPROVAL,
        );
      } else if (options.unisolated) {
        result =
          local.deps.platform === "win32"
            ? applyWindowsCommandConsent(result, false)
            : explainPolicyResult(
                {
                  ...result,
                  decision: "ask",
                  reason: "external_agent_unisolated",
                  canRemember: false,
                },
                "boundary",
                "external_agent_unisolated",
              );
      } else if (
        options.confirmReadOnlyCommand &&
        result.decision === "allow" &&
        result.reason === "readonly_command"
      ) {
        result = explainPolicyResult(
          { ...result, decision: "ask", reason: "permission_ask" },
          "level",
          "permission_ask",
        );
      }
    }
    // The agent's own command must not become the way around the card of a message asked for by voice.
    const { db } = local.deps;
    if (result.decision !== "deny" && refusedInSpokenTask(db, context.runId, call))
      result = refuseDelegated(result, "spoken_task_command");
    if (result.decision !== "deny" && asksEachTime(db, context.runId, call)) {
      if (result.decision === "allow")
        result = explainPolicyResult(
          { ...result, decision: "ask", reason: SPOKEN_SCRIPT_CONFIRM },
          "boundary",
          SPOKEN_SCRIPT_CONFIRM,
        );
      result = { ...result, canRemember: false };
      delete result.grantScope;
    }
    const scope = result.grantScope;
    // Keep the ordinary exact policy scopes. A broad web-read grant, an external folder,
    // or a command without a topic or with network access cannot be remembered here.
    const canRemember =
      options.allowRemember !== false &&
      !options.unisolated &&
      !options.cardContext &&
      (scope?.kind === "domain" ||
        (scope?.kind === "folder" && !!result.path?.root) ||
        (scope?.kind === "workplace" && !!scope.topicId) ||
        (scope?.kind === "programs" && !!scope.topicId && result.analysis?.network === false));
    if (!canRemember) {
      result = { ...result, canRemember: false };
      delete result.grantScope;
    }
    return { prepared, result };
  };
  const decided = (result: PolicyResult): DelegatedDecision | undefined => {
    if (result.decision === "deny") return { allowed: false, reason: result.reason };
    if (result.decision === "allow") {
      auditAutoAllow(local, context, call, result);
      return { allowed: true, reason: result.reason };
    }
    return undefined;
  };
  if (options.inspectOnly) {
    const { result } = await judge();
    return { allowed: result.decision !== "deny", reason: result.reason };
  }
  // Settled without a card: no need to wait behind another request.
  const settled = decided((await judge()).result);
  if (settled) return settled;
  const isolation =
    options.unisolated && call.tool === "run_command" && local.deps.platform === "win32"
      ? { available: false, reason: "windows_unisolated" }
      : { available: !options.unisolated };
  const scope = {
    ...cardScope(context, options.cardContext, signal),
    auditSource: "external_agent" as const,
    delegatedHumanApproval: true as const,
  };
  return queuedCard(local, scope, async () => {
    const { prepared, result } = await judge();
    const alreadyDecided = decided(result);
    if (alreadyDecided) return alreadyDecided;
    const fingerprint = toolFingerprint(prepared);
    const evaluate = async () => {
      const next = await judge();
      if (next.result.decision === "deny") return next.result;
      if (!approvedUnchanged(next.prepared, prepared, fingerprint))
        return refuseDelegated(next.result, "changed");
      return next.result;
    };
    const status = await local.approvals.request(
      scope,
      call,
      result,
      isolation,
      evaluate,
      undefined,
      undefined,
      undefined,
      {
        title: options.title,
        facts: requestedFacts(call, result),
        ...ownTurnWait(context, options.cardContext),
      },
    );
    if (status !== "allowed") return { allowed: false, reason: status };
    scope.signal.throwIfAborted();
    const current = await evaluate();
    scope.signal.throwIfAborted();
    return current.decision === "deny"
      ? { allowed: false, reason: current.reason }
      : { allowed: true, reason: "approved" };
  });
}

export interface DelegatedReach {
  /** Files the command changes outside the agent's folders. */
  outsideWrites: readonly string[];
  /** Websites the command names that the agent's own sandbox does not let through. */
  domains: readonly string[];
}

/** The agent sandbox proxy's rule: `*.name` covers subdomains only, anything else one exact host. */
function agentAllows(host: string, allowlist: readonly string[]) {
  const name = host.toLowerCase().replace(/\.$/, "");
  return allowlist.some((entry) => {
    const allowed = entry.toLowerCase();
    return allowed.startsWith("*.") ? name.endsWith(allowed.slice(1)) : name === allowed;
  });
}

/**
 * What a command reaches that a sandboxed agent's own terminal cannot, as Pi Bot's own command
 * policy sees it: files outside the agent's folders, and websites outside the network allowlist
 * its sandbox was launched with. That sandbox is fixed at launch, so allowing the agent's request
 * would only let it fail; Pi Bot runs such a command itself instead (owner 2026-12-02). Both are
 * empty when the command stays inside or policy refuses it outright. A command whose websites
 * are unknown is not counted: there is nothing to name on a card or to limit the run to.
 */
export async function delegatedCommandReach(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
  /** Undefined: the caller does not know the agent's allowlist, so websites are not counted. */
  agentNetwork: readonly string[] | undefined,
  signal: AbortSignal,
): Promise<DelegatedReach> {
  if (call.tool !== "run_command") return { outsideWrites: [], domains: [] };
  const { result } = await prepareTool(
    local,
    { ...context, signal, delegatedHumanApproval: true },
    call,
    signal,
  );
  if (result.decision === "deny") return { outsideWrites: [], domains: [] };
  const domains =
    agentNetwork && result.analysis?.network
      ? [...new Set(result.analysis.domains)].filter((domain) => !agentAllows(domain, agentNetwork))
      : [];
  return { outsideWrites: result.outsideWrites ?? [], domains };
}

/**
 * Whether a file change a sandboxed agent asks for lands outside the agent's folders, where its
 * own process cannot write whatever a card allows (the sandbox is fixed at launch). False when
 * policy refuses the change outright: the ordinary gate then refuses it with its own reason.
 */
export async function delegatedWriteOutside(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
  signal: AbortSignal,
): Promise<boolean> {
  if (call.tool !== "write_file") return false;
  const { result } = await prepareTool(
    local,
    { ...context, signal, delegatedHumanApproval: true },
    call,
    signal,
  );
  return result.decision !== "deny" && !!result.path && !result.path.root;
}

/**
 * A failed command is safe to replay only when the denial names network access and the
 * ordinary gate can prove the command read-only. Never infer a writable path or widen
 * a running agent's sandbox from a tool's claimed output.
 */
export async function recordDelegatedSandboxBlock(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
  block: SandboxBlock,
  signal: AbortSignal,
  agentNetwork?: readonly string[],
): Promise<{
  noticed: boolean;
  rerun?: { networkOnly: true };
  finish?: (outcome: "done" | "failed" | "refused") => void;
}> {
  const { command, cwd } = call.input;
  if (call.tool !== "run_command" || typeof command !== "string" || typeof cwd !== "string")
    return { noticed: false };
  const prepared = await prepareTool(
    local,
    { ...context, signal, delegatedHumanApproval: true },
    call,
    signal,
  );
  context.sandboxBlocks ??= new SandboxBlockRegistry();
  recordSandboxNotices(local, context, prepared, block, undefined, false);
  const noticed = !!context.conversationId;
  const { result } = prepared;
  if (
    result.decision === "deny" ||
    requiresOutsideExecution(result) ||
    new SettingsRepo(local.deps.db).get().strictSandbox ||
    (local.deps.platform !== "darwin" && local.deps.platform !== "linux") ||
    !agentNetwork ||
    !block.items.length ||
    block.items.some((item) => {
      const host = item.networkDomain;
      return (
        item.kind !== "network" ||
        !host ||
        agentAllows(host, agentNetwork) ||
        !result.analysis?.domains.includes(host)
      );
    }) ||
    !result.analysis?.readonly ||
    result.analysis.incomplete ||
    result.analysis.writes.length ||
    !result.analysis.domains.some((domain) => !agentAllows(domain, agentNetwork))
  )
    return { noticed };
  return {
    noticed,
    rerun: { networkOnly: true },
    finish: (outcome) => markSandboxRerun(local, context, { command, cwd }, prepared.cwd, outcome),
  };
}

/**
 * An agent request Pi Bot cannot map to one of its tools (mode switches, the agent's own MCP
 * tools, unknown kinds) always asks a person: there is no policy to judge it by, so neither a
 * remembered grant nor YOLO answers it.
 */
export async function askForUnmappedAction(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
  options: {
    signal: AbortSignal;
    title(language: "zh" | "en"): string;
    detail: string;
    cwd?: string;
    unisolatedCommand?: boolean;
    cardContext?: ToolRunContext;
  },
): Promise<DelegatedDecision> {
  const windowsDirectRun = options.unisolatedCommand && local.deps.platform === "win32";
  const reason = windowsDirectRun ? WINDOWS_REQUIRES_APPROVAL : "external_agent_request";
  const result: PolicyResult = explainPolicyResult(
    {
      decision: "ask",
      reason,
      risk: "normal",
      category: "run_command",
      facts: [
        ...(options.detail
          ? [{ kind: "warning" as const, value: options.detail.slice(0, 500) }]
          : []),
        ...(options.cwd ? [{ kind: "cwd" as const, value: options.cwd }] : []),
      ],
      canRemember: false,
      // YOLO does not answer it (nothing to judge it by); the card says so first.
      explanation: runYolo(local, context)
        ? [{ axis: "yolo", code: YOLO_NOT_COVERED, effect: "ask" }]
        : [],
    },
    "boundary",
    reason,
  );
  const scope = {
    ...cardScope(context, options.cardContext, options.signal),
    auditSource: "external_agent" as const,
    delegatedHumanApproval: true as const,
  };
  const evaluate = () =>
    new SettingsRepo(local.deps.db).get().strictSandbox
      ? refuseDelegated(result, "outside_sandbox_strict")
      : result;
  return queuedCard(local, scope, async () => {
    const current = evaluate();
    if (current.decision === "deny") return { allowed: false, reason: current.reason };
    const status = await local.approvals.request(
      scope,
      call,
      current,
      windowsDirectRun ? { available: false, reason: "windows_unisolated" } : { available: true },
      async () => evaluate(),
      undefined,
      undefined,
      undefined,
      { title: options.title, ...ownTurnWait(context, options.cardContext) },
    );
    if (status !== "allowed") return { allowed: false, reason: status };
    scope.signal.throwIfAborted();
    const after = evaluate();
    return after.decision === "deny"
      ? { allowed: false, reason: after.reason }
      : { allowed: true, reason: "approved" };
  });
}

const OWN_TURN_WAIT_MS = 86_400_000;

/**
 * A Pi Bot run pauses on an unanswered card and continues from the late answer. An agent cannot be
 * resumed that way, but it waits inside its own request, so the card stays open as long as a
 * routine's does instead of being refused while the person is away. A hand-off keeps the usual
 * wait (it holds up the delegating run), and a routine has its own.
 */
function ownTurnWait(context: ToolRunContext, card: ToolRunContext | undefined) {
  return card || context.routineRunId ? {} : { waitMs: OWN_TURN_WAIT_MS };
}

/**
 * A run shows one pending card at a time (the approvals table allows one per run and topic), and
 * Pi Bot's own steps wait for theirs in this run's approval queue. An agent's request waits in the
 * same queue: asked while another card of the run was open (Pi Bot's offer to rerun the agent's
 * blocked command), creating its card failed and the request was refused without one.
 */
function queuedCard<T>(local: LocalService, scope: ToolRunContext, card: () => Promise<T>) {
  return local.approvals.serial(scope.runId, scope.signal, card);
}

/**
 * An agent working on a hand-off from another Bot asks in the topic it was handed the
 * work from, so the person who is watching that topic answers it. The decision above was made on
 * the agent's own context (its permissions and folders); only the card moves. It never remembers
 * a grant (the delegating Bot's grants are not the agent's) and never pauses the delegating run:
 * an unanswered card simply refuses this one request.
 */
function cardScope(
  context: ToolRunContext,
  card: ToolRunContext | undefined,
  signal: AbortSignal,
): ToolRunContext {
  if (!card) return { ...context, signal };
  const { pauseForApproval: _pause, ...rest } = card;
  return { ...rest, signal: AbortSignal.any([signal, card.signal]) };
}
