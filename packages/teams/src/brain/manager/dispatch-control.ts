import { randomUUID } from "node:crypto";
import type { CapabilityContext, RegisterRpc } from "@pibot/brain/kit";
import {
  chatAddition,
  type MethodParams,
  type MethodResults,
  type PiDispatchTarget,
  RpcError,
} from "@pibot/protocol";
import {
  BackgroundCommandsRepo,
  BotsRepo,
  ChatAdditionsRepo,
  ComputerGrantsRepo,
  ConversationsRepo,
  ConversationYoloRepo,
  RunsRepo,
} from "@pibot/storage";
import { PiDispatchesRepo } from "../../store/pi-dispatches.ts";
import type { DispatchFollower } from "./dispatch.ts";
import { reviewVoice } from "./voice-review.ts";

type Topic = MethodParams["teams.dispatchBatch"];
type Control = MethodParams["teams.controlDispatch"];
type Result = MethodResults["teams.controlDispatch"];

function batch(ctx: CapabilityContext, { botId, conversationId }: Topic) {
  const topics = new ConversationsRepo(ctx.db);
  const repo = new PiDispatchesRepo(ctx.db);
  if (topics.currentDmIfPresent(botId)?.id !== conversationId) return [];
  return repo.latestBatch(botId, conversationId);
}

/** Read the same verified, topic-bound receipts for voice controls and the dispatch guard. */
export function dispatchBatch(ctx: CapabilityContext, follower: DispatchFollower, topic: Topic) {
  const runs = new RunsRepo(ctx.db);
  const jobs = new BackgroundCommandsRepo(ctx.db);
  const additions = new ChatAdditionsRepo(ctx.db);
  function snapshot(item: ReturnType<typeof batch>[number]): PiDispatchTarget {
    const { runId, targetId } = item;
    const run = runId ? runs.get(runId) : undefined;
    const target = {
      ...follower.verified(item),
      runId,
      backgroundCount: runId ? jobs.unsettledFor(runId) : 0,
      paused: !!(
        run &&
        item.targetKind === "bot" &&
        ctx.local.computerUse?.taskHold?.(targetId, run.id)
      ),
    };
    if (item.targetKind !== "bot" || !run) return target;
    // The receipt follower polls. Never let an old summary override a pending question or a
    // confirmed cancellation, and never promote the end of a single run to a successful task.
    if (run.status === "waiting" || additions.hasApproval(run.id)) target.status = "waiting";
    else if (run.status === "aborted" && run.stopReason === "user_stopped")
      target.status = runs.openAmong([...runs.userStopTree([run.id])]).length
        ? "working"
        : "stopped";
    else if (!run.finishedAt && item.status === "done") target.status = "working";
    return target;
  }

  return batch(ctx, topic).map(snapshot);
}

