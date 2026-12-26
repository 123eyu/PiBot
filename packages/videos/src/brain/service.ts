import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { auditText, type CapabilityContext, type ToolRunContext } from "@pibot/brain/kit";
import { createNetworkFetch } from "@pibot/execution";
import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import { MAGPIE_PROVIDER } from "@pibot/protocol-base/provider-catalog";
import { MessagesRepo, transaction } from "@pibot/storage";
import type { GenerateVideo } from "@pibot/videos-contract";
import { ZodError } from "zod";
import { isActive, type JobRecord, VideoJobs } from "../store/jobs.ts";
import { exportVideo, ownerAvailable, videoAttachmentService } from "./delivery.ts";
import { configuredVideos, type PreparedVideo } from "./prepare.ts";
import {
  cancellationPath,
  createVideo,
  type Frame,
  omniOutput,
  pollPath,
  providerJob,
  providerState,
} from "./provider.ts";
import {
  decodeInlineMp4,
  type PublicVideoDownload,
  publicVideoDownload,
  RetryableVideoRequest,
  VideoFailure,
  VideoQueueFull,
  VideoTransport,
} from "./transport.ts";

export interface VideoOptions {
  pollMs?: number;
  timeoutMs?: number;
  publicDownload?: PublicVideoDownload;
}

type VideoStep = "submit" | "poll" | "download" | "deliver";

function failureDetails(error: unknown, redactor: CapabilityContext["redactor"]) {
  const identifier = (value: unknown) =>
    typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(value)
      ? redactor.redact(value)
      : undefined;
  let errorName = "Error";
  let errorCode: string | number | undefined;
  // Keep the underlying transport or delivery diagnostics without serializing exception text.
  for (let depth = 0; depth < 4 && error instanceof Error; depth++) {
    errorName = identifier(error.name === "Error" ? error.constructor.name : error.name) ?? "Error";
    const code =
      error instanceof ZodError
        ? error.issues[0]?.code
        : "code" in error
          ? error.code
          : "reason" in error
            ? error.reason
            : undefined;
    errorCode =
      typeof code === "number" && Number.isSafeInteger(code)
        ? code
        : (identifier(code) ?? errorCode);
    error = error.cause;
  }
  return { errorName, errorCode };
}

export class VideoService {
  private readonly jobs: VideoJobs;
  private readonly messages: MessagesRepo;
  private readonly network;
  private readonly lifetime = new AbortController();
  private readonly active = new Map<
    string,
    { abort: AbortController; work: Promise<void>; runId: string }
  >();
  // The approved request of each job this session, for a retry from a failed card.
  private readonly requests = new Map<
    string,
    { request: GenerateVideo; prepared: PreparedVideo; frame?: Frame }
  >();
  private readonly committing = new Set<string>();

  constructor(
    private readonly ctx: CapabilityContext,
    private readonly options: VideoOptions,
  ) {
    this.jobs = new VideoJobs(ctx.db);
    this.messages = new MessagesRepo(ctx.db);
    // Omni can take longer than Undici's response timeout before sending headers.
    this.network = createNetworkFetch(() => ctx.local.deps.proxy?.(), { responseTimeoutMs: 0 });
  }

  idle = () => this.active.size === 0;
  full = () => this.jobs.countActive() >= 8;

  start() {
    let after = { id: "", createdAt: 0 };
    while (true) {
      const page = this.jobs.active(after);
      for (const job of page) this.launch(job);
      const last = page.at(-1);
      if (!last) break;
      after = last;
    }
  }

  async stop() {
    this.lifetime.abort();
    for (const { abort } of this.active.values()) abort.abort();
    await Promise.all([...this.active.values()].map(({ work }) => work));
    await this.network.stop();
  }

  get(id: string, messageId: string) {
    const job = this.jobs.get(id);
    if (!job || job.messageId !== messageId || !this.messages.get(messageId))
      throw new RpcError(RpcErrorCodes.invalidParams, "video_job_unavailable");
    return job;
  }

  async cancel(id: string, messageId: string) {
    const job = this.get(id, messageId);
    if (!isActive(job) || this.committing.has(id)) return job;
    const cancelled = { ...job, status: "cancelled", queueFull: undefined } as const;
    this.settle(cancelled);
    const active = this.active.get(id);
    active?.abort.abort();
    // The worker owns this request too, so shutdown drains provider cancel before closing storage.
    await active?.work;
    return cancelled;
  }

