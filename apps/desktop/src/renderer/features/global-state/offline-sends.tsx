import type { MethodParams } from "@pibot/protocol";
import { useRpc } from "@pibot/renderer-kit";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  editQueuedSends,
  openQueuedSends,
  parseQueuedSend,
  type QueuedSend,
  queuedSendByteLimit,
  queuedSendLimit,
  withQueueClaim,
} from "./queued-send-store.ts";

type Payload = MethodParams["chat.send"];
type Route = Pick<QueuedSend, "draftId" | "groupDraft">;
type QueueStatus = Pick<QueuedSend, "id" | "label" | "status"> & { preview: string };
export type OfflineReceipt = {
  botId?: string;
  groupId?: string;
  threadId?: string;
  conversationId?: string;
  draftId?: string;
};

const OfflineSends = createContext<
  | {
      online: boolean;
      items: QueueStatus[];
      problem?: "draft" | "storage";
      enqueue(label: string, payload: Payload, route?: Route): Promise<boolean>;
      dismiss(id: string): void;
    }
  | undefined
>(undefined);

export function useOfflineSends() {
  return useContext(OfflineSends);
}

export const OFFLINE_SEND_SETTLED = "pibot:offline-send-settled";

export function OfflineSendsProvider({ children }: { children: ReactNode }) {
  const { peer, state } = useRpc();
  const connection = useRef({ peer, state });
  connection.current = { peer, state };
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [items, setItems] = useState<QueuedSend[]>([]);
  const [problem, setProblem] = useState<"draft" | "storage">();
  const [db, setDb] = useState<IDBDatabase>();
  const draining = useRef(false);
  const drainBroken = useRef(false);

  useEffect(() => {
    let database: IDBDatabase | undefined;
    let active = true;
    const start = async () => {
      database = await openQueuedSends();
      if (!active) {
        database.close();
        return;
      }
      const opened = database;
      const entries = await withQueueClaim(() =>
        editQueuedSends(opened, (entries, store) =>
          entries.map((row) => {
            if (row.status !== "sending") return row;
            // No reply survived the previous window. History, never auto-replay, decides what happened.
            const uncertain = { ...row, status: "uncertain" as const, claimId: undefined };
            store.put(uncertain);
            return uncertain;
          }),
        ),
      );
      if (!active) return;
      setItems(entries);
      setDb(database);
    };
    void start().catch(() => {
      if (active) setProblem("storage");
    });
    const update = () => {
      drainBroken.current = false;
      setOnline(navigator.onLine);
    };
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      active = false;
      database?.close();
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const enqueue = useCallback(
    async (label: string, payload: Payload, route?: Route) => {
      if (!db) {
        setProblem("draft");
        return false;
      }
      const bytes = new Blob([JSON.stringify({ payload, ...route })]).size;
      if (bytes > queuedSendByteLimit) {
        setProblem("draft");
        return false;
      }
      const row: QueuedSend = {
        id: crypto.randomUUID(),
        created: Date.now(),
        label: label.slice(0, 200),
        bytes,
        status: "waiting",
        payload,
        ...route,
      };
      try {
        const entries = await editQueuedSends(db, (entries, store) => {
          if (
            entries.length >= queuedSendLimit ||
            entries.reduce((total, entry) => total + entry.bytes, bytes) > queuedSendByteLimit ||
            (row.draftId && entries.some((item) => item.draftId === row.draftId))
          )
            return undefined;
          store.add(parseQueuedSend(row));
          return [...entries, row];
        });
        setProblem(entries ? undefined : "draft");
        if (entries) setItems(entries);
        return !!entries;
      } catch {
        setProblem("draft");
        return false;
      }
    },
    [db],
  );

  const dismiss = useCallback(
    (id: string) => {
      if (!db) return;
      void editQueuedSends(db, (entries, store) => {
        const item = entries.find((entry) => entry.id === id);
        if (!item || item.status === "sending") return entries;
        store.delete(id);
        return entries.filter((entry) => entry.id !== id);
      }).then(setItems, () => setProblem("storage"));
    },
    [db],
  );

  useEffect(() => {
    if (
      !db ||
      !online ||
      !navigator.onLine ||
      state !== "ready" ||
      !peer ||
      draining.current ||
      drainBroken.current ||
      !items.some((entry) => entry.status === "waiting")
    )
      return;
    draining.current = true;
    const write = (row: QueuedSend, status?: QueuedSend["status"]) =>
      editQueuedSends(db, (entries, store) => {
        const claimed = entries.find((entry) => entry.id === row.id);
        if (claimed?.status !== "sending" || claimed.claimId !== row.claimId) return entries;
        if (!status) {
          store.delete(row.id);
          return entries.filter((entry) => entry.id !== row.id);
        }
        const next = { ...row, status, claimId: undefined };
        store.put(next);
        return entries.map((entry) => (entry.id === row.id ? next : entry));
      });
    const drain = async () => {
      const { row, entries } = await editQueuedSends(db, (entries, store) => {
        const pending = entries.find((entry) => entry.status === "waiting");
        if (!pending) return { entries, row: undefined };
        const row = { ...pending, status: "sending" as const, claimId: crypto.randomUUID() };
        store.put(row);
        return { entries: entries.map((entry) => (entry.id === row.id ? row : entry)), row };
      });
      if (!row) return entries;
      setItems(entries);
      if (
        !navigator.onLine ||
        connection.current.peer !== peer ||
        connection.current.state !== "ready"
      )
        return write(row, "waiting");
      let payload = row.payload;
      try {
        if (row.groupDraft) {
          const topic = await peer.call("groups.topics.create", row.groupDraft, {
            timeoutMs: 30000,
          });
          if (topic.id !== row.groupDraft.groupId || topic.topicArchivedAt)
            throw new Error("Queued group topic changed");
          payload = { ...payload, topicId: topic.conversationId };
          if (
            !navigator.onLine ||
            connection.current.peer !== peer ||
            connection.current.state !== "ready"
          )
            return write(row, "waiting");
        }
        const receipt = await peer.call("chat.send", payload, { timeoutMs: 35000 });
        const detail: OfflineReceipt = {
          botId: payload.botId,
          groupId: payload.groupId,
          threadId: payload.threadId,
          conversationId: receipt.conversationId,
          draftId: row.draftId,
        };
        window.dispatchEvent(new CustomEvent(OFFLINE_SEND_SETTLED, { detail }));
      } catch {
        // The response can fail after acceptance. Retaining uncertainty avoids duplicate sends.
        return write(row, "uncertain");
      }
      return write(row);
    };
    void withQueueClaim(drain).then(
      (entries) => {
        draining.current = false;
        setItems(entries);
        setProblem((current) => (current === "storage" ? undefined : current));
      },
      () => {
        draining.current = false;
        drainBroken.current = true;
        setProblem("storage");
      },
    );
  }, [db, items, online, peer, state]);

  return (
    <OfflineSends.Provider
      value={{
        online,
        items: items.map(({ id, label, status, payload }) => ({
          id,
          label,
          status,
          preview: payload.text.slice(0, 160),
        })),
        problem,
        enqueue,
        dismiss,
      }}
    >
      {children}
    </OfflineSends.Provider>
  );
}
