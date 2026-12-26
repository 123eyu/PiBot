import {
  type AttachmentInput,
  type ChatAdditionMode,
  type DraftTopicOptions,
  type ExecutionMode,
  type Message,
  RpcError,
  RpcErrorCodes,
  type SpokenInput,
  slashHelpRequest,
} from "@pibot/protocol";
import { activeRun } from "./selectors.ts";
import type { ChatSession } from "./session.ts";
import type { ChatState } from "./types.ts";

/**
 * Speech must be accepted within this time, well before the request times out here (30 s): the
 * history read after a timeout then says for certain whether it was sent.
 */
const SPOKEN_ACCEPT_MS = 25_000;

function compactDraftOptions(options?: DraftTopicOptions): DraftTopicOptions | undefined {
  if (!options) return undefined;
  const modelOverride = options.modelOverride;
  const yolo = options.yolo === true ? true : undefined;
  const windowsYoloAcknowledged =
    yolo && options.windowsYoloAcknowledged === true ? true : undefined;
  if (!modelOverride && !yolo) return undefined;
  return {
    ...(modelOverride ? { modelOverride } : {}),
    ...(yolo ? { yolo } : {}),
    ...(windowsYoloAcknowledged ? { windowsYoloAcknowledged } : {}),
  };
}

export async function send(
  this: ChatSession,
  text: string,
  attachments: AttachmentInput[] = [],
  attachmentIds: string[] = [],
  mode?: ChatAdditionMode | "queue",
  initialMode?: ExecutionMode,
  replyToMessageId?: string,
  draftOptions?: DraftTopicOptions,
  spoken?: SpokenInput,
  /** Told which message this call sends; never called when it sends none. */
  onStart?: (send: PendingSend) => void,
): Promise<boolean> {
  const bot = this.state.bot;
  if (
    !bot ||
    (!text.trim() && !attachments.length && !attachmentIds.length) ||
    this.state.loading ||
    !this.state.historyReady ||
    this.state.historyError ||
    this.state.metadataLoading ||
    this.state.metadataError ||
    this.state.pending ||
    (activeRun(this.state) && !mode) ||
    this.uncertainAppend ||
    (this.state.requestError === "uncertain" && this.state.historyError)
  )
    return false;
  const currentRun = activeRun(this.state) ?? undefined;
  const { stops } = this.state;
  // What follows a stop is a message of its own, also while the stopped run is still ending.
  const ending = !!currentRun && !!this.state.stoppedRuns?.includes(currentRun);
  /** A spoken message sent again stays one: if this fails too, the next try takes no files along. */
  const again =
    this.state.retrySpoken === true &&
    this.state.retryText === text &&
    !attachments.length &&
    !attachmentIds.length;
  if (currentRun && mode && bot.category === "image" && mode === "steer") {
    this.patch({ requestError: "image_steer_unsupported" });
    return false;
  }
  // Image HTTP requests have no live session; followUp is a new queued run.
  // A pending approval keeps the current run alive; a new request belongs to the durable
  // run queue, never the SDK steering buffer that may discard input when a tool is refused.
  // When chat.append reports append_unavailable (phase cannot append and nothing persisted),
  // fall through to chat.send so the message queues as the next turn of the same topic.
  if (
    currentRun &&
    mode &&
    mode !== "queue" &&
    !ending &&
    bot.category !== "image" &&
    !replyToMessageId &&
    (bot.kind === "agent" || attachments.length || attachmentIds.length || !slashHelpRequest(text))
  ) {
    const appended = await this.append(
      currentRun,
      mode,
      text,
      attachments,
      attachmentIds,
      !!spoken,
    );
    if (appended !== "fallback_queue") return appended;
    // Speech the run could not take because it was stopped does not start another one.
    if (this.disposed || (spoken && stops !== this.state.stops)) return false;
  }
  const pendingSend: PendingSend = {
    clientMessageId: crypto.randomUUID(),
    acceptBefore: Date.now() + (spoken ? SPOKEN_ACCEPT_MS : 30_000),
  };
  onStart?.(pendingSend);
  this.earlyEvents = [];
  this.earlySize = 0;
  // An older history request can return a checkpoint of the newly accepted send.
  this.historyVersion++;
  this.sendingBehind = spoken && !ending ? currentRun : undefined;
  this.sendingAfter = ending ? currentRun : undefined;
  const sends = (this.state.sends ?? 0) + 1;
  this.patch({
    sends,
    pending: true,
    pendingSend,
    requestError: undefined,
    retryText: undefined,
    stopError: false,
  });
  try {
    const isNewDraft = !!this.target.draftId && !this.state.conversationId;
    const normalizedDraftOptions = isNewDraft ? compactDraftOptions(draftOptions) : undefined;
    const result = await this.peer.call("chat.send", {
      ...this.route(),
      ...(isNewDraft && initialMode ? { initialMode } : {}),
      ...(normalizedDraftOptions ? { draftOptions: normalizedDraftOptions } : {}),
      text,
      ...(replyToMessageId ? { replyToMessageId } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(attachmentIds.length ? { attachmentIds } : {}),
      ...pendingSend,
      ...(spoken ? { spoken } : {}),
      ...(spoken && this.sendingAfter ? { afterStop: this.sendingAfter } : {}),
    });
    const now = new Date().toISOString();
    const base = {
      // Empty legacy sends lack identity until authoritative history; never invent a Bot UUID as conversation ID.
      conversationId:
        result.conversationId ?? this.target.topicId ?? this.state.conversationId ?? "",
      runId: result.localReply ? null : result.runId,
      errorCode: null,
      usage: null,
      createdAt: now,
      updatedAt: now,
    };
    if (base.runId) pendingSend.runId = base.runId;
    const existingIds = new Set(this.state.messages.map((message) => message.id));
    const accepted: Message[] = [
      {
        ...base,
        id: result.userMessageId,
        role: "user",
        ...(result.quote ? { usage: { messageQuote: result.quote } } : {}),
        botId: null,
        content: text,
        status: "done",
        ...(result.attachments ? { attachments: result.attachments } : {}),
      },
      result.localReply ?? {
        ...base,
        id: result.assistantMessageId,
        usage: { chatReplyTo: result.userMessageId },
        role: "assistant",
        botId: bot.id,
        content: "",
        status: "streaming",
      },
    ];
    this.patch({
      conversationId: base.conversationId || undefined,
      messages: [
        ...this.state.messages,
        ...accepted.filter((message) => !existingIds.has(message.id)),
      ],
    });
    for (const event of this.earlyEvents) this.applyEvent(event);
    this.earlyEvents = [];
    this.earlySize = 0;
    if (this.sendingBehind && base.runId) this.spokenBehind.set(base.runId, this.sendingBehind);
    // Several messages can become one run: it is as old as the first of them.
    if (this.sendingAfter && base.runId && !this.sentAfter.has(base.runId))
      this.sentAfter.set(base.runId, { stopped: this.sendingAfter, sends });
    this.sendingBehind = undefined;
    this.sendingAfter = undefined;
    this.patch({ pending: false, pendingSend: undefined });
    void this.flushHistoryRefresh();
    return true;
  } catch (error) {
    const code = error instanceof RpcError ? error.code : undefined;
    const imageError =
      error instanceof RpcError && bot.category === "image"
        ? error.message === "image_reference_required"
          ? "image_input_required"
          : error.message === "image_mode_mismatch"
            ? "image_mode_mismatch"
            : error.message === "image_model_unavailable"
              ? "no_model"
              : undefined
        : undefined;
    const modelOverrideError =
      error instanceof RpcError
        ? error.message === "model_override_unavailable"
          ? "no_model"
          : error.message === "model_override_image_input_required"
            ? "image_unsupported"
            : undefined
        : undefined;
    this.patch({
      requestError:
        (error instanceof RpcError && error.message === "message_quote_unavailable"
          ? "quote_unavailable"
          : undefined) ??
        (error instanceof RpcError && error.message === "attachment_context_full"
          ? "attachment_context_full"
          : undefined) ??
        modelOverrideError ??
        imageError ??
        (code === RpcErrorCodes.noModel
          ? "no_model"
          : code === RpcErrorCodes.secretsUnavailable
            ? "secrets_unavailable"
            : code === RpcErrorCodes.busy
              ? "busy"
              : code === RpcErrorCodes.imageUnsupported
                ? "image_unsupported"
                : code === RpcErrorCodes.attachmentInvalid
                  ? "attachment_invalid"
                  : code === RpcErrorCodes.scannedPdfUnsupported
                    ? "scanned_pdf_unsupported"
                    : code === RpcErrorCodes.attachmentConversion
                      ? "attachment_conversion"
                      : "uncertain"),
      retryText: text,
      retrySpoken: !!spoken || again,
    });
    // An RPC timeout can still have accepted the request. Recover before allowing a retry.
    if (
      this.target.draftId &&
      !this.state.conversationId &&
      this.state.requestError === "uncertain"
    )
      this.patch({ historyError: true });
    else await this.refreshHistory(false, true);
    if (code === RpcErrorCodes.noModel || modelOverrideError === "no_model")
      await this.refreshMetadata();
    const ended = this.earlyEvents.some(
      (event) => event.kind !== "delta" && event.kind !== "attachments",
    );
    // History has no event-sequence cutoff: replaying buffered deltas could duplicate a checkpoint.
    // Discard them during recovery; a missing tail is restored by the terminal history refresh.
    this.earlyEvents = [];
    this.earlySize = 0;
    if (ended) this.historyRefreshPending = true;
    this.sendingBehind = undefined;
    this.sendingAfter = undefined;
    this.patch({ pending: false, pendingSend: undefined });
    await this.flushHistoryRefresh();
    return false;
  }
}

const STOPPED_RUNS_KEPT = 50;

/** The state after a stop of `runId`. */
export function withStop(state: ChatState, runId?: string, counts = true) {
  const known = state.stoppedRuns ?? [];
  return {
    stops: (state.stops ?? 0) + (counts ? 1 : 0),
    ...(runId && !known.includes(runId)
      ? { stoppedRuns: [...known, runId].slice(-STOPPED_RUNS_KEPT) }
      : {}),
  };
}

type PendingSend = NonNullable<ChatState["pendingSend"]>;

async function stopSend(session: ChatSession, send: PendingSend) {
  try {
    const { clientMessageId, acceptBefore } = send;
    const { runId } = await session.peer.call("chat.abort", { clientMessageId, acceptBefore });
    if (runId) session.patch(withStop(session.state, runId, false));
  } catch {
    // The voice owner retries this exact stop on reconnect, even if the receipt was lost.
    session.patch({ stopError: true });
    return send;
  }
}

/** Forgotten only once it is stopped: whoever says stop meanwhile waits for it too. */
async function stopLinked(
  session: ChatSession,
  links: Map<string, unknown>,
  run: string,
  sends: number,
) {
  const failed = await session.abort(run, undefined, sends);
  if (!failed.length) links.delete(run);
  return failed;
}

/**
 * Stops the task that runs, or `meant`: the one that ran when the stop was said, with what was
 * said to it before; with both, `send` as well. A task sent after the stop, or after that one had
 * ended, is never meant; nor is one sent later than the first `sends` messages, when the stop was
 * said before it.
 * Resolves once each stop has its outcome, to those that did not arrive.
 */
export async function abort(
  this: ChatSession,
  meant?: string,
  send?: PendingSend,
  sends = Number.POSITIVE_INFINITY,
): Promise<(string | PendingSend)[]> {
  const active = activeRun(this.state) ?? undefined;
  const runId = meant ?? (send ? undefined : active);
  if (!runId) {
    const target = send ?? this.state.pendingSend;
    if (target || this.state.pending) this.patch(withStop(this.state));
    const failed = target && (await stopSend(this, target));
    return failed ? [failed] : [];
  }
  // Said to that task, but a run of its own by now: it may have begun when the other ended.
  const others: Promise<(string | PendingSend)[]>[] = [];
  for (const [run, behind] of this.spokenBehind)
    if (behind === runId) others.push(stopLinked(this, this.spokenBehind, run, sends));
  // Whoever stops the same task again waits for the same stop.
  const underWay = this.aborts.get(runId);
  const pending = this.state.pendingSend;
  const linked =
    pending &&
    (this.sendingBehind === runId ||
      (this.sendingAfter === runId && (this.state.sends ?? 0) <= sends))
      ? pending
      : undefined;
  const stopping = linked && stopSend(this, linked);
  // Theirs as well, although the page may still show the task it was said to.
  if (send && send !== linked && send.runId !== runId)
    others.push(this.abort(send.runId, send.runId ? undefined : send, sends));
  // Said once more after a new message, a stop means that one, although the page may still show the
  // task that was stopped before, or that stop did not arrive.
  for (const [run, link] of this.sentAfter)
    if (link.stopped === runId && link.sends <= sends)
      others.push(stopLinked(this, this.sentAfter, run, sends));
  if (underWay) await underWay;
  else {
    const stop = stopRun.call(this, runId, active);
    this.aborts.set(runId, stop);
    await stop.finally(() => this.aborts.delete(runId));
  }
  const failed = await stopping;
  return [
    ...(this.state.stoppedRuns?.includes(runId) ? [] : [runId]),
    ...(failed ? [failed] : []),
    ...(await Promise.all(others)).flat(),
  ];
}

/**
 * Ends an answer because the person has gone on to something else, which is sent right after. That
 * is no stop of what they say: words begun before it still count.
 */
export function takeOver(this: ChatSession, runId: string) {
  if (this.aborts.has(runId)) return;
  const stop = stopRun.call(this, runId, activeRun(this.state) ?? undefined, false);
  this.aborts.set(runId, stop);
  void stop.finally(() => this.aborts.delete(runId));
}

async function stopRun(
  this: ChatSession,
  runId: string,
  active: string | undefined,
  counts = true,
) {
  this.stoppingRun = runId;
  const shown = runId === active;
  this.patch({
    ...(shown ? { stopping: true, stopError: false } : {}),
    ...withStop(this.state, runId, counts),
  });
  try {
    await this.peer.call("chat.abort", { runId });
    await this.refreshHistory();
  } catch {
    // Not stopped after all: what it says is heard again. A later stop has its own outcome.
    this.patch({
      stoppedRuns: (this.state.stoppedRuns ?? []).filter((id) => id !== runId),
      ...(shown && this.stoppingRun === runId ? { stopError: true } : {}),
    });
  } finally {
    if (this.stoppingRun === runId) {
      this.stoppingRun = undefined;
      this.patch({ stopping: false });
    }
  }
}
