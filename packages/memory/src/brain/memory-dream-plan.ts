import { AgentError, MemoryDraftBudgetError, type MemoryDraftUsage } from "@pibot/agent";
import { memoryWritePolicy } from "@pibot/policy";
import { IdSchema, type Memory, type MemoryModelFallback, RpcError } from "@pibot/protocol-base";
import {
  type DreamRun,
  type MemoryDreamRepo,
  memoryMaintenanceUsage,
  memorySimilarityQualifiers,
  normalizeMemory,
  SettingsRepo,
} from "@pibot/storage";
import { z } from "zod";
import {
  compareNoteAuthority,
  haveDifferentConditions,
  isProtectedFromAutoRetire,
} from "./memory-conflict.ts";
import {
  conflictingWording,
  type DreamComparisonState,
  eligibleForAutomaticChange,
  loadDreamComparisonState,
  loadDreamDeclined,
} from "./memory-dream-program.ts";
import { redundantRemovePairs } from "./memory-dream-redundant.ts";
import {
  buildDreamReflection,
  dreamReflectionSchema,
  verifiedDreamEpisodes,
} from "./memory-dream-reflection.ts";
import { dayStart } from "./memory-extraction-attempt.ts";
import { logMemoryFallback } from "./memory-maintenance-log.ts";
import { type OrganizationProposal, parseOrganizationDraft } from "./memory-organization.ts";
import { memoryModelRoute } from "./memory-organization-model.ts";
import type { OrganizationDeps } from "./memory-organization-queue.ts";
import type { MemoryService } from "./memory-service.ts";
import { dreamReflectionPrompts } from "./prompts/dream-reflection.ts";

export interface RecallObservation {
  memoryId: string;
  usedCount: number | null;
  measuredSince: string | null;
  lastUsedAt: string | null;
  appliedCount?: number | null;
  positiveCount?: number | null;
  negativeCount?: number | null;
}

type RecallReader = {
  recallSnapshot?(
    botId: string,
    input: { ids: readonly string[]; signal: AbortSignal },
  ): RecallObservation[];
};
type DreamMemory = MemoryService & RecallReader;
const unusedMs = 60 * 86_400_000;
const runTokens = 60_000;
// Unknown or malformed picks are ignored one by one, like dropped proposals. One group with six
// ids or a mistyped id used to discard every duplicate the model found, without a trace.
const dreamChoices = z.object({
  projects: z.array(z.unknown()).max(50).optional().catch(undefined),
  reflection: dreamReflectionSchema.optional().catch(undefined),
  duplicates: z.array(z.unknown()).max(50).optional().catch(undefined),
  conflicts: z.array(z.unknown()).max(50).optional().catch(undefined),
});
const duplicateGroup = z.array(IdSchema).min(2).max(5);
const conflictPair = z.tuple([IdSchema, IdSchema]);

function validItems<T>(items: readonly unknown[] | undefined, schema: z.ZodType<T>, max: number) {
  const valid: T[] = [];
  let dropped = 0;
  for (const item of items ?? []) {
    const parsed = schema.safeParse(item);
    if (parsed.success && valid.length < max) valid.push(parsed.data);
    else dropped++;
  }
  return { valid, dropped };
}

/** Counts for the reflection log line: sizes only, never note text or ids. */
export interface DreamDraftCounts {
  candidates: number;
  sent: number;
  duplicateGroups: number;
  conflicts: number;
  modelProposals: number;
  redundantRemoves: number;
}

