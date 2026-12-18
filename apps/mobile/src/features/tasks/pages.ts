import { routineCheckAccessFixable } from "@pibot/client-core";
import {
  ContinuationPendingSchema,
  type MethodResults,
  Methods,
  RoutineCheckAccessNeedsSchema,
  RoutineCheckSchema,
  RoutineCheckSummarySchema,
} from "@pibot/protocol";
import { z } from "zod";
import type { MobileRuntime } from "../../runtime/runtime.ts";
import type { Conversation } from "../conversations/model.ts";
import { RECORD_WINDOW_MS } from "../records/model.ts";

export type Run = MethodResults["chat.runs"][number];
export type RoutineRun = MethodResults["routines.history"][number];
const RUN_SOURCES = 20,
  CHECK_SOURCES = 20,
  PARALLEL = 4;

export const RoutineCheckEntrySchema = z.object({
  routineId: z.string(),
  botId: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  check: RoutineCheckSchema,
  summary: RoutineCheckSummarySchema,
  // The card a failing check can be fixed with ("Allow reading…"); never from an older computer.
  access: RoutineCheckAccessNeedsSchema.optional(),
});
export type RoutineCheckEntry = z.infer<typeof RoutineCheckEntrySchema>;

export const TaskCenterSchema = z.object({
  runs: Methods["chat.runs"].result,
  routines: Methods["routines.history"].result,
  chains: z.array(ContinuationPendingSchema).max(50),
  pausedUntil: z.string().max(40).nullable(),
  // Optional so snapshots cached before these fields (or older hosts) still parse cleanly.
  next: Methods["routines.summary"].result.shape.next.optional(),
  /** When this copy was read: the phone says how current routine results are while offline. */
  syncedAt: z.iso.datetime().optional(),
  checkSummaries: z.record(z.string(), RoutineCheckSummarySchema).optional(),
  checkRoutines: z.array(RoutineCheckEntrySchema).max(50).optional(),
  routineList: Methods["routines.list"].result.optional(),
});
export type TaskCenter = z.infer<typeof TaskCenterSchema>;
export type ListedRoutine = MethodResults["routines.list"][number];

async function optional<T>(read: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (signal.aborted) throw error;
    // Older hosts may not support newer check-first RPCs; degrade quietly.
    return undefined;
  }
}

async function readCheckSummaries(runtime: MobileRuntime, signal: AbortSignal) {
  const listed = await optional(runtime.call("routines.list", { limit: 50 }, signal), signal);
  const routineList = listed?.filter((routine) => !routine.deletedAt);
  const withCheck = (routineList ?? [])
    .filter((routine) => routine.check != null)
    .slice(0, CHECK_SOURCES);
  if (!withCheck.length) return routineList ? { routineList } : undefined;
  const checkSummaries: Record<string, z.infer<typeof RoutineCheckSummarySchema>> = {};
  const checkRoutines: RoutineCheckEntry[] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < withCheck.length) {
      const routine = withCheck[cursor++];
      if (!routine?.check) continue;
      const summary = await optional(
        runtime.call("routines.checkStatus", { id: routine.id }, signal),
        signal,
      );
      if (!summary) continue;
      checkSummaries[routine.id] = summary;
      // Asked only for a notice it can fix; an older computer answers "method not found" and
      // the phone then offers no button.
      const access =
        summary.failureNoticeActive && routineCheckAccessFixable(summary.lastErrorCode)
          ? await optional(
              runtime.call(
                "routines.checkAccess",
                { botId: routine.botId, routineId: routine.id },
                signal,
              ),
              signal,
            )
          : undefined;
      checkRoutines.push({
        routineId: routine.id,
        botId: routine.botId,
        name: routine.name,
        enabled: routine.enabled,
        check: routine.check,
        summary,
        ...(access?.status === "confirm" ? { access } : {}),
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, withCheck.length) }, worker));
  return {
    ...(routineList ? { routineList } : {}),
    ...(checkRoutines.length ? { checkSummaries, checkRoutines } : {}),
  };
}

/**
 * chat.runs is scoped to one Bot or group, so the center reads the most recent conversations a
 * few at a time (the remote gateway caps concurrent requests). The computer
 * returns the last 3 days of runs to a phone, so the center shows the same window.
 */
async function readRuns(runtime: MobileRuntime, rows: Conversation[], signal: AbortSignal) {
  const sources = rows.slice(0, RUN_SOURCES);
  const runs: Run[] = [];
  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const row = sources[next++] as Conversation;
      const page = await runtime.call(
        "chat.runs",
        { ...(row.kind === "bot" ? { botId: row.id } : { groupId: row.id }), limit: 20 },
        signal,
      );
      runs.push(...page);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  const since = Date.now() - RECORD_WINDOW_MS;
  const unique = new Map(
    runs.filter((run) => Date.parse(run.createdAt) >= since).map((run) => [run.id, run]),
  );
  return [...unique.values()]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 200);
}
export async function readTaskCenter(
  runtime: MobileRuntime,
  rows: Conversation[],
  signal: AbortSignal,
): Promise<TaskCenter> {
  const from = new Date(Date.now() - RECORD_WINDOW_MS).toISOString();
  const [runs, routines, chains, summary, checks] = await Promise.all([
    readRuns(runtime, rows, signal),
    runtime.call("routines.history", { from, limit: 100 }, signal),
    runtime.call("continuations.list", { limit: 50 }, signal),
    runtime.call("routines.summary", undefined, signal),
    readCheckSummaries(runtime, signal),
  ]);
  return {
    runs,
    routines,
    chains: chains.items,
    pausedUntil: summary.pausedUntil,
    next: summary.next,
    syncedAt: new Date().toISOString(),
    ...(checks ?? {}),
  };
}
export const isActive = (run: Run) => ["queued", "running", "waiting"].includes(run.status);
/** One row per routine: its most recent run in the window (history is newest first). */
export function latestByRoutine(routines: RoutineRun[]) {
  const seen = new Map<string, RoutineRun>();
  for (const run of routines)
    if (run.routineId && !seen.has(run.routineId)) seen.set(run.routineId, run);
  return [...seen.values()];
}
export function retryParams(run: Run) {
  return run.groupId && run.taskId
    ? {
        source: "group" as const,
        botId: run.botId,
        conversationId: run.conversationId,
        failedRunId: run.id,
        groupId: run.groupId,
        taskId: run.taskId,
      }
    : {
        source: "dm" as const,
        botId: run.botId,
        conversationId: run.conversationId,
        failedRunId: run.id,
      };
}
