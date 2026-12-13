import type { GroupVerification } from "@pibot/protocol-base";
import type { GroupWorkflowStepRecord, StoredToolCall } from "@pibot/storage";
import type { GroupService } from "./group-service.ts";

/*
 * A verdict step judges work it did not watch. Its reviewer reported FAIL because the members'
 * `git status` output and exit codes were nowhere in the delivery records (acceptance on Windows
 * and Mac). Pi Bot already records every run_command a member ran (tool calls and the run's log);
 * the git and verification commands among them go into the verifier's brief: the command, the
 * exit code and a bounded, redacted tail of the output. No model call, no new command.
 */

// Version control, package scripts and common test runners: the commands a verdict cites, also
// after `cd x &&` or `Set-Location x;` (how members usually reach a worktree).
const VERIFYING =
  /(?:^|[;&|]\s*)(?:git|pnpm|npm|npx|yarn|bun|node|deno|python3?|py|pytest|uv|cargo|go|make|tsc|vitest|jest|dotnet|mvn|gradle|gradlew|ctest|swift|ruby|bundle|rake|php|composer)(?:\.exe|\.cmd)?(?=\s|$)/iu;
const STEPS = 4;
const PER_STEP = 4;
const RUNS = 20;
const COMMAND_CHARS = 200;
const TAIL_LINES = 15;
const TAIL_CHARS = 1200;
/** Pages of the run log read when looking for a command's segment (256 KiB each). */
const LOG_PAGES = 4;
const MARKER = "\n[PiBot command start] ";

export interface UpstreamCommand {
  stepId: string;
  command: string;
  status: string;
  exitCode: number | null;
  finishedAt: string | null;
  /** Last lines of the command's own output, already redacted; absent when not recorded. */
  outputTail?: string;
}

const clean = (value: string) =>
  [...value]
    .map((character) =>
      character === "\n" || character === "\t" || character.charCodeAt(0) >= 32 ? character : " ",
    )
    .join("");

function tail(text: string) {
  const lines = clean(text).replace(/\s+$/u, "").split("\n").slice(-TAIL_LINES).join("\n");
  return lines.length > TAIL_CHARS ? `…${lines.slice(-(TAIL_CHARS - 1))}` : lines;
}

const END_MARKER = "\n[PiBot command end] ";

/** Each command's output in a log, in the order written, with the tool call its marker names. */
function segments(log: string): { toolCallId: string; output: string }[] {
  const parts = `\n${log}`.split(MARKER).slice(1);
  return parts.map((part) => {
    const newline = part.indexOf("\n");
    const header = newline < 0 ? part : part.slice(0, newline);
    let toolCallId = "unavailable";
    try {
      const parsed: unknown = JSON.parse(header);
      if (parsed && typeof parsed === "object" && "toolCallId" in parsed)
        toolCallId = String(parsed.toolCallId);
    } catch {
      // A marker cut off by the page limit names no call; its output still keeps its position.
    }
    const body = newline < 0 ? "" : part.slice(newline + 1);
    const end = body.indexOf(END_MARKER);
    return { toolCallId, output: end < 0 ? body : body.slice(0, end) };
  });
}

/**
 * The output of one call: by the call id its marker names, else by position when every command
 * written to this log is accounted for (provider call ids with "|" are logged as "unavailable").
 */
function outputOf(
  written: readonly { toolCallId: string; output: string }[],
  calls: readonly StoredToolCall[],
  call: StoredToolCall,
): string | undefined {
  const named = written.findLast((segment) => segment.toolCallId === call.toolCallId);
  if (named) return named.output;
  const sameLog = calls.filter((item) => item.logPath === call.logPath);
  if (sameLog.length !== written.length) return undefined;
  const index = sameLog.findIndex((item) => item.id === call.id);
  return index < 0 ? undefined : written[index]?.output;
}