/** Bind a receipt to its original run. The client cannot nominate a recipient or a group scope. */
export function registerDispatchControl(
  ctx: CapabilityContext,
  handle: RegisterRpc,
  follower: DispatchFollower,
) {
  const runs = new RunsRepo(ctx.db);
  const additions = new ChatAdditionsRepo(ctx.db);
  const jobs = new BackgroundCommandsRepo(ctx.db);
  const revising = new Set<string>();

  function resolve(input: Control) {
    return batch(ctx, input).find(
      (item) => item.id === input.dispatchId && item.runId === input.runId,
    );
  }

  function withdrawForCorrection(runId: string) {
    // Send previews have a separate lifecycle from ordinary tool approvals.
    ctx.local.drafts.withdrawForCorrection(runId);
    ctx.local.approvals.withdrawForCorrection(runId);
  }

  function resumable(runId: string, conversationId: string, revision: boolean) {
    const run = runs.get(runId);
    if (!run || run.finishedAt || run.stopReason) return false;
    if (additions.hasApproval(runId)) {
      // A click from a second device must not authorize the old operation after a correction.
      // Never submit a new one on the strength of the old card.
      if (revision) withdrawForCorrection(runId);
      return false;
    }
    if (run.status !== "running") return false;
    if (!revision) return true;
    // A correction cannot repurpose a previously granted action, or authorize the changed one.
    return (
      !new ConversationYoloRepo(ctx.db).active(conversationId) &&
      !new ComputerGrantsRepo(ctx.db).activeForRun(runId).length &&
      !ctx.db
        .prepare("SELECT 1 FROM approvals WHERE run_id=? AND status='allowed' LIMIT 1")
        .get(runId) &&
      runs.openAmong([...runs.userStopTree([runId])]).length === 1
    );
  }

  async function control(input: Control, signal: AbortSignal): Promise<Result> {
    const item = resolve(input);
    if (!item) return { state: "stale", backgroundCount: 0 };
    const { runId, action, revision } = input;
    const { targetId, targetConversationId } = item;
    let autoApprovalOff = false;
    const result = (state: Result["state"]): Result => {
      if (state !== "stale") ctx.peer.emit("teams.dispatch.changed", { messageId: item.messageId });
      return {
        state,
        ...(autoApprovalOff ? { autoApprovalOff: true as const } : {}),
        backgroundCount: jobs.unsettledFor(runId),
      };
    };
    // A group's coordinator can already have launched a plan. Its run is not the whole group,
    // and the group-wide pause would affect unrelated work.
    if (item.targetKind !== "bot" || !targetConversationId) return result("unsupported");
    const run = runs.get(runId);
    if (!run || run.automatic || run.parentRunId || run.kind !== "chat") return result("stale");
    if (action === "stop") {
      // Only a stop that crossed the end of the run takes its background jobs along.
      if (run.finishedAt && (!runs.justEnded(runId) || item.finishedAt)) return result("stale");
      await ctx.chat.userStop(runId);
      const after = runs.get(runId);
      if (!after || (after.finishedAt && after.stopReason !== "user_stopped"))
        return result("stale");
      if (after.stopReason !== "user_stopped") return result("unsupported");
      return result(
        after.status === "aborted" && !runs.openAmong([...runs.userStopTree([runId])]).length
          ? "stopped"
          : "stopping",
      );
    }
    if (run.finishedAt || run.stopReason) return result("stale");
    const bot = new BotsRepo(ctx.db).get(targetId);
    const gate = ctx.local.computerUse;
    if (
      !bot ||
      bot.archivedAt ||
      bot.kind === "agent" ||
      bot.category === "image" ||
      !gate?.taskHold
    )
      return result("unsupported");
    if (action === "pause")
      return result(gate.taskHold(targetId, runId, "pause") ? "paused" : "unsupported");
    if (revising.has(runId)) return result("unsupported");

    const held = gate.taskHold(targetId, runId, revision ? "pause" : undefined);
    if (!held) return result("unsupported");
    if (revision) {
      if (signal.aborted || additions.pending(runId)) return result("unsupported");
      revising.add(runId);
      try {
        // A dispatch can inherit auto-approval at creation. Never carry it over
        // to a changed task. For a pure length constraint, invalidate it on
        // this dedicated target topic only, via the normal audited switch.
        // All other revisions still require manual review in that topic.
        const yolo = new ConversationYoloRepo(ctx.db);
        if (
          /^只写[一二三四五六七八九十两\d]{1,3}句(?:话)?$/u.test(revision) &&
          yolo.active(targetConversationId) &&
          !additions.hasApproval(runId) &&
          run.status === "running"
        ) {
          await ctx.local.yolo.set(targetConversationId, false);
          autoApprovalOff = !yolo.active(targetConversationId);
          if (signal.aborted || !resolve(input) || gate.taskHold(targetId, runId) !== held)
            return result("stale");
          if (!autoApprovalOff || additions.pending(runId)) return result("unsupported");
        }
        if (!resumable(runId, targetConversationId, true)) return result("unsupported");
        const requestId = randomUUID();
        const message = await ctx.chat.append({
          botId: targetId,
          topicId: targetConversationId,
          runId,
          requestId,
          mode: "steer",
          spoken: true,
          text: revision,
        });
        // Failed admission, a second pause, a new topic or an intervening approval leaves the
        // hold intact. Never turn a correction into a fresh message or a deferred follow-up.
        const receipt = chatAddition(message);
        if (
          message.runId !== runId ||
          message.conversationId !== targetConversationId ||
          receipt?.requestId !== requestId ||
          receipt.mode !== "steer" ||
          !["queued", "received", "processed"].includes(receipt.state)
        )
          return result("unsupported");
        if (signal.aborted || !resolve(input) || gate.taskHold(targetId, runId) !== held)
          return result("stale");
        if (!resumable(runId, targetConversationId, true)) return result("unsupported");
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        // Admission also rejects a card that appeared while the model was being prepared.
        if (gate.taskHold(targetId, runId) === held && additions.hasApproval(runId))
          withdrawForCorrection(runId);
        return result("unsupported");
      } finally {
        revising.delete(runId);
      }
    }
    if (!revision && !resumable(runId, targetConversationId, false)) return result("unsupported");
    return result(gate.taskHold(targetId, runId, "resume") === null ? "resumed" : "stale");
  }

  const checking = new Set<string>();
  handle("teams.reviewVoice", async (params, request) => {
    if (!request.desktopRenderer) throw new RpcError(-32601, "method_unavailable");
    if (checking.has(params.botId)) return null;
    checking.add(params.botId);
    try {
      return await reviewVoice(ctx, params, request.signal);
    } finally {
      checking.delete(params.botId);
    }
  });
  handle("teams.dispatchBatch", (params: Topic, request) => {
    if (!request.desktopRenderer) throw new RpcError(-32601, "method_unavailable");
    return dispatchBatch(ctx, follower, params);
  });
  handle("teams.controlDispatch", (params: Control, request) => {
    if (!request.desktopRenderer) throw new RpcError(-32601, "method_unavailable");
    return control(params, request.signal);
  });
}
