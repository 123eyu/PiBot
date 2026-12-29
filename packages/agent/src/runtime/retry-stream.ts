// Preserve streamed output and request accounting across bounded retries.
import { setTimeout as wait } from "node:timers/promises";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Model,
  ProviderResponse,
  ToolCall,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import {
  AgentError,
  agentHttpStatus,
  isRouteFailure,
  mapAgentError,
  providerModelLimit,
  transientRequestError,
} from "../core/errors.ts";
import type { ToolSetSnapshot } from "../core/types.ts";
import { knownRate } from "./memory-draft.ts";
import type { RequestAccounting } from "./request-observer.ts";
import { CONNECTION_RETRY_DELAYS, RequestRecovery, type RequestRetry } from "./request-recovery.ts";

type ResponseStream = AsyncIterable<AssistantMessageEvent> & {
  result(): Promise<AssistantMessage>;
};

export function hasOutput(message: AssistantMessage): boolean {
  return message.content.some((part) => {
    if (part.type === "toolCall") return true;
    if (part.type === "text") return !!(part.text.length || part.textSignature?.length);
    // Responses can deliver encrypted reasoning without any visible thinking text.
    return !!(part.thinking.length || part.thinkingSignature?.length);
  });
}

/**
 * How often one response may be re-requested after the stream dropped mid-way. The
 * dropped part is billed, so this stays small; it shares the run's connection allowance too.
 */
const MID_STREAM_RETRIES = 2;

/** How often a request that got no answer at all is cancelled and sent again. */
export const UNANSWERED_RETRIES = 2;

/**
 * How long a request may stay without the first piece of its answer. Only for routes known to
 * answer at once: elsewhere a model may think, load or queue for minutes without a word.
 */
export interface AnswerLimit {
  ms: number;
  /** Asked when the time is up: the request may have moved to a route that needs longer. */
  applies(): boolean;
  /** After the last silent attempt the request goes once more, over a slower route: its limit. */
  otherRouteMs?: number;
}

/** Fixed text (prompt cache): the dropped response was never shown and none of it ran. */
export const DROPPED_RESPONSE_HINT =
  "[Pi Bot connection retry] 上一次回复在传输中断线，已丢弃，其中的工具调用都没有执行。请重新生成；写大文件时分成几次较小的写入，断线时损失更少。 / The connection dropped while your previous response was streaming; it was discarded and none of its tool calls ran. Generate it again; write large files in several smaller writes so a drop loses less.";

/**
 * The text the user already saw, as a finished reply the next request can continue. Reasoning
 * and half-streamed tool calls are dropped (none of them ran), and so are provider item ids: a
 * replayed id without its reasoning item would be rejected.
 */
function keptReply(message: AssistantMessage): AssistantMessage | undefined {
  const content = message.content.flatMap((part) =>
    part.type === "text" && part.text.trim() ? [{ type: "text" as const, text: part.text }] : [],
  );
  if (!content.length) return undefined;
  const { errorMessage: _error, diagnostics: _diagnostics, ...rest } = message;
  return { ...rest, content, stopReason: "length" };
}

/**
 * A reply that broke off after steps of its first tool call had run, as the call that did run: up
 * to that call as it came, the call with those steps alone. The run answers it with what they did.
 */
function ranReply(
  message: AssistantMessage,
  index: number,
  ran: Record<string, unknown>,
): AssistantMessage | undefined {
  const part = message.content[index];
  if (part?.type !== "toolCall") return undefined;
  const { errorMessage: _error, diagnostics: _diagnostics, ...rest } = message;
  const { argumentsError: _arguments, ...call } = part;
  return {
    ...rest,
    content: [
      ...message.content.slice(0, index),
      { ...call, arguments: ran as ToolCall["arguments"] },
    ],
    stopReason: "toolUse",
  };
}

export function classified(error: unknown, status?: number, detail?: string): AgentError {
  const code = mapAgentError(error, status);
  return new AgentError(
    code === "internal" ? "provider_error" : code,
    status ?? agentHttpStatus(error),
    detail,
  );
}

export function failed(
  model: Model<Api>,
  error: unknown,
  partial?: AssistantMessage,
): AssistantMessage {
  const code = mapAgentError(error);
  const status = agentHttpStatus(error);
  // pi's overflow recovery matches text; preserve its fixed sentinel, never the raw diagnostic.
  const diagnostic =
    code === "context_overflow"
      ? "context length exceeded"
      : code === "internal"
        ? "provider_error"
        : code;
  // SDK diagnostic objects can include request bodies and headers even when errorMessage is safe.
  const { diagnostics: _diagnostics, ...fields } = partial ?? {};
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    timestamp: Date.now(),
    ...fields,
    stopReason: code === "aborted" ? "aborted" : "error",
    // SDK diagnostics can carry credentials; only fixed codes and the HTTP number survive.
    errorMessage: `${diagnostic}${status ? ` HTTP ${status}` : ""}`,
  };
}

