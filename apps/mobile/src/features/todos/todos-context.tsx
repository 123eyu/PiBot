import { createContext, type ReactNode, useContext, useEffect, useRef } from "react";
import type { OfflineTodoPort } from "../../offline/fallback/tools.ts";
import { useOfflineEngine } from "../../offline/OfflineProvider.tsx";
import type { TodoFields } from "./model.ts";
import { useTodosState } from "./use-todos.ts";

const Context = createContext<ReturnType<typeof useTodosState> | null>(null);
/**
 * Mounted with the other providers, not on the tab: edits made offline are replayed on reconnect
 * even when the To-dos tab is not opened again. The phone's own model edits the same list through
 * the same queue while no host is reachable.
 */
export function TodosProvider({ children }: { children: ReactNode }) {
  const state = useTodosState();
  const latest = useRef(state);
  latest.current = state;
  const engine = useOfflineEngine();
  useEffect(() => {
    const row = (id: string) => {
      const found = latest.current.rows.find((item) => item.id === id);
      if (!found) throw new Error("todo_not_found");
      return found;
    };
    const fields = (id: string): TodoFields => {
      const found = row(id);
      return {
        title: found.title,
        dueAt: found.dueAt,
        color: found.color,
        sticker: found.sticker,
        endAt: found.endAt,
      };
    };
    const port: OfflineTodoPort = {
      rows: () =>
        latest.current.rows.map((item) => ({
          id: item.id,
          title: item.title,
          dueAt: item.dueAt,
          status: item.status,
        })),
      create: async (value, requestId) => {
        const id = crypto.randomUUID();
        await latest.current.create(
          { title: value.title, dueAt: value.dueAt, color: "apricot", sticker: null, endAt: null },
          { id, requestId: requestId ?? crypto.randomUUID() },
        );
        return id;
      },
      update: (id, value) => latest.current.update(row(id), { ...fields(id), ...value }),
      setStatus: (id, status) => latest.current.setStatus(row(id), status),
    };
    return engine.attachTodos(port);
  }, [engine]);
  return <Context.Provider value={state}>{children}</Context.Provider>;
}
export function useTodos() {
  const value = useContext(Context);
  if (!value) throw new Error("todos_unavailable");
  return value;
}