function planDuplicateGroups(
  rawGroups: readonly (readonly string[])[],
  owner: Parameters<MemoryDreamRepo["unreadFacts"]>[0],
  byId: ReadonlyMap<string, Memory>,
  comparisonState: DreamComparisonState,
  declined: ReadonlySet<string>,
  /** Off for groups the program inferred itself: those are only offered for confirmation. */
  automatic = true,
) {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const p = parent.get(id);
    if (!p || p === id) return id;
    const root = find(p);
    parent.set(id, root);
    return root;
  };
  const unite = (a: string, b: string) => {
    const left = find(a);
    const right = find(b);
    if (left !== right) parent.set(right, left);
  };
  let dropped = 0;
  for (const raw of rawGroups) {
    const valid = [...new Set(raw)].filter((id) => byId.has(id));
    if (valid.length < 2) {
      dropped++;
      continue;
    }
    const [first, ...rest] = valid;
    if (!first) continue;
    parent.set(first, find(first));
    for (const id of rest) {
      parent.set(id, find(id));
      unite(first, id);
    }
    // Bridge through an already-pending comparison's survivor so a newly added variant
    // joins the active survivor's group even if the model paired it with the pending copy.
    for (const id of valid) {
      const survivorId = comparisonState.pendingComparisonSurvivor.get(id);
      const member = byId.get(id);
      const survivor = survivorId ? byId.get(survivorId) : undefined;
      if (member && survivor && !haveDifferentConditions(member, survivor)) {
        parent.set(survivor.id, find(survivor.id));
        unite(id, survivor.id);
      }
    }
  }
  const clusters = new Map<string, Memory[]>();
  for (const id of parent.keys()) {
    const note = byId.get(id);
    if (!note) continue;
    const root = find(id);
    const list = clusters.get(root);
    if (list) list.push(note);
    else clusters.set(root, [note]);
  }
  const autoEligible = (note: Memory) =>
    eligibleForAutomaticChange(note) && !declined.has(JSON.stringify([note.id, note.text]));
  const merges: Memory[][] = [];
  const proposals: OrganizationProposal[] = [];
  const mergedIds = new Set<string>();
  for (const cluster of clusters.values()) {
    if (cluster.length < 2) continue;
    cluster.sort(
      (a, b) =>
        Number(comparisonState.pendingTargets.has(a.id)) -
          Number(comparisonState.pendingTargets.has(b.id)) ||
        Number(a.layer === "reference") - Number(b.layer === "reference") ||
        Number(autoEligible(a)) - Number(autoEligible(b)) ||
        compareNoteAuthority(b, a),
    );
    const buckets: Memory[][] = [];
    for (const note of cluster) {
      const match = buckets.find(
        (bucket) => bucket[0] && !haveDifferentConditions(bucket[0], note),
      );
      if (match) match.push(note);
      else buckets.push([note]);
    }
    for (const bucket of buckets) {
      if (bucket.length < 2) continue;
      const [head, ...copies] = bucket;
      if (!head) continue;
      const headQualifiers = memorySimilarityQualifiers(normalizeMemory(head.text));
      const autoCopies: Memory[] = [];
      for (const copy of copies) {
        if (
          conflictingWording(head, copy) ||
          comparisonState.pendingTargets.has(copy.id) ||
          declined.has(JSON.stringify([copy.id, copy.text]))
        )
          continue;
        if (
          automatic &&
          owner.scope === "bot" &&
          !comparisonState.pendingTargets.has(head.id) &&
          eligibleForAutomaticChange(copy) &&
          headQualifiers === memorySimilarityQualifiers(normalizeMemory(copy.text))
        ) {
          autoCopies.push(copy);
          mergedIds.add(copy.id);
        } else if (!comparisonState.alreadyCompared(copy, head)) {
          proposals.push({
            action: "remove",
            ids: [copy.id],
            comparisonId: head.id,
            conflict: false,
          });
        }
      }
      if (autoCopies.length > 0) merges.push([head, ...autoCopies]);
    }
  }
  return { merges, proposals, mergedIds, dropped };
}

function metrics(memory: DreamMemory, botId: string, notes: Memory[], signal: AbortSignal) {
  const snapshots = memory.recallSnapshot?.(botId, { ids: notes.map((note) => note.id), signal });
  return new Map(snapshots?.map((record) => [record.memoryId, record]));
}

export function longUnused(note: Memory, snapshot: RecallObservation | undefined, at: number) {
  if (!snapshot?.measuredSince || snapshot.usedCount === null) return false;
  if (snapshot.usedCount > 0 && !snapshot.lastUsedAt) return false;
  // The age of the current note matters even when a previous revision shared its id.
  const seen = [snapshot.measuredSince, snapshot.lastUsedAt, note.updatedAt, note.confirmedAt]
    .filter((value): value is string => value != null)
    .map(Date.parse);
  return Math.max(...seen) <= at - unusedMs;
}

function keepWhenUnused(note: Memory) {
  return isProtectedFromAutoRetire(note);
}

