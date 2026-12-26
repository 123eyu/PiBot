import { setTimeout as sleep } from "node:timers/promises";
import type { LocalToolCall } from "@pibot/agent";
import { explainPolicyResult, OUTWARD_STEP_CONFIRM, type PolicyResult } from "@pibot/policy";
import type { Approval, ApprovalFact } from "@pibot/protocol-base";
import type { ToolRunContext } from "../../core/local-types.ts";
import { startedByOthers } from "../../core/person-words.ts";
import type { LocalService } from "../../local-service.ts";
import type { ComputerRunContext } from "./port.ts";

/** What became of the question; everything but "allowed" means that nothing was sent. */
export type OutwardAnswer =
  | "allowed"
  | "declined"
  /** Nobody answered in time. */
  | "expired"
  /** The same, after the short wait of a run that keeps a folder from others. */
  | "expired_files"
  /** A run of the person's own needs the folder this one holds. */
  | "folder_needed"
  /** A new message came into the same conversation. */
  | "new_message"
  | "too_many";

export type AskOutward = (
  context: ComputerRunContext,
  call: LocalToolCall,
  card: (language: "zh" | "en") => {
    title: string;
    lead: string;
    facts: ApprovalFact[];
    outward?: Approval["outward"];
  },
  signal: AbortSignal,
) => Promise<OutwardAnswer>;

const WAIT_MS = 24 * 60 * 60 * 1000;
/** Another writer waits ten minutes for a folder, so none of them fails because of a card. */
const WAIT_WITH_FILES_MS = 2 * 60 * 1000;
const WAITING_PER_BOT = 2;
const LOOK_MS = 500;
/** A timer can end a little before the clock says so. */
const TIMER_EARLY_MS = 50;

/**
 * Runs that wait for the person before an outward step. A waiting run must never hold up the
 * person's own chats and routines: few wait per Bot, each gives its task's place to its siblings,
 * and it stops waiting when its folder or its conversation is needed.
 */
export class OutwardWaits {
  private readonly waiting = new Map<string, number>();
  constructor(
    private readonly local: LocalService,
    private readonly waitMs = { long: WAIT_MS, withFiles: WAIT_WITH_FILES_MS, look: LOOK_MS },
  ) {}

  async ask(
    context: ToolRunContext,
    ...[call, card, signal]: Tail<Parameters<AskOutward>>
  ): Promise<OutwardAnswer> {
    signal.throwIfAborted();
    const count = this.waiting.get(context.botId) ?? 0;
    if (count >= WAITING_PER_BOT) return "too_many";
    this.waiting.set(context.botId, count + 1);
    const { local } = this;
    const files = local.writeLocks.holdsAny(context.runId);
    const waitMs = files ? this.waitMs.withFiles : this.waitMs.long;
    const stop = new AbortController();
    const until = Date.now() + waitMs;
    let needed: "folder_needed" | "new_message" | undefined;
    const look = setInterval(() => {
      needed ??= this.needed(context);
      if (needed) stop.abort();
    }, this.waitMs.look);
    let lent = false;
    let byPerson = false;
    try {
      lent = local.tasks.lendSlot(context.runId);
      const status = await local.approvals.request(
        // Here the run itself waits; it is not parked and started again as a chat is.
        { ...context, pauseForApproval: undefined, signal: AbortSignal.any([signal, stop.signal]) },
        { ...call, input: {} },
        evaluation(signal),
        { available: true, reason: "command_isolation_not_applicable" },
        async () => evaluation(signal),
        undefined,
        {
          requested() {},
          // A standing consent or YOLO is no answer to this card.
          resolved(_approval, by) {
            byPerson = by === "user";
          },
        },
        undefined,
        { text: card, waitMs },
      );
      signal.throwIfAborted();
      if (needed) return needed;
      if (status === "allowed" && byPerson) {
        clearInterval(look);
        while (lent && !local.tasks.retakeSlot(context.runId))
          await sleep(this.waitMs.look, undefined, { signal });
        lent = false;
        return "allowed";
      }
      if (status === "allowed" || status === "denied" || Date.now() < until - TIMER_EARLY_MS)
        return "declined";
      return files ? "expired_files" : "expired";
    } finally {
      clearInterval(look);
      // The run goes on to its last sentence, or ends; either way it is counted off once.
      if (lent) local.tasks.retakeSlot(context.runId, true);
      const left = (this.waiting.get(context.botId) ?? 1) - 1;
      if (left > 0) this.waiting.set(context.botId, left);
      else this.waiting.delete(context.botId);
    }
  }

  private needed(context: ToolRunContext) {
    const { db } = this.local.deps;
    if (
      this.local.writeLocks
        .waitingFor(context.runId)
        .some((owner) => !startedByOthers(db, owner.runId))
    )
      return "folder_needed" as const;
    const next =
      context.conversationId &&
      db
        .prepare("SELECT 1 FROM runs WHERE conversation_id=? AND status='queued' AND id<>? LIMIT 1")
        .get(context.conversationId, context.runId);
    return next ? ("new_message" as const) : undefined;
  }
}

type Tail<T extends unknown[]> = T extends [unknown, ...infer R] ? R : never;

function evaluation(signal: AbortSignal): PolicyResult {
  const reason = signal.aborted ? "changed" : OUTWARD_STEP_CONFIRM;
  return explainPolicyResult(
    {
      decision: signal.aborted ? "deny" : "ask",
      risk: "normal",
      category: "computer",
      reason,
      canRemember: false,
      facts: [],
    },
    "boundary",
    reason,
  );
}

const services = new WeakMap<LocalService, OutwardWaits>();
/** One count per running app, whichever run asks. */
export function outwardWaits(local: LocalService) {
  const known = services.get(local) ?? new OutwardWaits(local);
  services.set(local, known);
  return known;
}
