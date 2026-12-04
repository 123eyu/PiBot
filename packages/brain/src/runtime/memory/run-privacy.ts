import type { RunsRepo } from "@pibot/storage";

/** Persisted origins and ancestry keep restarts, approval continuations and child runs scoped. */
export function restrictRunMemory(runs: RunsRepo, runId: string, resumedFrom?: string): boolean {
  const ownerOrigins = new Set([
    "desktop",
    "phone",
    "editor_acp",
    "routine",
    "runner",
    "bot",
    "system",
  ]);
  const pending = [runId, ...(resumedFrom ? [resumedFrom] : [])];
  const checked = new Set<string>();
  for (const id of pending) {
    if (checked.has(id)) continue;
    checked.add(id);
    const run = runs.get(id);
    if (!run) continue;
    if (run.origin && !ownerOrigins.has(run.origin)) return true;
    if (run.parentRunId) pending.push(run.parentRunId);
    pending.push(...run.ancestry);
  }
  return false;
}