/** The SDK persists the forwarded message itself. Account for raw usage before clamping this copy. */
function forSession(message: AssistantMessage): AssistantMessage {
  const { cost } = message.usage;
  const valid = (value: number) => Number.isFinite(value) && value >= 0;
  const partsValid = [cost.input, cost.output, cost.cacheRead, cost.cacheWrite].every(valid);
  if (partsValid && valid(cost.total)) return message;
  const providerTotal = cost.totalFromProvider === true && valid(cost.total);
  return {
    ...message,
    usage: {
      ...message.usage,
      cost: {
        input: knownRate(cost.input),
        output: knownRate(cost.output),
        cacheRead: knownRate(cost.cacheRead),
        cacheWrite: knownRate(cost.cacheWrite),
        total: partsValid || providerTotal ? knownRate(cost.total) : 0,
        ...(providerTotal ? { totalFromProvider: true } : {}),
      },
    },
  };
}

/** A connection normally ends with the stop itself; one that does not may not hold the run. */
const DEAF_MS = 1_000;

/** Fails a moment after `signal` ended, and never otherwise. `off` takes the wait back. */
export function stoppedLate(signal: AbortSignal | undefined) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isLate = false;
  /** The waits under way: a promise shared by all of them would keep each until the end. */
  const waiting = new Set<() => void>();
  const start = () => {
    timer = setTimeout(() => {
      isLate = true;
      for (const fail of waiting) fail();
    }, DEAF_MS);
  };
  if (signal?.aborted) start();
  else signal?.addEventListener("abort", start, { once: true });
  return {
    or: <T>(work: T | Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const fail = () => reject(signal?.reason);
        if (isLate) fail();
        else waiting.add(fail);
        Promise.resolve(work)
          .then(resolve, reject)
          .finally(() => waiting.delete(fail));
      }),
    off() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", start);
    },
  };
}

export async function* eventsOf<T>(
  stream: AsyncIterable<T>,
  or: <R>(work: R | Promise<R>) => Promise<R>,
): AsyncGenerator<T> {
  const events = stream[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await or(events.next());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    // Not waited for: a source that still owes an answer would hold this up again.
    void Promise.resolve(events.return?.()).catch(() => {});
  }
}

