import {
  OFFLINE_FALLBACK_READ_TOOLS,
  type OfflineFallbackData,
  type OfflineFallbackRoutine,
  type QueueNeed,
} from "@pibot/protocol";
import type { NoticeRoute } from "../../push/decide.ts";
import type { PhoneRoutineRun } from "./store.ts";

/**
 * The seam for a later judgment of whether the phone can do a request at all. Undefined (the
 * default) leaves it to what tools the phone has plus the model's own judgment; "cannot" goes
 * straight to the queue card without a model call, "partial" and "can" run as usual.
 */
export type FallbackJudge = (
  input: { text: string; kind: "message" | "routine"; tools: readonly string[] },
  signal: AbortSignal,
) => Promise<{ verdict: "can" | "partial" | "cannot"; needs: QueueNeed[] } | undefined>;
/** Notices the phone schedules with the system (they show even if the app is closed). */
export interface FallbackNotifier {
  schedule(
    id: string,
    content: { title: string; body: string },
    at: Date,
    route: NoticeRoute,
    computerId: string,
  ): Promise<void>;
  cancel(id: string): Promise<void>;
}
/** The phone's own words (current app language) for notices and fixed replies. */
export type FallbackText = (
  key:
    | "fallbackReminderTitle"
    | "fallbackRoutineDueTitle"
    | "fallbackRoutineDueBody"
    | "fallbackQueuedReply"
    | "fallbackQueuedDeclined"
    | "fallbackRoutineRunLabel",
  vars?: Record<string, string | number>,
) => string;

/** A routine's phone runs look back this far: older due times are simply missed. */
const LOOKBACK_MS = 24 * 3_600_000;
/** Notices for due times further ahead wait for the next sync. */
const AHEAD_MS = 3 * 86_400_000;
export const runKey = (routineId: string, due: string) => `${routineId}@${Date.parse(due)}`;
export const reminderNotice = (id: string) => `pibot-reminder-${id}`;
export const routineNotice = (routineId: string, due: string) =>
  `pibot-routine-${routineId}-${Date.parse(due)}`;

/** Due times passed while no host was reachable and not yet handled on this phone. */
export function dueRuns(
  data: OfflineFallbackData | undefined,
  runs: readonly PhoneRoutineRun[],
  since: number,
  now: number,
) {
  const done = new Set(runs.map((run) => run.key));
  const due: { routine: OfflineFallbackRoutine; due: string }[] = [];
  for (const routine of data?.routines ?? [])
    for (const at of routine.due) {
      const time = Date.parse(at);
      if (time > now || time < Math.max(since, now - LOOKBACK_MS)) continue;
      if (done.has(runKey(routine.id, at))) continue;
      // Only the latest missed time of a routine runs; earlier ones are the same work.
      const index = due.findIndex((entry) => entry.routine.id === routine.id);
      if (index >= 0) {
        const earlier = due[index];
        if (earlier && Date.parse(earlier.due) < time) due[index] = { routine, due: at };
      } else due.push({ routine, due: at });
    }
  return due;
}
/** Upcoming due times to announce with "tap to run" while no host is reachable. */
export function upcoming(data: OfflineFallbackData | undefined, now: number) {
  return (data?.routines ?? []).flatMap((routine) =>
    routine.workflow
      ? []
      : routine.due
          .filter((at) => Date.parse(at) > now && Date.parse(at) < now + AHEAD_MS)
          .map((at) => ({ routine, due: at })),
  );
}
/** Auto-approve on the phone covers reading only; everything else asks or waits for a host. */
export const routineTools = (tools: readonly string[]) =>
  tools.filter(
    (name) =>
      (OFFLINE_FALLBACK_READ_TOOLS as readonly string[]).includes(name) ||
      name === "queue_for_host" ||
      name === "draft_save" ||
      name === "todo_list" ||
      name === "reminder_set",
  );
export const fill = (template: string, vars: Record<string, string>) =>
  template.replace(/\{\{(\w+)\}\}/g, (all, name: string) => vars[name] ?? all);
