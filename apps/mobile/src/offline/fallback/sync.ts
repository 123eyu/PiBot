import { type MethodResults, RpcError, RpcErrorCodes } from "@pibot/protocol";
import type { OfflineCall } from "../sync.ts";
import type { KeyVault } from "../vault.ts";
import { type FallbackStore, SEARCH_KEY_SLOT } from "./store.ts";
import type { OfflineTodoPort } from "./tools.ts";

/** A computer from before the fallback data refuses the method; the phone then has none. */
const unsupported = (error: unknown) =>
  error instanceof RpcError &&
  (error.code === RpcErrorCodes.methodNotFound || error.code === RpcErrorCodes.unsupported);

/**
 * Computer → phone, after the manifest: the fallback data when its version changed, and the
 * search key only while the person shares it (a cleared or changed share removes the phone's).
 */
export async function pullFallback(
  call: OfflineCall,
  store: FallbackStore,
  vault: KeyVault,
  computerId: string,
  signal: AbortSignal,
) {
  const stored = await store.fallback(computerId);
  const held = await store.searchIndex(computerId);
  let answer: MethodResults["remote.offline.fallback"];
  try {
    answer = await call(
      "remote.offline.fallback",
      {
        ...(stored ? { ifVersion: stored.version } : {}),
        ...(held ? { searchDigest: held.digest } : {}),
      },
      signal,
      20_000,
    );
  } catch (error) {
    if (!unsupported(error)) throw error;
    return undefined;
  }
  signal.throwIfAborted();
  if (answer.data) await store.saveFallback(computerId, answer.data);
  if (answer.searchKey) {
    await vault.set(computerId, SEARCH_KEY_SLOT, answer.searchKey.key);
    await store.saveSearchIndex(computerId, {
      provider: answer.searchKey.provider,
      digest: answer.searchKey.digest,
    });
  } else if (answer.searchClear) {
    await vault.remove(computerId, SEARCH_KEY_SLOT);
    await store.saveSearchIndex(computerId, undefined);
  }
  return answer.data ?? stored;
}

/**
 * Phone → computer: drafts into the Bot's drafts/ folder (each kept until the computer has it),
 * and reminders as dated to-dos through the To-dos tab's own queue, which replays them in order
 * with the rest of the to-do edits.
 */
export async function pushFallback(
  call: OfflineCall,
  store: FallbackStore,
  todos: OfflineTodoPort | undefined,
  computerId: string,
  signal: AbortSignal,
) {
  const drafts = await store.drafts(computerId);
  for (let index = 0; index < drafts.length; index += 20) {
    signal.throwIfAborted();
    const batch = drafts.slice(index, index + 20);
    try {
      const { accepted } = await call(
        "remote.offline.fallbackUpload",
        { drafts: batch },
        signal,
        60_000,
      );
      const done = new Set(accepted);
      await store.updateDrafts(computerId, (rows) => rows.filter((row) => !done.has(row.clientId)));
    } catch (error) {
      if (signal.aborted || !unsupported(error)) throw error;
      break;
    }
  }
  if (!todos) return;
  for (const reminder of await store.reminders(computerId)) {
    if (reminder.synced) continue;
    signal.throwIfAborted();
    await todos.create({ title: reminder.text, dueAt: reminder.at }, reminder.id);
    await store.updateReminders(computerId, (rows) =>
      rows.map((row) => (row.id === reminder.id ? { ...row, synced: true } : row)),
    );
  }
}