export function dreamPlan(notes: Memory[], proposals: OrganizationProposal[], unusedIds: string[]) {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const suggested: OrganizationProposal[] = [];
  // Track retired targets and kept survivors separately so one survivor can cover multiple
  // redundant variants in the same run without allowing cycles or duplicate targeting.
  const retired = new Set<string>();
  const survivors = new Set<string>();
  for (const proposal of proposals) {
    if (suggested.length >= 10) break;
    if (proposal.comparisonId) {
      const target = byId.get(proposal.ids[0] ?? "");
      const newer = byId.get(proposal.comparisonId);
      if (
        target &&
        newer &&
        target.id !== newer.id &&
        !haveDifferentConditions(target, newer) &&
        !retired.has(target.id) &&
        !survivors.has(target.id) &&
        !retired.has(newer.id)
      ) {
        retired.add(target.id);
        survivors.add(newer.id);
        suggested.push(proposal);
      }
      continue;
    }
    if (proposal.ids.some((id) => retired.has(id) || survivors.has(id))) continue;
    if (
      proposal.action === "update" &&
      memoryWritePolicy({
        origin: "dream",
        operation: "update",
        text: [proposal.text, proposal.why, proposal.how].filter(Boolean).join("\n"),
      }).decision === "deny"
    )
      continue;
    const members = proposal.ids.map((id) => byId.get(id));
    if (members.some((note) => !note)) continue;
    const notes = members as Memory[];
    if (
      proposal.action === "update" &&
      proposal.text === notes[0]?.text &&
      (!proposal.category || proposal.category === notes[0]?.category)
    )
      continue;
    // A model cannot decide by itself that an ordinary note is unused.
    const candidate =
      proposal.action === "remove"
        ? {
            ...proposal,
            ids: notes
              .filter((note) => unusedIds.includes(note.id) && !keepWhenUnused(note))
              .map((note) => note.id),
          }
        : proposal;
    if (
      candidate.ids.length === 0 ||
      notes.some((note) => note.source === "explicit" || note.memoryType === "constraint")
    )
      continue;
    // Notes under different conditions (e.g. general vs this project vs this script) must coexist.
    if (
      candidate.action === "merge" &&
      notes.some((note, idx) =>
        notes.slice(idx + 1).some((other) => haveDifferentConditions(note, other)),
      )
    )
      continue;
    for (const id of candidate.ids) retired.add(id);
    suggested.push(candidate);
  }
  for (const id of unusedIds.slice(0, 10)) {
    if (suggested.length < 10 && !retired.has(id) && !survivors.has(id))
      suggested.push({ action: "remove", ids: [id] });
  }
  return { suggested };
}

