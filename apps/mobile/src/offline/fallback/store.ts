import {
  IdSchema,
  OfflineDraftSchema,
  OfflineFallbackDataSchema,
  OfflineSearchProviderSchema,
  QueueNeedSchema,
} from "@pibot/protocol";
import { z } from "zod";
import type { LocalData } from "../../storage/types.ts";
import type { OfflineStore } from "../store.ts";

// The phone's own records while it stands in for its hosts, per paired computer, next to the
// offline topics (`offline:<computer>:` rows: cleared with them on unpair, revoke or the
// computer's clear). No secret is here: shared keys live in the secure store.

const at = z.iso.datetime({ offset: true });
export const QueueItemSchema = z.strictObject({
  /** Also the outbox message's client ID, so a host never takes the same task twice. */
  clientId: IdSchema,
  botId: IdSchema.optional(),
  groupId: IdSchema.optional(),
  task: z.string().min(1).max(1000),
  where: z.string().max(200).optional(),
  needs: z.array(QueueNeedSchema).max(8),
  source: z.enum(["chat", "group", "routine"]),
  createdAt: at,
  /** waiting: no host · starting: a host is back, the short cancel window runs · sent: handed over. */
  state: z.enum(["waiting", "starting", "sent", "cancelled"]),
  startAt: at.optional(),
});
export type QueueItem = z.infer<typeof QueueItemSchema>;
export const ReminderSchema = z.strictObject({
  id: IdSchema,
  botId: IdSchema,
  text: z.string().min(1).max(500),
  at,
  /** Became a dated to-do on the computer. */
  synced: z.boolean(),
});
export type Reminder = z.infer<typeof ReminderSchema>;
export const PhoneRoutineRunSchema = z.strictObject({
  key: z.string().max(120),
  routineId: IdSchema,
  botId: IdSchema,
  name: z.string().max(40),
  due: at,
  ranAt: at,
  status: z.enum(["ran", "partial", "missed", "failed"]),
  /** A missed run the person may run again on the host once it is back. */
  rerun: z.enum(["offered", "requested", "done"]).optional(),
});
export type PhoneRoutineRun = z.infer<typeof PhoneRoutineRunSchema>;
const SearchIndexSchema = z.strictObject({
  provider: OfflineSearchProviderSchema,
  digest: z.string().regex(/^[a-f0-9]{16,64}$/),
});
/** The secure-store slot of the shared search key (beside the model grants). */
export const SEARCH_KEY_SLOT = "fallback-search";
/** Jev credentials never enter the fallback data, only this secure-store slot. */
export const JUDGMENT_KEY_SLOT = "fallback-judgment";
const JudgmentIndexSchema = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{16,64}$/),
  /** Wall-clock ms of the last successful sync with this computer that kept the key. */
  syncedAt: z.number().int().nonnegative(),
  /** The latest wall-clock time seen while holding it (only rises; missing means syncedAt). */
  seenAt: z.number().int().nonnegative().optional(),
});
export type JudgmentIndex = z.infer<typeof JudgmentIndexSchema>;
/** The key ran out on the phone; told to the computer once on the next contact. */
const JudgmentExpiredSchema = z.strictObject({ at: z.number().int().nonnegative() });
const QUEUE_MAX = 50;
const REMINDERS_MAX = 100;
const DRAFTS_MAX = 40;
const RUNS_MAX = 100;

const key = {
  data: (c: string) => `offline:${c}:fallback`,
  search: (c: string) => `offline:${c}:fallback-search`,
  judgment: (c: string) => `offline:${c}:fallback-judgment`,
  // Not under the judgment prefix: clearing the key must keep this note for the computer.
  judgmentExpired: (c: string) => `offline:${c}:judgment-expired`,
  queue: (c: string) => `offline:${c}:queue`,
  reminders: (c: string) => `offline:${c}:reminders`,
  drafts: (c: string) => `offline:${c}:drafts`,
  runs: (c: string) => `offline:${c}:routine-runs`,
  online: (c: string) => `offline:${c}:last-online`,
};
async function read<T>(data: LocalData, name: string, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await data.get(name));
  return parsed.success ? parsed.data : undefined;
}