  /** The person stopped the runs that asked for these videos. */
  cancelStopped(runIds: readonly string[]) {
    // Each on its own: one record that cannot be read or saved must not keep the others going.
    for (const [id, { abort, runId }] of this.active)
      try {
        // A finished film being saved is kept, as with the job's own Cancel.
        if (this.committing.has(id)) continue;
        if (!this.ctx.local.background.repo.ownedBy(runId, runIds)) continue;
        // Aborted first: no further paid request goes out, whether or not the job can be read.
        abort.abort();
        const job = this.jobs.get(id);
        if (job && isActive(job))
          this.settle({ ...job, status: "cancelled", queueFull: undefined });
      } catch {
        this.ctx.logger.error(`Video job could not be marked stopped job=${id}`);
      }
  }

  queue(
    run: ToolRunContext,
    request: GenerateVideo,
    prepared: PreparedVideo,
    frame: Frame | undefined,
  ) {
    this.lifetime.signal.throwIfAborted();
    const conversationId = run.conversationId;
    if (this.full() || !conversationId)
      throw new RpcError(RpcErrorCodes.invalidParams, "video_jobs_busy");
    const id = randomUUID();
    const { model, pricing, artifact, workspace } = prepared;
    const now = Date.now();
    const job = transaction(this.ctx.db, () => {
      if (this.ctx.local.background.repo.ownerStopped(run.runId))
        throw new RpcError(RpcErrorCodes.invalidParams, "video_job_unavailable");
      const message = this.messages.create({
        botId: run.botId,
        conversationId,
        runId: run.runId,
        role: "assistant",
        status: "done",
        content: "",
        usage: { videoJobId: id },
        markUnread: false,
      });
      const job: JobRecord = {
        id,
        messageId: message.id,
        originatingMessageId: run.messageId,
        botId: run.botId,
        conversationId: message.conversationId,
        groupId: run.groupId,
        threadId: run.threadId,
        runId: run.runId,
        providerId: model.providerId,
        model: model.id,
        api: model.api,
        root: model.root,
        duration: pricing.duration,
        size: pricing.label,
        estimate: pricing.estimate,
        artifact,
        workspace,
        status: "queued",
        createdAt: now,
        deadline: now + (this.options.timeoutMs ?? (model.timeoutMinutes ?? 15) * 60_000),
        promptSnippet: auditText(request.prompt, this.ctx.redactor, 120),
      };
      this.jobs.create(job);
      this.audit(job, "video.started");
      return job;
    });
    this.publishMessage(job);
    this.launch(job, { request, prepared, frame });
    return id;
  }

  /** Whether the person can resubmit this failed job from its card (same request, new charge). */
  retryable(job: JobRecord) {
    return (
      job.status === "failed" &&
      !!job.error &&
      RETRYABLE.has(job.error) &&
      this.requests.has(job.id) &&
      ownerAvailable(this.ctx, job)
    );
  }

  /** The person's click on the failed card is the consent for the new paid submission. */
  retry(id: string, messageId: string) {
    this.lifetime.signal.throwIfAborted();
    const job = this.get(id, messageId);
    const create = this.requests.get(id);
    if (!create || !this.retryable(job) || this.full())
      throw new RpcError(RpcErrorCodes.invalidParams, "video_retry_unavailable");
    const now = Date.now();
    const queued: JobRecord = {
      ...job,
      status: "queued",
      error: undefined,
      errorDetail: undefined,
      progress: undefined,
      queueFull: undefined,
      remote: undefined,
      workspaceSaved: undefined,
      createdAt: now,
      deadline: now + Math.max(60_000, job.deadline - job.createdAt),
    };
    const requeued = transaction(this.ctx.db, () => {
      if (!this.jobs.requeue(queued)) return false;
      this.audit(queued, "video.started");
      return true;
    });
    if (!requeued) throw new RpcError(RpcErrorCodes.invalidParams, "video_retry_unavailable");
    this.emit(queued);
    this.launch(queued, create, true);
    return queued;
  }

  private launch(
    job: JobRecord,
    create?: { request: GenerateVideo; prepared: PreparedVideo; frame?: Frame },
    retried = false,
  ) {
    // Kept in memory only, so a retry after a restart is offered by asking the Bot instead.
    if (create) this.requests.set(job.id, create);
    const abort = new AbortController();
    const work = Promise.resolve()
      .then(() => this.run(job, abort.signal, create, retried))
      .catch(() => {
        // DB or event failures can contain paths. Startup can recover the persisted state.
        this.ctx.logger.error(`Video job update failed run=${job.runId}`);
      })
      .finally(() => {
        // A retry can start while the attempt before it is still being cancelled at the provider.
        if (this.active.get(job.id)?.abort !== abort) return;
        this.active.delete(job.id);
        // Only a failed job can be retried; anything else releases the request and its frame.
        if (this.jobs.get(job.id)?.status !== "failed") this.requests.delete(job.id);
      });
    this.active.set(job.id, { abort, work, runId: job.runId });
  }

