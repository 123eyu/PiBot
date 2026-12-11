import { type MethodResults, RpcError, RpcErrorCodes } from "@pibot/protocol";
import type { OfflineCall } from "../sync.ts";
import type { KeyVault } from "../vault.ts";
import {
  type FallbackStore,
  JUDGMENT_KEY_SLOT,
  type JudgmentIndex,
  SEARCH_KEY_SLOT,
} from "./store.ts";
import type { OfflineTodoPort } from "./tools.ts";

/** A computer from before the fallback data refuses the method; the phone then has none. */
const unsupported = (error: unknown) =>
  error instanceof RpcError &&
  (error.code === RpcErrorCodes.methodNotFound || error.code === RpcErrorCodes.unsupported);

async function clearJudgment(store: FallbackStore, vault: KeyVault, computerId: string) {
  // Drop the index first: even a secure-store failure cannot leave a usable credential.
  await store.saveJudgmentIndex(computerId, undefined);
  await vault.remove(computerId, JUDGMENT_KEY_SLOT);
}

/** Owner 2026-12-11: a shared Jev key stops working 14 days after the last sync that kept it. */
export const JUDGMENT_KEY_TTL_MS = 14 * 86_400_000;
/** NTP-sized corrections only; a clock set back further cannot stretch the 14 days. */
const CLOCK_SLACK_MS = 10 * 60_000;
/**
 * The 14 days count from the last sync. A clock set back before that sync, or before the latest
 * time already seen while holding the key (say from day 13 to day 2), ends it as well.
 */
export function judgmentKeyExpired(index: Pick<JudgmentIndex, "syncedAt" | "seenAt">, now: number) {
  const highWater = Math.max(index.syncedAt, index.seenAt ?? index.syncedAt);
  return now - index.syncedAt > JUDGMENT_KEY_TTL_MS || now < highWater - CLOCK_SLACK_MS;
}
/**
 * Wipe an expired key from the secure store and note it for the computer's audit. The fallback
 * then simply runs without Jev until a later sync with sharing still on delivers it again.
 */
export async function expireJudgment(
  store: FallbackStore,
  vault: KeyVault,
  computerId: string,
  now: number,
) {
  const index = await store.judgmentIndex(computerId);
  if (!index) return false;
  if (!judgmentKeyExpired(index, now)) {
    await store.markJudgmentSeen(computerId, now);
    return false;
  }
  await clearJudgment(store, vault, computerId);
  await store.saveJudgmentExpired(computerId, now);
  return true;
}

/**
 * Computer → phone, after the manifest: the fallback data when its version changed, and the
 * search and judgment keys only while the person shares them.
 */
export async function pullFallback(
  call: OfflineCall,
  store: FallbackStore,
  vault: KeyVault,
  computerId: string,
  signal: AbortSignal,
  now: () => number = Date.now,
) {
  // An expired key is gone before this sync, so it cannot be renewed by it.
  await expireJudgment(store, vault, computerId, now());
  const expired = !!(await store.judgmentExpired(computerId));
  const stored = await store.fallback(computerId);
  const held = await store.searchIndex(computerId);
  const judgment = await store.judgmentIndex(computerId);
  const judgmentDigest =
    judgment && (await vault.get(computerId, JUDGMENT_KEY_SLOT)) ? judgment.digest : undefined;
  const params = {
    ...(stored ? { ifVersion: stored.version } : {}),
    ...(held ? { searchDigest: held.digest } : {}),
  };
  let answer: MethodResults["remote.offline.fallback"];
  let legacy = false;
  try {
    try {
      answer = await call(
        "remote.offline.fallback",
        {
          ...params,
          ...(judgmentDigest ? { judgmentDigest } : {}),
          ...(expired ? { judgmentExpired: true as const } : {}),
        },
        signal,
        20_000,
      );
    } catch (error) {
      if (
        !(judgmentDigest || expired) ||
        !(error instanceof RpcError) ||
        error.code !== RpcErrorCodes.invalidParams
      )
        throw error;
      // A host with the original strict fallback schema may not accept the new fields.
      legacy = true;
      answer = await call(
        "remote.offline.fallback",
        held ? { searchDigest: held.digest } : {},
        signal,
        20_000,
      );
    }
  } catch (error) {
    if (!unsupported(error)) throw error;
    signal.throwIfAborted();
    await clearJudgment(store, vault, computerId);
    if (expired) await store.saveJudgmentExpired(computerId, undefined);
    if (stored?.judgment) {
      const { judgment: _, ...withoutJudgment } = stored;
      await store.saveFallback(computerId, withoutJudgment);
    }
    return undefined;
  }
  signal.throwIfAborted();
  // Delivered, or a host too old to record it: either way it is not repeated.
  if (expired) await store.saveJudgmentExpired(computerId, undefined);
  const config = (answer.data ?? stored)?.judgment;
  // Keep the key only while it is usable here: shared, Jev on and phone fallback routing on.
  const usable = !!config?.shared && config.enabled && config.scenarioEnabled;
  if (legacy || answer.judgmentClear || !usable) {
    if (judgment || stored?.judgment || answer.judgmentClear)
      await clearJudgment(store, vault, computerId);
  } else if (answer.judgmentKey) {
    await store.saveJudgmentIndex(computerId, undefined);
    signal.throwIfAborted();
    try {
      await vault.set(computerId, JUDGMENT_KEY_SLOT, answer.judgmentKey.key);
      signal.throwIfAborted();
      await store.saveJudgmentIndex(computerId, {
        digest: answer.judgmentKey.digest,
        syncedAt: now(),
      });
      signal.throwIfAborted();
    } catch (error) {
      // A late delivery must not recreate a credential after unpairing or clearing this device.
      await clearJudgment(store, vault, computerId);
      throw error;
    }
  } else if (judgment && judgmentDigest) {
    // The computer kept the same key here: this contact restarts the 14 days.
    await store.saveJudgmentIndex(computerId, { digest: judgment.digest, syncedAt: now() });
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
