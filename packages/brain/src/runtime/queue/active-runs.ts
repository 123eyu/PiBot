import type { RunsRepo } from "@pibot/storage";

/** Project committed lifecycle facts, including routine parks and chat approval pauses. */
export function createActiveRunStatus(
  repo: RunsRepo,
  emit: (value: { count: number; groupWork: boolean }) => void,
) {
  const changes = new Set([
    "chat.status",
    "chat.done",
    "chat.error",
    "inbox.changed",
    "routines.changed",
    "approval.requested",
    "approval.resolved",
    "backgroundCommands.changed",
    "groups.changed",
    "power.state",
  ]);
  let disposed = false;
  let scheduled = false;
  let previous: { count: number; groupWork: boolean } | undefined;
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  const refresh = (renew = false) => {
    if (disposed) return;
    const count = repo.activeCount();
    const groupWork = repo.hasLocalGroupWork();
    if (!groupWork) {
      clearTimeout(heartbeat);
      heartbeat = undefined;
    } else if (!heartbeat) {
      heartbeat = setTimeout(() => {
        heartbeat = undefined;
        refresh(true);
      }, 30_000);
      heartbeat.unref();
    }
    if (!renew && count === previous?.count && groupWork === previous.groupWork) return;
    previous = { count, groupWork };
    emit(previous);
  };
  return {
    refresh,
    changed(method: string) {
      if (disposed || scheduled || !changes.has(method)) return;
      scheduled = true;
      // Lifecycle publishers may still be inside a surrounding transaction. Read only once
      // synchronous work has committed (or rolled back), without polling or reading deltas.
      queueMicrotask(() => {
        scheduled = false;
        refresh(method === "power.state");
      });
    },
    dispose() {
      disposed = true;
      clearTimeout(heartbeat);
    },
  };
}