  private async transport(job: JobRecord, quotedModel?: PreparedVideo["model"]) {
    const matches = () =>
      configuredVideos(this.ctx).some(
        (model) =>
          model.providerId === job.providerId &&
          model.id === job.model &&
          model.api === job.api &&
          model.root === job.root &&
          (!quotedModel || JSON.stringify(model) === JSON.stringify(quotedModel)),
      );
    if (!matches()) throw new VideoFailure("provider_changed");
    const key =
      job.providerId === MAGPIE_PROVIDER.id
        ? MAGPIE_PROVIDER.attribution
        : await this.ctx.local.models?.getApiKey(job.providerId);
    if (!key || !matches()) throw new VideoFailure("provider_changed");
    return new VideoTransport(
      this.network.fetch,
      this.options.publicDownload ?? publicVideoDownload(() => this.ctx.local.deps.proxy?.()),
      job.root,
      job.api,
      key,
    );
  }

  private async run(
    job: JobRecord,
    abort: AbortSignal,
    create?: { request: GenerateVideo; prepared: PreparedVideo; frame?: Frame },
    retried = false,
  ) {
    const timeout = AbortSignal.timeout(Math.max(0, job.deadline - Date.now()));
    const signal = AbortSignal.any([abort, this.lifetime.signal, timeout]);
    let transport: VideoTransport | undefined;
    let step: VideoStep = job.remote ? "poll" : "submit";
    try {
      if (Date.now() >= job.deadline) throw new VideoFailure("timeout");
      signal.throwIfAborted();
      if (!job.remote && !create) throw new VideoFailure("interrupted_create");
      if (!ownerAvailable(this.ctx, job)) {
        step = "deliver";
        throw new VideoFailure("delivery_failed");
      }
      if (!job.remote && create) {
        const submitted = await this.submit(job, create, signal, retried);
        ({ job, transport } = submitted);
        if (submitted.data !== undefined) {
          step = "download";
          signal.throwIfAborted();
          this.update({ ...job, status: "downloading" });
          const bytes = decodeInlineMp4(submitted.data);
          step = "deliver";
          await this.deliver(job, bytes, signal);
          return;
        }
        // A restart must never replay a paid create whose outcome was indeterminate.
        if (!this.jobs.save(job)) return;
        this.emit(job);
      } else {
        transport = await this.transport(job);
      }
      step = "poll";
      await this.poll(job, transport, signal, (nextStep) => {
        step = nextStep;
      });
    } catch (error) {
      if (this.lifetime.signal.aborted || abort.aborted) return;
      const reason = timeout.aborted
        ? "timeout"
        : error instanceof VideoFailure
          ? error.reason
          : "provider_error";
      this.fail(job, step, error, reason);
    } finally {
      const status = this.jobs.get(job.id)?.status;
      const path = job.remote && cancellationPath(job.api, job.remote);
      if (
        transport &&
        path &&
        (abort.aborted || timeout.aborted) &&
        !this.lifetime.signal.aborted &&
        status !== "done"
      )
        await this.cancelRemote(job, transport, path);
    }
  }

  private async submit(
    job: JobRecord,
    {
      request,
      prepared,
      frame,
    }: { request: GenerateVideo; prepared: PreparedVideo; frame?: Frame },
    signal: AbortSignal,
    retried: boolean,
  ) {
    const payload = createVideo(job.api, job.model, request, prepared.pricing, frame);
    const interval = this.options.pollMs ?? 5000;
    let backoff = interval;
    while (true) {
      signal.throwIfAborted();
      const transport = await this.transport(job, prepared.model);
      signal.throwIfAborted();
      // The last look before a paid order. The person's own Retry is a new order.
      if (!retried && this.ctx.local.background.repo.ownerStopped(job.runId)) {
        this.active.get(job.id)?.abort.abort();
        this.settle({ ...job, status: "cancelled", queueFull: undefined });
        signal.throwIfAborted();
      }
      try {
        if (job.api === "gemini-omni") {
          job = { ...job, status: "generating" };
          this.update(job);
        }
        const response = await transport.json(payload, signal, "POST");
        const kind = request.firstFrame ? "image" : "text";
        const { remote, data } =
          job.api === "gemini-omni"
            ? omniOutput(response, kind)
            : { remote: providerJob(job.api, response, kind, job.root), data: undefined };
        return { job: { ...job, remote, queueFull: undefined }, transport, data };
      } catch (error) {
        // Only a definite rejection is safe to retry with the same approval.
        if (!(error instanceof VideoQueueFull)) throw error;
        if (!job.queueFull) {
          job = { ...job, queueFull: true };
          this.update(job);
        }
        await delay(backoff, undefined, { signal });
        backoff = Math.min(backoff * 2, Math.max(interval, 60_000));
      }
    }
  }

