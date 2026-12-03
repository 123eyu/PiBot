import { AttachmentService, type CapabilityContext } from "@pibot/brain/kit";
import { BinaryPublicationError, binaryRevision, writeBinaryFile } from "@pibot/execution";
import { containsPath } from "@pibot/policy";
import { BotsRepo, ConversationsRepo, GroupsRepo } from "@pibot/storage";
import type { JobRecord } from "../store/jobs.ts";

export function ownerAvailable(ctx: CapabilityContext, job: JobRecord) {
  const topic = new ConversationsRepo(ctx.db).get(job.conversationId);
  const bot = new BotsRepo(ctx.db).get(job.botId);
  if (
    !topic ||
    topic.archivedAt ||
    !bot ||
    bot.archivedAt ||
    new ConversationsRepo(ctx.db).isInternal(topic.id)
  )
    return false;
  if (topic.kind === "dm") return topic.botId === job.botId;
  const group =
    job.groupId && topic.groupId === job.groupId
      ? new GroupsRepo(ctx.db).get(job.groupId)
      : undefined;
  return !!group && !group.archivedAt && group.members.some(({ botId }) => botId === job.botId);
}

export async function exportVideo(
  ctx: CapabilityContext,
  job: JobRecord,
  bytes: Buffer,
  signal: AbortSignal,
) {
  const intent = job.workspace;
  if (!intent) return false;
  const platform = ctx.local.deps.platform;
  // The path was approved with the paid job. Re-preparing a write_file call from this rebuilt
  // context could never match the original run (no task, cycle or run state), so every group-step
  // video was refused (acceptance 2026-12-03). What must still hold at write time: the owner and
  // topic are live and the path stays inside the approved writable folder; writeBinaryFile checks
  // the folder identities themselves.
  const revalidate = async () => {
    signal.throwIfAborted();
    if (
      !ownerAvailable(ctx, job) ||
      !intent.boundary.writeRoots.some((root) => containsPath(root, intent.path, platform)) ||
      intent.boundary.denyWriteRoots.some((root) => containsPath(root, intent.path, platform))
    )
      throw new Error("video_workspace_changed");
  };
  const options = {
    path: intent.path,
    expectedPath: intent.path,
    cwd: intent.cwd,
    rootIdentities: intent.boundary.roots,
    writeRoots: intent.boundary.writeRoots,
    denyWriteRoots: intent.boundary.denyWriteRoots,
    signal,
  };
  try {
    return await ctx.local.writeLocks.withLock(
      { runId: job.runId, botId: job.botId },
      options.writeRoots,
      signal,
      async () => {
        await revalidate();
        try {
          await writeBinaryFile({ ...options, bytes, revalidate });
          return true;
        } catch (error) {
          if (error instanceof BinaryPublicationError) return true;
          // A restart can land between publishing the file and committing the chat attachment.
          if (!(error instanceof Error) || !("code" in error) || error.code !== "file_conflict")
            throw error;
          const existing = await ctx.local.target.readBinary(options);
          return existing.revision === binaryRevision(bytes);
        }
      },
    );
  } catch (error) {
    signal.throwIfAborted();
    // Workspace revocation or conflict must not discard an already paid-for attachment.
    ctx.local.deps.logger.warn(
      JSON.stringify({
        module: "videos",
        event: "workspace_save_failed",
        jobId: job.id,
        runId: job.runId,
        code:
          error instanceof Error && "code" in error
            ? String((error as { code: unknown }).code)
            : error instanceof Error
              ? error.message.slice(0, 60)
              : "error",
      }),
    );
    return false;
  }
}

export function videoAttachmentService(ctx: CapabilityContext) {
  return new AttachmentService(ctx.db, ctx.dataDir, ctx.host.attachments);
}
