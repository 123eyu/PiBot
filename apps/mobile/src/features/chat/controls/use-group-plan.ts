import type { GroupTask, MethodParams } from "@pibot/protocol";
import { useEffect, useMemo, useState } from "react";
import { useLinkState, useRuntime } from "../../../runtime/context.tsx";
import { StoredGroupPlanSchema, storeKeys } from "../../../storage/phone-store.ts";
import {
  continuePlan,
  type GroupPlanState,
  planView,
  readGroupPlan,
  readGroupTasks,
  retryStep,
  setGroupPaused,
} from "./group-plan.ts";
import { type ChatScope, scopeKey } from "./scope.ts";
import { useRemoteValue } from "./use-remote-value.ts";

/**
 * The group's current plan with live step states, for the strip chip and the task progress
 * sheet. Retry and continue call the same methods as the desktop cards, so both stay identical.
 */
export function useGroupPlan(scope: ChatScope | undefined) {
  const runtime = useRuntime(),
    mobile = useLinkState();
  const store = runtime.storage.store;
  const group = scope?.kind === "group" ? scope : undefined;
  const cacheKey =
    mobile.selectedId && group ? storeKeys.groupPlan(mobile.selectedId, group.id) : undefined;
  const [cached, setCached] = useState<GroupPlanState | undefined>(() =>
    cacheKey ? store.peek(cacheKey, StoredGroupPlanSchema) : undefined,
  );
  // Seed from local cache immediately so opening a group chat shows its last plan state before online.
  useEffect(() => {
    if (!cacheKey) {
      setCached(undefined);
      return;
    }
    const warm = store.peek(cacheKey, StoredGroupPlanSchema);
    setCached(warm);
    if (warm) return;
    let active = true;
    void store
      .read(cacheKey, StoredGroupPlanSchema)
      .then((saved) => {
        if (active && saved) setCached(saved);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [cacheKey, store]);
  const state = useRemoteValue(
    group ? `groupplan:${scopeKey(group)}` : undefined,
    async (signal) => {
      const next = await readGroupPlan(runtime, (group as ChatScope).id, signal);
      signal.throwIfAborted();
      if (cacheKey) {
        if (next) {
          setCached(next);
          void store.write(cacheKey, next).catch(() => undefined);
        } else {
          setCached(undefined);
          void runtime.storage.data.removePrefix(cacheKey).catch(() => undefined);
        }
      }
      return next;
    },
    // A step settling changes its task (group.task); start, replan and stop change the card.
    [
      "groups.plan.changed",
      "groups.changed",
      "group.task",
      "approval.requested",
      "approval.resolved",
      "execution.question.answered",
    ],
  );
  const value = state.value === undefined ? cached : (state.value ?? undefined);
  const view = useMemo(() => (value ? planView(value) : undefined), [value]);
  const after = () => void state.load();
  return {
    ...state,
    view,
    answer: (messageId: string, reply: MethodParams["execution.question.answer"]["reply"]) =>
      state.write.run(async (signal) => {
        if (!group) return;
        await runtime.call("execution.question.answer", { messageId, reply }, signal, 35_000);
        signal.throwIfAborted();
        after();
        return true;
      }),
    choose: (choice: MethodParams["groups.plan.choose"]["choice"]) =>
      state.write.run(async (signal) => {
        if (!group || !value?.progress?.choice) return;
        const result = await runtime.call(
          "groups.plan.choose",
          {
            groupId: group.id,
            workflowRunId: value.progress.workflowRunId,
            choice,
            confirmed: true,
          },
          signal,
          15_000,
        );
        signal.throwIfAborted();
        after();
        return result.newPlanGoal ?? "";
      }),
    retry: (stepId: string) =>
      state.write.run(async (signal) => {
        const workflowRunId = value?.progress?.workflowRunId;
        if (!group || !workflowRunId) return;
        await retryStep(runtime, group.id, workflowRunId, stepId, signal);
        signal.throwIfAborted();
        after();
        return true;
      }),
    continue: () =>
      state.write.run(async (signal) => {
        if (!group || !value) return;
        await continuePlan(runtime, group.id, value.messageId, signal);
        signal.throwIfAborted();
        after();
        return true;
      }),
    /** Maintainers 2026-11-20: the group's pause / continue, same as the desktop bar and header switch. */
    setPaused: (paused: boolean) =>
      state.write.run(async (signal) => {
        if (!group) return;
        await setGroupPaused(runtime, group.id, paused, signal);
        signal.throwIfAborted();
        after();
        return true;
      }),
  };
}
/**
 * Open tasks for the plan sheet's links to approvals, and for matching pending approvals
 * on older computers that do not publish the group approval timeline.
 */
export function useGroupThreads(scope: ChatScope | undefined) {
  const runtime = useRuntime();
  const group = scope?.kind === "group" ? scope : undefined;
  const state = useRemoteValue(
    group ? `groupthreads:${scopeKey(group)}` : undefined,
    async (signal) => {
      if (!group) return [];
      const tasks: GroupTask[] = [];
      let before: string | undefined;
      for (;;) {
        const page = await readGroupTasks(runtime, group.id, "open", signal, before);
        tasks.push(...page);
        if (page.length < 30) return tasks;
        const next = page.at(-1)?.id;
        if (!next || next === before) throw new Error("Repeated group task cursor");
        before = next;
      }
    },
    ["group.task", "groups.changed", "approval.requested"],
  );
  return state.value ?? [];
}
