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

type Topic = MethodParams["teams.dispatchBatch"];
type Control = MethodParams["teams.controlDispatch"];
type Result = MethodResults["teams.controlDispatch"];

/** Bind a receipt to its original run. The client cannot nominate a recipient or a group scope. */
export function registerDispatchControl(
  ctx: CapabilityContext,
  handle: RegisterRpc,
  follower: DispatchFollower,
) {
  const repo = new PiDispatchesRepo(ctx.db);
  const topics = new ConversationsRepo(ctx.db);
  const runs = new RunsRepo(ctx.db);
  const jobs = new BackgroundCommandsRepo(ctx.db);
  const additions = new ChatAdditionsRepo(ctx.db);
  const revising = new Set<string>();

  function batch({ botId, conversationId }: Topic) {
    if (topics.currentDmIfPresent(botId)?.id !== conversationId) return [];
    return repo.latestBatch(botId, conversationId);
  }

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

  function resolve(input: Control) {
    return batch(input).find((item) => item.id === input.dispatchId && item.runId === input.runId);
  }

  function resumable(runId: string, conversationId: string, revision: boolean) {
    const run = runs.get(runId);
    if (!run || run.finishedAt || run.stopReason) return false;
    if (additions.hasApproval(runId)) {
      // A click from a second device must not authorize the old operation after a correction.
      // Never submit a new one on the strength of the old card.
      if (revision) ctx.local.approvals.withdrawForCorrection(runId);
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
    const result = (state: Result["state"]): Result => ({
      state,
      backgroundCount: jobs.unsettledFor(runId),
    });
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
    if (!held || !resumable(runId, targetConversationId, !!revision)) return result("unsupported");
    if (revision) {
      if (additions.pending(runId)) return result("unsupported");
      revising.add(runId);
      try {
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
          ctx.local.approvals.withdrawForCorrection(runId);
        return result("unsupported");
      } finally {
        revising.delete(runId);
      }
    }
    return result(gate.taskHold(targetId, runId, "resume") === null ? "resumed" : "stale");
  }

  handle("teams.dispatchBatch", (params: Topic, request) => {
    if (!request.desktopRenderer) throw new RpcError(-32601, "method_unavailable");
    return batch(params).map(snapshot);
  });
  handle("teams.controlDispatch", (params: Control, request) => {
    if (!request.desktopRenderer) throw new RpcError(-32601, "method_unavailable");
    return control(params, request.signal);
  });
}