  private async cancelRemote(job: JobRecord, transport: VideoTransport, path: string) {
    let accepted = false;
    try {
      accepted = await transport.cancel(
        path,
        AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(5000)]),
      );
    } catch {
      // Local cancellation is already committed even if the provider cannot stop a running task.
    }
    this.ctx.local.approvals.audit.append({
      botId: job.botId,
      runId: job.runId,
      kind: "video.finished",
      summary: "Requested provider video cancellation / 已向供应商请求取消视频",
      detail: {
        toolName: "generate_video",
        providerId: job.providerId,
        modelId: job.model,
        reasonCode: accepted ? "video_remote_cancel_accepted" : "video_remote_cancel_unavailable",
      },
    });
  }

  private async poll(
    job: JobRecord,
    transport: VideoTransport,
    signal: AbortSignal,
    setStep: (step: VideoStep) => void,
  ) {
    const remote = job.remote;
    if (!remote) throw new VideoFailure("interrupted_create");
    const path = pollPath(job.api, remote, job.model);
    const interval = this.options.pollMs ?? 5000;
    let emittedAt = 0;
    let offlineSince: number | undefined;
    while (true) {
      signal.throwIfAborted();
      let response: unknown;
      try {
        response = await transport.json({ path }, signal, "GET");
        offlineSince = undefined;
      } catch (error) {
        // Acceptance 2026-12-03: one dropped status check (proxy or VPN blip) failed the whole job
        // while the provider went on rendering a paid clip. Status checks are idempotent, so a
        // network error is retried until it has lasted POLL_OFFLINE_MS; the job deadline still applies.
        if (transientNetwork(error)) {
          offlineSince ??= Date.now();
          if (Date.now() - offlineSince >= POLL_OFFLINE_MS) throw error;
          await delay(Math.min(interval * 2, 30_000), undefined, { signal });
          continue;
        }
        if (!(error instanceof RetryableVideoRequest)) throw error;
        await delay(interval, undefined, { signal });
        continue;
      }
      const state = providerState(job.api, response, remote, job.root);
      if (state.status === "failed") {
        const reason = state.error ?? "provider_error";
        this.fail(
          job,
          "poll",
          new VideoFailure(reason, { code: state.errorCode ?? "provider_job_failed" }),
          reason,
          { status: state.providerStatus, message: state.providerMessage },
        );
        return;
      }
      if (state.status === "cancelled") {
        this.settle({ ...job, status: "cancelled" });
        return;
      }
      if (state.status === "ready") {
        setStep("download");
        this.update({ ...job, status: "downloading", progress: undefined });
        const bytes = await downloadWithRetry(transport, state.url, signal, interval);
        setStep("deliver");
        await this.deliver(job, bytes, signal);
        return;
      }
      if (
        job.status !== state.status ||
        ("progress" in state && job.progress !== state.progress && Date.now() - emittedAt >= 1000)
      ) {
        job = {
          ...job,
          status: state.status,
          progress: "progress" in state ? state.progress : undefined,
        };
        this.update(job);
        emittedAt = Date.now();
      }
      await delay(interval, undefined, { signal });
    }
  }

  private async deliver(job: JobRecord, bytes: Buffer, signal: AbortSignal) {
    signal.throwIfAborted();
    this.committing.add(job.id);
    try {
      await this.commitDelivery(job, bytes, signal);
    } catch (cause) {
      signal.throwIfAborted();
      throw new VideoFailure("delivery_failed", { cause });
    } finally {
      this.committing.delete(job.id);
    }
  }

  private async commitDelivery(job: JobRecord, bytes: Buffer, signal: AbortSignal) {
    if (!isActive(this.get(job.id, job.messageId)) || !ownerAvailable(this.ctx, job))
      throw new VideoFailure("delivery_failed");
    const attachments = videoAttachmentService(this.ctx);
    const batch = await attachments.prepareOutput(
      job.botId,
      [{ name: job.artifact, bytes }],
      signal,
    );
    try {
      const workspaceSaved = await exportVideo(this.ctx, job, bytes, signal);
      signal.throwIfAborted();
      transaction(this.ctx.db, () => {
        if (
          !ownerAvailable(this.ctx, job) ||
          !this.jobs.save({ ...job, progress: undefined, status: "done", workspaceSaved })
        )
          throw new VideoFailure("delivery_failed");
        attachments.persist(job.messageId, batch, job.botId);
        this.audit({ ...job, status: "done", workspaceSaved }, "video.finished", bytes.length);
      });
    } catch (error) {
      await batch.discard();
      throw error;
    }
    this.publishMessage(job);
    this.emit(job);
  }

  private update(job: JobRecord) {
    if (this.jobs.save(job)) this.emit(job);
  }

  private fail(
    job: JobRecord,
    step: VideoStep,
    error: unknown,
    reason: NonNullable<JobRecord["error"]>,
    provider?: { status?: string; message?: string },
  ) {
    const { errorName, errorCode } = failureDetails(error, this.ctx.redactor);
    // Acceptance 2026-12-03: "the provider could not finish" hid why OpenRouter failed the job.
    // Its own status and message (redacted, at most 300 characters) are kept for diagnosis.
    const providerStatus = provider?.status && this.ctx.redactor.redact(provider.status);
    // An HTTP refusal carries the provider's words on the error; a failed job brings them here.
    const said = provider?.message ?? (error instanceof VideoFailure ? error.detail : undefined);
    const providerMessage = said && this.ctx.redactor.redact(said).slice(0, 300);
    this.ctx.logger.warn(
      JSON.stringify({
        module: "videos",
        event: "job_failed",
        jobId: job.id,
        api: job.api,
        step,
        reasonCode: reason,
        errorName,
        errorCode: errorCode ?? reason,
        ...(providerStatus ? { providerStatus } : {}),
        ...(providerMessage ? { providerMessage } : {}),
      }),
    );
    // Owner 2026-12-03: the card shows the provider's own reason, not only our category.
    this.settle({
      ...job,
      status: "failed",
      error: reason,
      queueFull: undefined,
      ...(providerMessage ? { errorDetail: providerMessage } : {}),
    });
  }

  private settle(job: JobRecord) {
    const changed = transaction(this.ctx.db, () => {
      if (!this.jobs.save(job)) return false;
      this.audit(job, "video.finished");
      return true;
    });
    if (changed) this.emit(job);
  }

  private audit(job: JobRecord, kind: "video.started" | "video.finished", bytes?: number) {
    this.ctx.local.approvals.audit.append({
      botId: job.botId,
      runId: job.runId,
      kind,
      summary:
        kind === "video.started"
          ? "Requested video generation / 已请求生成视频"
          : "Video job settled / 视频任务已结束",
      detail: {
        toolName: "generate_video",
        providerId: job.providerId,
        modelId: job.model,
        target: job.artifact,
        bytes,
        reasonCode: job.error,
        video: {
          duration: job.duration,
          size: job.size,
          status: job.status,
          estimateUsd: job.estimate,
          workspaceSaved: job.workspaceSaved,
          promptSnippet: job.promptSnippet,
        },
      },
    });
  }

  private emit(job: JobRecord) {
    this.ctx.peer.emit("videos.changed", { id: job.id, messageId: job.messageId });
  }
  private publishMessage(job: JobRecord) {
    const message = this.messages.get(job.messageId);
    if (message)
      this.ctx.peer.emit("chat.message", {
        botId: job.botId,
        conversationId: job.conversationId,
        runId: job.runId,
        messageId: job.messageId,
        message,
      });
  }
}

/** How long status checks may keep failing on the network before the job gives up. */
const POLL_OFFLINE_MS = 5 * 60_000;
// Failures where sending the same request again can succeed: the service, not the request, failed.
const RETRYABLE = new Set<NonNullable<JobRecord["error"]>>([
  "timeout",
  "network",
  "provider_error",
]);

/**
 * A request that never got an answer: the provider's own transport reports it as `network`, and
 * the public (CDN) download surfaces fetch's TypeError. Refusals and size limits are not retried.
 */
function transientNetwork(error: unknown) {
  return (
    (error instanceof VideoFailure && error.reason === "network") || error instanceof TypeError
  );
}

/** The clip is already paid for and ready; a dropped connection gets two more tries. */
async function downloadWithRetry(
  transport: VideoTransport,
  url: string,
  signal: AbortSignal,
  interval: number,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await transport.download(url, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (attempt >= 3 || !transientNetwork(error)) throw error;
      await delay(interval * attempt, undefined, { signal });
    }
  }
}