/** The wrapper owns stream consumption, accounting and backoff; SDK retries must stay off. */
export function retryStream(input: {
  waitForDispatch?(): Promise<void> | undefined;
  hasSteering?(): boolean;
  model: Model<Api>;
  signal?: AbortSignal;
  accounting: RequestAccounting;
  toolSet?: ToolSetSnapshot;
  answerLimit?: AnswerLimit;
  open(recovery: {
    hint?: string;
    /** Ends this attempt alone, or the whole run with it. */
    signal?: AbortSignal;
    /** How many attempts before this one got no answer. */
    unanswered: number;
    response(response: ProviderResponse): void;
  }): ResponseStream | Promise<ResponseStream>;
  describeFailure?(error: unknown): string | undefined;
  /**
   * Steps of a call can run while it is still being written. Ends them for a call that will never
   * be complete, waits for the one under way, and gives the call's arguments with the steps that
   * were read when any of them ran or may have; undefined when nothing of it did.
   */
  callBroken?(id: string): Promise<Record<string, unknown> | undefined>;
  /** Whether the last attempt used the normal route because the fast providers could not answer. */
  fastRoute?(): boolean;
  onLimit?(limit: { maxTokens: number }): void;
}) {
  const output = createAssistantMessageEventStream();
  const { model, signal, accounting } = input;
  const recovery = new RequestRecovery();
  const named = (error: AgentError) =>
    input.fastRoute?.() && isRouteFailure(error)
      ? new AgentError(error.code, error.httpStatus, error.providerDetail, error.retryAfterMs, true)
      : error;
  // Response streams are sequential within a run; successful later turns must clear old failures.
  accounting.responseError = undefined;
  accounting.interrupted = false;
  const stop = stoppedLate(signal);
  const pump = async () => {
    let limitRetried = false;
    let retry: RequestRetry | undefined;
    let partial: AssistantMessage | undefined;
    // pi pushes a message on every "start"; a retried attempt must keep updating that one.
    let started = false;
    // Visible reply text already went to the user; a regenerated reply would repeat it.
    let textShown = false;
    let midStreamRetries = 0;
    let regenerating = false;
    let unanswered = 0;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const held = input.waitForDispatch?.();
        if (held) await stop.or(held);
        signal?.throwIfAborted();
        const receipt = accounting.begin(model, "response", input.toolSet);
        let responseStatus: number | undefined;
        let observed = false;
        let result: AssistantMessage;
        let error: unknown;
        /** The first tool call of this attempt; only that one can run while it is written. */
        let begun: { id: string; index: number; reply: AssistantMessage } | undefined;
        let toolCommitted = false;
        recovery.resetResponse();
        const limit = input.answerLimit;
        const otherRouteMs = unanswered > UNANSWERED_RETRIES ? limit?.otherRouteMs : undefined;
        const silence = limit && new AbortController();
        const superseded = input.waitForDispatch && new AbortController();
        let shown = "";
        let cut: AssistantMessage | undefined;
        let silenceTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          const stream = await stop.or(
            receipt.send(() =>
              input.open({
                hint: recovery.hint,
                signal:
                  silence || superseded
                    ? AbortSignal.any(
                        [signal, silence?.signal, superseded?.signal].filter(
                          (s): s is AbortSignal => !!s,
                        ),
                      )
                    : signal,
                unanswered,
                response: (response) => {
                  responseStatus = response.status;
                  recovery.response(response);
                },
              }),
            ),
          );
          if (limit)
            silenceTimer = setTimeout(() => {
              if ((otherRouteMs || limit.applies()) && accounting.mayLeaveUnanswered())
                silence?.abort();
            }, otherRouteMs ?? limit.ms);
          for await (const event of eventsOf(stream, stop.or)) {
            // Cancelled: whatever still comes is not used, so nothing of it is shown or run.
            if (silence?.signal.aborted) break;
            // "start" is only the response's headers; anything else is the answer.
            if (event.type !== "start") clearTimeout(silenceTimer);
            // A provider may keep generating. Do not feed the SDK more text, tools
            // or a completed turn until the same task is resumed. Stop remains live.
            if (event.type !== "start" && event.type !== "error") {
              const barrier = input.waitForDispatch?.();
              if (barrier) await stop.or(barrier);
              signal?.throwIfAborted();
              // A steer admitted while held belongs to the same SDK run. End this
              // obsolete text response at its visible prefix so the agent consumes
              // the queued instruction next. A tool argument stream is not an
              // executed call. Drop pending arguments, but preserve completed
              // calls and ui_action plans which may already have run steps.
              if ((held || barrier) && !toolCommitted && input.hasSteering?.()) {
                const previous = event.type === "done" ? event.message : event.partial;
                cut = {
                  ...previous,
                  stopReason: "stop",
                  content: shown ? [{ type: "text", text: shown }] : [],
                };
                superseded?.abort();
                break;
              }
            }
            // A provider may attach its last usage only to the terminal event, even when result rejects.
            if (event.type === "error" || event.type === "done") {
              partial = event.type === "error" ? event.error : event.message;
              continue;
            }
            partial = event.partial;
            if (event.type === "toolcall_end") toolCommitted = true;
            if (event.type === "toolcall_start" && !begun) {
              const call = event.partial.content[event.contentIndex];
              if (call?.type === "toolCall" && call.name === "ui_action") toolCommitted = true;
              if (call?.type === "toolCall")
                begun = { id: call.id, index: event.contentIndex, reply: event.partial };
            } else if (begun) begun.reply = event.partial;
            // Even an empty tool-call start identifies model output; do not replay it.
            observed ||=
              event.type === "toolcall_start" ||
              event.type === "toolcall_end" ||
              ("delta" in event && event.delta.length > 0) ||
              hasOutput(event.partial);
            if (event.type === "start") {
              if (started) continue;
              started = true;
            }
            // The session's repeat guard reads reasoning deltas; a regenerated response repeats
            // the dropped one's reasoning by design. Its final message still carries all of it.
            if (regenerating && event.type.startsWith("thinking_")) continue;
            if (event.type === "text_delta" && event.delta.length > 0) {
              textShown = true;
              if (superseded) shown += event.delta;
            }
            output.push(event);
          }
          result =
            cut ??
            (silence?.signal.aborted
              ? failed(model, { name: "AbortError" })
              : await stop.or(stream.result()));
          if (result.stopReason === "error") error = result.errorMessage;
        } catch (caught) {
          error = caught;
          result = failed(model, signal?.aborted ? { name: "AbortError" } : caught, partial);
        } finally {
          clearTimeout(silenceTimer);
        }
        const silent = !!silence?.signal.aborted && !signal?.aborted;
        if (silent) {
          // The provider may have worked on it, and charged for it, all the same: settled without
          // usage it counts as a request whose use and cost are unknown.
          receipt.settle();
          const most = UNANSWERED_RETRIES + (limit?.otherRouteMs ? 1 : 0);
          if (unanswered < most) {
            unanswered++;
            retry = {
              kind: "connection",
              delayMs: 0,
              attempt: unanswered,
              maxAttempts: most,
            };
            accounting.onReconnect?.({
              type: "reconnect",
              phase: "start",
              attempt: retry.attempt,
              maxAttempts: retry.maxAttempts,
              delayMs: retry.delayMs,
              reason: "no_answer",
            });
            partial = undefined;
            continue;
          }
          error = new AgentError("provider_overloaded");
          result = failed(model, error);
        }
        observed ||= hasOutput(result);
        // On a 200 stream, a number from the error body is not the HTTP response status.
        const attemptError = error === undefined ? undefined : classified(error, responseStatus);
        const unbilled = receipt.settle(
          result,
          attemptError && { error: attemptError, outputObserved: observed },
        );
        if (begun && result.stopReason === "error" && !signal?.aborted && !accounting.blocked) {
          // Asking again as if nothing had happened would have its steps done twice.
          const ran = await stop.or(input.callBroken?.(begun.id));
          signal?.throwIfAborted();
          const reply = ran && ranReply({ ...begun.reply, usage: result.usage }, begun.index, ran);
          if (reply) {
            const call = reply.content[begun.index] as ToolCall;
            output.push({
              type: "toolcall_end",
              contentIndex: begun.index,
              toolCall: call,
              partial: reply,
            });
            const again = attemptError && !!transientRequestError(attemptError);
            const attempt = {
              attempt: Math.min(accounting.retryAttempts + 1, CONNECTION_RETRY_DELAYS.length),
              maxAttempts: CONNECTION_RETRY_DELAYS.length,
            };
            const delayMs = again ? (CONNECTION_RETRY_DELAYS[attempt.attempt - 1] as number) : 0;
            if (again) accounting.retryAttempts = attempt.attempt;
            accounting.onReconnect?.({
              type: "reconnect",
              phase: "start",
              ...attempt,
              delayMs,
              reason: "steps_ran",
              ...(attemptError?.httpStatus === undefined
                ? {}
                : { status: attemptError.httpStatus }),
            });
            retry = { kind: "connection", delayMs, ...attempt };
            await wait(delayMs, undefined, { signal });
            accounting.onReconnect?.({
              type: "reconnect",
              phase: "end",
              ...attempt,
              outcome: "done",
            });
            output.push({ type: "done", reason: "toolUse", message: forSession(reply) });
            return;
          }
        }
        // The one request over the other route is the last: the person has waited long enough.
        const lastChance = unanswered > UNANSWERED_RETRIES && !observed;
        const rateLimited =
          attemptError?.code === "rate_limited" && attemptError.httpStatus === 429;
        const recoveryRetry =
          result.stopReason === "error" && !lastChance && !signal?.aborted && !accounting.blocked
            ? recovery.next(result, rateLimited && unbilled, accounting.retryAttempts)
            : undefined;
        const transientRetry =
          !rateLimited &&
          !lastChance &&
          unbilled &&
          !accounting.blocked &&
          accounting.retryAttempts < CONNECTION_RETRY_DELAYS.length;
        const dropped =
          result.stopReason === "error" &&
          observed &&
          !unbilled &&
          !signal?.aborted &&
          !accounting.blocked &&
          !rateLimited &&
          !!transientRequestError(attemptError ?? result.errorMessage) &&
          midStreamRetries < MID_STREAM_RETRIES &&
          accounting.retryAttempts < CONNECTION_RETRY_DELAYS.length;
        const outputLimit =
          !limitRetried && result.stopReason === "error"
            ? providerModelLimit(error ?? result.errorMessage, model.maxTokens)
            : undefined;
        if (outputLimit && !signal?.aborted && !accounting.blocked) {
          limitRetried = true;
          input.onLimit?.(outputLimit);
          partial = undefined;
          continue;
        }
        const kept = dropped && textShown ? keptReply(result) : undefined;
        if (dropped && (kept || !textShown)) {
          // A relay dropping a long stream ended the whole run with `network` (6 runs in
          // the owner's logs, minutes of work lost). Nothing in an unfinished response ran, so
          // asking again replays no side effect.
          midStreamRetries++;
          const delayMs = CONNECTION_RETRY_DELAYS[accounting.retryAttempts] as number;
          accounting.retryAttempts++;
          const attempt = {
            attempt: accounting.retryAttempts,
            maxAttempts: CONNECTION_RETRY_DELAYS.length,
          };
          const status = attemptError?.httpStatus;
          accounting.onReconnect?.({
            type: "reconnect",
            phase: "start",
            ...attempt,
            delayMs,
            reason: kept ? "interrupted" : "regenerate",
            ...(status === undefined ? {} : { status }),
          });
          await wait(delayMs, undefined, { signal });
          if (kept) {
            // The shown text stays and ends this response; the run asks the model to continue it
            // in the same reply (chat-run), like a reply cut at the output limit.
            accounting.interrupted = true;
            accounting.onReconnect?.({
              type: "reconnect",
              phase: "end",
              ...attempt,
              outcome: "done",
            });
            output.push({ type: "done", reason: "length", message: forSession(kept) });
            return;
          }
          retry = { kind: "connection", delayMs, ...attempt };
          recovery.hint = DROPPED_RESPONSE_HINT;
          regenerating = true;
          partial = undefined;
          continue;
        }
        if (!signal?.aborted && (recoveryRetry || transientRetry)) {
          retry = recoveryRetry ?? {
            kind: "connection",
            delayMs: CONNECTION_RETRY_DELAYS[accounting.retryAttempts] as number,
            attempt: accounting.retryAttempts + 1,
            maxAttempts: CONNECTION_RETRY_DELAYS.length,
          };
          if (retry.kind === "connection") accounting.retryAttempts++;
          // Why it failed, as a code and HTTP status only (never provider text): without it the
          // log shows a run losing a minute to backoff with no cause.
          const status = attemptError?.httpStatus;
          accounting.onReconnect?.({
            type: "reconnect",
            phase: "start",
            attempt: retry.attempt,
            maxAttempts: retry.maxAttempts,
            delayMs: retry.delayMs,
            reason: retry.kind === "connection" ? attemptError?.code : retry.kind,
            ...(status === undefined ? {} : { status }),
          });
          await wait(retry.delayMs, undefined, { signal });
          partial = undefined;
          continue;
        }
        if (retry)
          accounting.onReconnect?.({
            type: "reconnect",
            phase: "end",
            attempt: retry.attempt,
            maxAttempts: retry.maxAttempts,
            outcome:
              signal?.aborted || result.stopReason === "aborted"
                ? "aborted"
                : result.stopReason === "error"
                  ? "error"
                  : "done",
          });
        // The allowance guards against a provider that stays down; once a response arrives,
        // the next drop starts from the short delay again instead of inheriting old attempts.
        if (result.stopReason !== "error" && result.stopReason !== "aborted")
          accounting.retryAttempts = 0;
        if (result.stopReason === "error" || result.stopReason === "aborted") {
          const cause = error ?? result.errorMessage;
          accounting.responseError =
            signal?.aborted || result.stopReason === "aborted"
              ? new AgentError("aborted")
              : named(classified(cause, responseStatus, input.describeFailure?.(cause)));
          const final = failed(model, accounting.responseError, result);
          output.push({
            type: "error",
            reason: final.stopReason === "aborted" ? "aborted" : "error",
            error: forSession(final),
          });
        } else if (result.stopReason === "pending") output.end(forSession(result));
        else output.push({ type: "done", reason: result.stopReason, message: forSession(result) });
        return;
      }
    } catch (error) {
      // Admission/settlement failures belong to the program, not the provider. The session's
      // existing programFailure gate must retain them even when SDK diagnostics are sanitized.
      if (!signal?.aborted) accounting.blocked ??= mapAgentError(error);
      if (retry)
        accounting.onReconnect?.({
          type: "reconnect",
          phase: "end",
          attempt: retry.attempt,
          maxAttempts: retry.maxAttempts,
          outcome: signal?.aborted ? "aborted" : "error",
        });
      accounting.responseError = classified(signal?.aborted ? { name: "AbortError" } : error);
      const final = failed(model, accounting.responseError, partial);
      output.push({
        type: "error",
        reason: final.stopReason === "aborted" ? "aborted" : "error",
        error: forSession(final),
      });
    } finally {
      stop.off();
      output.end();
    }
  };
  accounting.track(pump());
  return output;
}
