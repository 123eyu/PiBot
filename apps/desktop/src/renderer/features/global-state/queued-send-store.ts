import { FILE_LIMIT, Methods } from "@pibot/protocol";
import { z } from "zod";

// Enough for one maximum-size file in its encoded form plus ordinary message text.
export const queuedSendByteLimit = Math.ceil((FILE_LIMIT * 4) / 3) + 64 * 1024;
const entry = z.strictObject({
  id: z.string().uuid(),
  created: z.number().int().nonnegative(),
  label: z.string().min(1).max(200),
  bytes: z.number().int().positive().max(queuedSendByteLimit),
  payload: Methods["chat.send"].params,
  groupDraft: Methods["groups.topics.create"].params.optional(),
  draftId: z.string().uuid().optional(),
  claimId: z.string().uuid().optional(),
  status: z.enum(["waiting", "sending", "uncertain"]),
});
export type QueuedSend = z.infer<typeof entry>;
export const parseQueuedSend = (row: QueuedSend) => entry.parse(row);
export const queuedSendLimit = 24;
const storage = "offline-sends";

// Chromium serializes crash recovery and dispatch across windows of the same profile.
export function withQueueClaim<T>(act: () => Promise<T>) {
  return navigator.locks.request("pibot-offline-send-claim", act);
}

export function openQueuedSends() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("pibot-offline-sends", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storage, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Offline send storage is busy"));
  });
}

/** Resolve after commit, so a renderer restart cannot revive a claimed send. */
export function editQueuedSends<T>(
  db: IDBDatabase,
  edit: (entries: QueuedSend[], store: IDBObjectStore) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storage, "readwrite");
    const store = transaction.objectStore(storage);
    let value: T;
    transaction.oncomplete = () => resolve(value);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
    const read = store.getAll(undefined, queuedSendLimit);
    read.onsuccess = () => {
      try {
        const entries = z
          .array(entry)
          .parse(read.result)
          .sort((a, b) => a.created - b.created);
        value = edit(entries, store);
      } catch (error) {
        reject(error);
        transaction.abort();
      }
    };
  });
}