export async function draftDreamOwner(
  deps: OrganizationDeps,
  repo: MemoryDreamRepo,
  run: DreamRun,
  botId: string,
  owner: Parameters<MemoryDreamRepo["unreadFacts"]>[0],
  notes: Memory[],
  signal: AbortSignal,
) {
  const now = Date.now();
  const active = notes;
  const factSlice = repo.unreadFacts(
    owner,
    active.map((note) => note.id),
    now,
  );
  const factWindows = new Map<string, string[]>();
  const referenced = new Set<string>();
  for (const fact of factSlice) {
    if (referenced.has(fact.memoryId)) continue;
    referenced.add(fact.memoryId);
    const window = factWindows.get(fact.extractionId);
    if (window) window.push(fact.memoryId);
    else factWindows.set(fact.extractionId, [fact.memoryId]);
  }
  let processedFactSequence: number | undefined;
  const observations = metrics(deps.memory as DreamMemory, botId, active, signal);
  // Only measured, long-unused and unprotected notes are eligible for retirement suggestions.
  const suggestions = active
    .filter((note) => !keepWhenUnused(note) && longUnused(note, observations.get(note.id), now))
    .map((note) => note.id);
  const route = memoryModelRoute(deps.db, botId, run.fallback);
  let fallback: MemoryModelFallback | undefined;
  const settings = new SettingsRepo(deps.db).get();
  const limit = settings.memoryDreamCostUsd ?? 0.05;
  const cost = memoryMaintenanceUsage(deps.db, dayStart());
  const proposals: OrganizationProposal[] = [];
  let merges: Memory[][] = [];
  let mergedIds = new Set<string>();
  let dropped = 0;
  let reflection: ReturnType<typeof buildDreamReflection>;
  let programOnly: "local_only_no_model" | "no_model" | undefined;
  const counts: DreamDraftCounts = {
    candidates: notes.length,
    sent: 0,
    duplicateGroups: 0,
    conflicts: 0,
    modelProposals: 0,
    redundantRemoves: 0,
  };
  const projectIds = new Set(
    active.filter((note) => note.kind === "project").map((note) => note.id),
  );
  if (active.length > 1 || factWindows.size > 0) {
    if (!route || !deps.draftMemories) {
      return {
        ...dreamPlan(notes, [], suggestions),
        merges,
        projects: [],
        dropped,
        processedFactSequence,
        fallback,
        programOnly: settings.memoryDreamLocalOnly ? "local_only_no_model" : "no_model",
        reflection,
        counts,
      } as const;
    }
    const episodes = verifiedDreamEpisodes(deps.db, botId, active);
    const text = deps.redactor.redact(
      JSON.stringify({
        ...(factWindows.size > 0 && { recentConversationFacts: [...factWindows.values()] }),
        verifiedEpisodes: [...episodes.keys()],
        notes: active.map((note) => ({
          id: note.id,
          text: note.text,
          memoryType: note.memoryType ?? null,
          source: note.source ?? null,
          confidence: note.confidence ?? null,
          kind: note.kind ?? null,
          category: note.category,
          ...(note.conditionNote ? { conditionNote: note.conditionNote.slice(0, 100) } : {}),
          // Excerpts bound optional context; automatic changes compare the full saved images.
          ...(note.why ? { why: note.why.slice(0, 100) } : {}),
          ...(note.how ? { how: note.how.slice(0, 100) } : {}),
          sourceEvidence: Math.max(
            note.evidence?.length ?? 0,
            new Set(
              (note.sources ?? [])
                .slice(0, 20)
                .map((source) => source.messageId)
                .filter(Boolean),
            ).size,
          ),
          updatedAt: note.updatedAt,
          usedCount: observations.get(note.id)?.usedCount ?? null,
          lastUsedAt: observations.get(note.id)?.lastUsedAt ?? null,
          feedbackApplied: observations.get(note.id)?.appliedCount ?? 0,
          feedbackPositive: observations.get(note.id)?.positiveCount ?? 0,
          feedbackNegative: observations.get(note.id)?.negativeCount ?? 0,
          unused_60d: suggestions.includes(note.id),
        })),
      }),
    );
    const dailyTokens = (settings.memoryExtractionDailyTokens ?? 2_000_000) - cost.tokens;
    const dailyCost = (settings.memoryExtractionDailyCostUsd ?? 0.5) - cost.costUsd;
    if (dailyTokens <= 0 || dailyCost < 0) throw new DreamDailyBudgetError();
    const remainingTokens = runTokens - run.tokens;
    const remainingCost = limit - run.costUsd;
    let settled: MemoryDraftUsage | undefined;
    counts.sent = active.length;
    const result = await deps
      .draftMemories({
        ...route,
        onFallback: logMemoryFallback(deps, botId),
        signal,
        text,
        instruction: dreamReflectionPrompts.instructions,
        ...(settings.memoryDreamLocalOnly ? { localOnly: true } : {}),
        budget: {
          tokens: Math.max(0, Math.min(remainingTokens, dailyTokens)),
          costUsd: Math.max(0, Math.min(remainingCost, dailyCost)),
        },
        onUsage(usage) {
          settled = usage;
          repo.usage(run.id, run.tokens + usage.tokens, run.costUsd + (usage.costUsd ?? 0));
        },
      })
      .catch((error: unknown) => {
        if (
          !signal.aborted &&
          error instanceof AgentError &&
          (error.code === "no_model" ||
            (settings.memoryDreamLocalOnly && ["network_error", "timeout"].includes(error.code)))
        ) {
          programOnly = settings.memoryDreamLocalOnly ? "local_only_no_model" : "no_model";
          return undefined;
        }
        if (
          error instanceof MemoryDraftBudgetError &&
          (error.required.tokens > dailyTokens || error.required.costUsd > dailyCost)
        )
          throw new DreamDailyBudgetError();
        throw error;
      });
    if (!result) {
      return {
        ...dreamPlan(notes, [], suggestions),
        merges,
        projects: [],
        dropped,
        processedFactSequence,
        fallback,
        programOnly,
        reflection,
        counts,
      };
    }
    if (!settled)
      repo.usage(run.id, run.tokens + result.tokens, run.costUsd + (result.costUsd ?? 0));
    signal.throwIfAborted();
    const ids = new Set(active.map((note) => note.id));
    // Only an answer with no usable shape fails the run. A single malformed proposal used to
    // fail the whole cleanup; every kept proposal still passes the same id, shape and
    // provenance checks, and dropped ones are counted for the log.
    const draft = parseOrganizationDraft(result.draft, ids);
    const extra = dreamChoices.safeParse(
      result.draft && typeof result.draft === "object" && !Array.isArray(result.draft)
        ? result.draft
        : {},
    );
    if (!extra.success) throw new TypeError("memory_dream_draft_invalid");
    const listed = extra.data.projects ?? [];
    const picked = listed.filter((id): id is string => typeof id === "string" && ids.has(id));
    dropped = draft.dropped + listed.length - picked.length;
    const byId = new Map(active.map((note) => [note.id, note]));
    const comparisonState = loadDreamComparisonState(deps.db, owner);
    const declined = loadDreamDeclined(deps.db, owner);
    const reported = validItems(extra.data.duplicates, duplicateGroup, 10);
    const conflicts = validItems(extra.data.conflicts, conflictPair, 10);
    dropped += reported.dropped + conflicts.dropped;
    counts.duplicateGroups = reported.valid.length;
    counts.conflicts = conflicts.valid.length;
    counts.modelProposals = draft.proposals.length;
    const duplicateGroups: (readonly string[])[] = [
      ...reported.valid,
      ...draft.proposals
        .filter((proposal) => proposal.action === "merge")
        .map((proposal) => proposal.ids),
    ];
    const plannedDuplicates = planDuplicateGroups(
      duplicateGroups,
      owner,
      byId,
      comparisonState,
      declined,
    );
    merges = plannedDuplicates.merges;
    mergedIds = plannedDuplicates.mergedIds;
    dropped += plannedDuplicates.dropped;
    proposals.push(...plannedDuplicates.proposals);
    const grouped = new Set(duplicateGroups.flat());
    const hints = redundantRemovePairs(draft.proposals, active, suggestions).filter(
      (pair) => !pair.some((id) => grouped.has(id) || mergedIds.has(id)),
    );
    counts.redundantRemoves = hints.length;
    if (hints.length > 0)
      proposals.push(
        ...planDuplicateGroups(hints, owner, byId, comparisonState, declined, false).proposals,
      );
    for (const [left, right] of conflicts.valid) {
      const a = byId.get(left);
      const b = byId.get(right);
      if (!a || !b || a.id === b.id || haveDifferentConditions(a, b)) {
        dropped++;
        continue;
      }
      if (mergedIds.has(a.id) || mergedIds.has(b.id)) continue;
      // The model nominates a possible disagreement, not its resolution. The program
      // determines which side to propose retiring; both versions remain until confirmation.
      let [newer, older] = compareNoteAuthority(a, b) >= 0 ? [a, b] : [b, a];
      if (comparisonState.pendingTargets.has(newer.id)) {
        const activeSurvivorId = comparisonState.pendingComparisonSurvivor.get(newer.id);
        const activeSurvivor = activeSurvivorId ? byId.get(activeSurvivorId) : undefined;
        if (
          activeSurvivor &&
          activeSurvivor.id !== older.id &&
          !haveDifferentConditions(activeSurvivor, older)
        )
          newer = activeSurvivor;
      }
      if (
        comparisonState.pendingTargets.has(older.id) ||
        comparisonState.alreadyCompared(older, newer)
      )
        continue;
      proposals.push({ action: "remove", ids: [older.id], comparisonId: newer.id, conflict: true });
    }
    proposals.push(
      ...draft.proposals.filter(
        (proposal) => proposal.action !== "merge" && proposal.ids.every((id) => !mergedIds.has(id)),
      ),
    );
    reflection = buildDreamReflection(extra.data.reflection, episodes);
    fallback = result.fallback;
    processedFactSequence = factSlice.at(-1)?.seq;
    for (const id of picked.slice(0, 10)) projectIds.add(id);
  }
  const notesById = new Map(active.map((note) => [note.id, note]));
  // A model's new classification does not establish repeat provenance.
  const supported = proposals.filter(
    (proposal) =>
      proposal.category !== "how_to" ||
      new Set(
        proposal.ids.flatMap((id) =>
          (notesById.get(id)?.sources ?? [])
            .slice(0, 20)
            .map((source) => source.messageId)
            .filter(Boolean),
        ),
      ).size > 1,
  );
  const remainingSuggestions = suggestions.filter((id) => !mergedIds.has(id));
  return {
    ...dreamPlan(notes, supported, remainingSuggestions),
    merges,
    processedFactSequence,
    fallback,
    dropped,
    programOnly,
    reflection,
    counts,
    projects: active
      .filter((note) => note.scope === "bot" && !mergedIds.has(note.id) && projectIds.has(note.id))
      .slice(0, 10),
  };
}

export function dreamConflict(error: unknown) {
  return error instanceof RpcError && error.message === "memory_conflict";
}
export class DreamDailyBudgetError extends AgentError {
  constructor() {
    super("budget_exhausted");
  }
}