/** Read-modify-write rows go through the offline store's single lane. */
export class FallbackStore {
  constructor(
    private readonly data: LocalData,
    private readonly lane: OfflineStore,
  ) {}
  /** The last time a host answered a sync: routines due after it were not run by a host. */
  lastOnline(computerId: string) {
    return read(this.data, key.online(computerId), z.number().int().nonnegative());
  }
  saveLastOnline(computerId: string, at: number) {
    return this.lane.serial(() => this.data.put(key.online(computerId), at));
  }
  fallback(computerId: string) {
    return read(this.data, key.data(computerId), OfflineFallbackDataSchema);
  }
  saveFallback(computerId: string, value: z.infer<typeof OfflineFallbackDataSchema>) {
    return this.lane.serial(() =>
      this.data.put(key.data(computerId), OfflineFallbackDataSchema.parse(value)),
    );
  }
  searchIndex(computerId: string) {
    return read(this.data, key.search(computerId), SearchIndexSchema);
  }
  saveSearchIndex(computerId: string, value: z.infer<typeof SearchIndexSchema> | undefined) {
    return this.lane.serial(() =>
      value
        ? this.data.put(key.search(computerId), SearchIndexSchema.parse(value))
        : this.data.removePrefix(key.search(computerId)),
    );
  }
  judgmentIndex(computerId: string) {
    return read(this.data, key.judgment(computerId), JudgmentIndexSchema);
  }
  saveJudgmentIndex(computerId: string, value: z.infer<typeof JudgmentIndexSchema> | undefined) {
    return this.lane.serial(() =>
      value
        ? this.data.put(key.judgment(computerId), JudgmentIndexSchema.parse(value))
        : this.data.removePrefix(key.judgment(computerId)),
    );
  }
  /**
   * Raise the high-water mark of the wall clock for the held key, in the store's lane so a key
   * delivered meanwhile is never rewritten. Minute steps are enough and spare the writes.
   */
  markJudgmentSeen(computerId: string, at: number) {
    return this.lane.serial(async () => {
      const index = await this.judgmentIndex(computerId);
      if (!index || at - (index.seenAt ?? index.syncedAt) < 60_000) return;
      await this.data.put(
        key.judgment(computerId),
        JudgmentIndexSchema.parse({ ...index, seenAt: at }),
      );
    });
  }
  judgmentExpired(computerId: string) {
    return read(this.data, key.judgmentExpired(computerId), JudgmentExpiredSchema);
  }
  saveJudgmentExpired(computerId: string, at: number | undefined) {
    return this.lane.serial(() =>
      at === undefined
        ? this.data.removePrefix(key.judgmentExpired(computerId))
        : this.data.put(key.judgmentExpired(computerId), JudgmentExpiredSchema.parse({ at })),
    );
  }
  queue(computerId: string) {
    return read(this.data, key.queue(computerId), z.array(QueueItemSchema).max(QUEUE_MAX)).then(
      (v) => v ?? [],
    );
  }
  /** One change to the queue; finished items older than a day are let go. */
  updateQueue(computerId: string, change: (items: QueueItem[]) => QueueItem[]) {
    return this.lane.serial(async () => {
      const day = Date.now() - 86_400_000;
      const next = change(await this.queue(computerId)).filter(
        (item) =>
          (item.state !== "sent" && item.state !== "cancelled") || Date.parse(item.createdAt) > day,
      );
      if (next.length > QUEUE_MAX) throw new Error("queue_full");
      await this.data.put(key.queue(computerId), next);
      return next;
    });
  }
  reminders(computerId: string) {
    return read(
      this.data,
      key.reminders(computerId),
      z.array(ReminderSchema).max(REMINDERS_MAX),
    ).then((v) => v ?? []);
  }
  updateReminders(computerId: string, change: (items: Reminder[]) => Reminder[]) {
    return this.lane.serial(async () => {
      const next = change(await this.reminders(computerId))
        // Synced reminders a week past are only history.
        .filter((item) => !item.synced || Date.parse(item.at) > Date.now() - 7 * 86_400_000)
        .slice(-REMINDERS_MAX);
      await this.data.put(key.reminders(computerId), next);
      return next;
    });
  }
  drafts(computerId: string) {
    return read(
      this.data,
      key.drafts(computerId),
      z.array(OfflineDraftSchema).max(DRAFTS_MAX),
    ).then((v) => v ?? []);
  }
  updateDrafts(
    computerId: string,
    change: (items: z.infer<typeof OfflineDraftSchema>[]) => z.infer<typeof OfflineDraftSchema>[],
  ) {
    return this.lane.serial(async () => {
      const next = change(await this.drafts(computerId));
      if (next.length > DRAFTS_MAX) throw new Error("drafts_full");
      await this.data.put(key.drafts(computerId), next);
      return next;
    });
  }
  runs(computerId: string) {
    return read(this.data, key.runs(computerId), z.array(PhoneRoutineRunSchema).max(RUNS_MAX)).then(
      (v) => v ?? [],
    );
  }
  updateRuns(computerId: string, change: (items: PhoneRoutineRun[]) => PhoneRoutineRun[]) {
    return this.lane.serial(async () => {
      const next = change(await this.runs(computerId)).slice(-RUNS_MAX);
      await this.data.put(key.runs(computerId), next);
      return next;
    });
  }
}
