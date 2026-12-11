import { AgentError, MemoryDraftBudgetError, type MemoryDraftUsage } from "@pibot/agent";
import { memoryWritePolicy } from "@pibot/policy";
import { IdSchema, type Memory, type MemoryModelFallback, RpcError } from "@pibot/protocol-base";
import {
  type DreamRun,
  type MemoryDreamRepo,
  memoryMaintenanceUsage,
  SettingsRepo,
} from "@pibot/storage";
import { z } from "zod";
import {
  compareNoteAuthority,
  haveDifferentConditions,
  isProtectedFromAutoRetire,
} from "./memory-conflict.ts";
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
// Unknown or malformed project picks are ignored one by one, like dropped proposals.
const dreamChoices = z.object({
  projects: z.array(z.unknown()).max(50).optional().catch(undefined),
  reflection: dreamReflectionSchema.optional().catch(undefined),
  conflicts: z
    .array(z.tuple([IdSchema, IdSchema]))
    .max(10)
    .optional()
    .catch(undefined),
});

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
  const handled = new Set<string>();
  for (const proposal of proposals) {
    if (suggested.length >= 10) break;
    if (proposal.comparisonId) {
      const target = byId.get(proposal.ids[0] ?? "");
      const newer = byId.get(proposal.comparisonId);
      if (
        target &&
        newer &&
        !haveDifferentConditions(target, newer) &&
        !handled.has(target.id) &&
        !handled.has(newer.id)
      ) {
        handled.add(target.id);
        handled.add(newer.id);
        suggested.push(proposal);
      }
      continue;
    }
    if (proposal.ids.some((id) => handled.has(id))) continue;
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
    for (const id of candidate.ids) handled.add(id);
    suggested.push(candidate);
  }
  for (const id of unusedIds.slice(0, 10)) {
    if (suggested.length < 10 && !handled.has(id)) suggested.push({ action: "remove", ids: [id] });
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
  let dropped = 0;
  let reflection: ReturnType<typeof buildDreamReflection>;
  let programOnly: "local_only_no_model" | "no_model" | undefined;
  const projectIds = new Set(
    active.filter((note) => note.kind === "project").map((note) => note.id),
  );
  if (active.length > 1 || factWindows.size > 0) {
    if (!route || !deps.draftMemories) {
      return {
        ...dreamPlan(notes, [], suggestions),
        projects: [],
        dropped,
        processedFactSequence,
        fallback,
        programOnly: settings.memoryDreamLocalOnly ? "local_only_no_model" : "no_model",
        reflection,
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
        projects: [],
        dropped,
        processedFactSequence,
        fallback,
        programOnly,
        reflection,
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
    for (const [left, right] of extra.data.conflicts ?? []) {
      const a = byId.get(left);
      const b = byId.get(right);
      if (!a || !b || a.id === b.id || haveDifferentConditions(a, b)) {
        dropped++;
        continue;
      }
      // The model nominates a possible disagreement, not its resolution. The program
      // determines which side to propose retiring; both versions remain until confirmation.
      const [newer, older] = compareNoteAuthority(a, b) >= 0 ? [a, b] : [b, a];
      proposals.push({ action: "remove", ids: [older.id], comparisonId: newer.id, conflict: true });
    }
    proposals.push(...draft.proposals.filter((proposal) => proposal.action !== "merge"));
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
  return {
    ...dreamPlan(notes, supported, suggestions),
    processedFactSequence,
    fallback,
    dropped,
    programOnly,
    reflection,
    projects: active.filter((note) => note.scope === "bot" && projectIds.has(note.id)).slice(0, 10),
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