async function readLog(
  service: GroupService,
  runId: string,
  toolCallId: string,
  signal: AbortSignal,
) {
  let text = "";
  let offset: number | null = 0;
  for (let page = 0; page < LOG_PAGES && offset !== null; page++) {
    signal.throwIfAborted();
    const read: { text: string; nextOffset: number | null } = await service.deps.local.logs.read(
      { runId, toolCallId, offset },
      signal,
    );
    text += read.text;
    offset = read.nextOffset;
  }
  return segments(text);
}

/**
 * The runs whose commands a verdict step should see: its passed dependencies, and for a check plan
 * the implementation runs it was made for (they sit in another plan, so no dependsOn reaches them).
 */
export function commandSources(
  dependencies: readonly string[],
  states: ReadonlyMap<string, GroupWorkflowStepRecord>,
  implementation: GroupVerification | undefined,
): { stepId: string; runId: string }[] {
  const sources = dependencies.flatMap((stepId) => {
    const state = states.get(stepId);
    return state?.status === "passed" && state.executionRunId
      ? [{ stepId, runId: state.executionRunId }]
      : [];
  });
  if (implementation)
    sources.push(
      ...(implementation.sources ?? [{ stepId: "source", runId: implementation.sourceRunId }]).map(
        ({ stepId, runId }) => ({ stepId, runId }),
      ),
    );
  return sources.slice(0, STEPS);
}

export async function recordedUpstreamCommands(
  service: GroupService,
  groupId: string,
  sources: readonly { stepId: string; runId: string }[],
  signal: AbortSignal,
): Promise<UpstreamCommand[]> {
  const redact = (value: string) => service.deps.redactor.redact(value);
  const found: { stepId: string; runId: string; call: StoredToolCall; calls: StoredToolCall[] }[] =
    [];
  for (const source of sources.slice(0, STEPS)) {
    const stepId = source.stepId;
    const run = service.runs.get(source.runId);
    if (run?.groupId !== groupId) continue;
    // A step's continuations are runs of the same task; newest first, a few per step.
    const picked: typeof found = [];
    const runIds = run.taskId ? service.runs.taskRunIds(run.taskId, RUNS).reverse() : [run.id];
    for (const runId of runIds) {
      const recent = service.deps.local.tools.recentForRun(runId, "run_command", 50);
      // Oldest first, so positions match the order commands were written to their log; a run with
      // more commands than listed cannot be matched by position.
      const calls = recent.total <= recent.calls.length ? [...recent.calls].reverse() : [];
      for (const call of recent.calls) {
        const command = call.summary.replace(/^run_command:\s*/u, "").trim();
        if (!VERIFYING.test(command) || call.status === "running" || call.status === "pending")
          continue;
        picked.push({ stepId, runId, call, calls });
        if (picked.length >= PER_STEP) break;
      }
      if (picked.length >= PER_STEP) break;
    }
    found.push(...picked.reverse());
  }
  const logs = new Map<string, Promise<{ toolCallId: string; output: string }[]>>();
  const result: UpstreamCommand[] = [];
  for (const { stepId, runId, call, calls } of found) {
    let outputTail: string | undefined;
    if (call.logPath) {
      const key = `${runId}\0${call.logPath}`;
      let log = logs.get(key);
      if (!log) {
        log = readLog(service, runId, call.toolCallId, signal);
        logs.set(key, log);
      }
      try {
        const output = outputOf(await log, calls, call);
        if (output !== undefined) outputTail = tail(output);
      } catch {
        // A pruned, moved or unreadable log only leaves this command without its output; the
        // command and exit code still come from the tool record.
        signal.throwIfAborted();
      }
    }
    const command = clean(redact(call.summary.replace(/^run_command:\s*/u, "").trim())).replace(
      /\s+/gu,
      " ",
    );
    result.push({
      stepId,
      command: command.length > COMMAND_CHARS ? `${command.slice(0, COMMAND_CHARS - 1)}…` : command,
      status: call.status,
      exitCode: call.exitCode,
      finishedAt: call.finishedAt,
      ...(outputTail ? { outputTail } : {}),
    });
  }
  return result;
}
