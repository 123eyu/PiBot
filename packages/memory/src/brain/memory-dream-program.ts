import type { DatabaseSync } from "node:sqlite";
import type { Memory, MemoryOwner } from "@pibot/protocol-base";
import {
  memoryGrams,
  memoryLexicalOverlap,
  memorySimilarityQualifiers,
  memorySimilarityThreshold,
  normalizeMemory,
  similarNormalizedMemory,
} from "@pibot/storage";
import {
  compareNoteAuthority,
  haveDifferentConditions,
  isProtectedFromAutoRetire,
  isUnconfirmedLowConfidenceExpired,
} from "./memory-conflict.ts";
import type { OrganizationProposal } from "./memory-organization.ts";

const endPeriod = /[.。]$/u;

function automaticKey(note: Memory) {
  return JSON.stringify([
    // Case and compatibility characters may matter in quoted code and identifiers.
    note.text.normalize("NFC").trim(),
    note.category,
    note.kind ?? null,
    note.memoryType ?? null,
    note.why ?? null,
    note.how ?? null,
    note.expiresAt ?? null,
    note.conditionNote ?? null,
  ]);
}

/** Across layers the resident note is the one kept; otherwise the usual authority order. */
export function compareKeep(a: Memory, b: Memory) {
  const layer = Number(a.layer !== "reference") - Number(b.layer !== "reference");
  return layer || compareNoteAuthority(a, b);
}

export function eligibleForAutomaticChange(note: Memory) {
  return note.scope === "bot" && note.source != null && !isProtectedFromAutoRetire(note);
}

export interface DreamComparisonState {
  pendingTargets: ReadonlySet<string>;
  pendingComparisonSurvivor: ReadonlyMap<string, string>;
  alreadyCompared(target: Memory, head: Memory): boolean;
}

/** Undo and decline are decisions, not invitations to archive that same unchanged note again. */
export function loadDreamDeclined(db: DatabaseSync, owner: MemoryOwner) {
  return new Set(
    db
      .prepare(`SELECT p.memory_id,p.text FROM scoped_memory_proposals p
    WHERE p.scope=? AND p.owner_id=? AND p.status='rejected' AND p.memory_id IS NOT NULL
      AND (p.source='dream' OR EXISTS (
        SELECT 1 FROM memory_dream_runs d, json_each(d.undo_json) receipt
        WHERE json_extract(receipt.value,'$.proposalId')=p.id))`)
      .all(owner.scope, owner.ownerId)
      .map((row) => JSON.stringify([row.memory_id, row.text])),
  );
}

/** Pending and already-decided comparisons so later runs skip them instead of masking new variants. */
export function loadDreamComparisonState(
  db: DatabaseSync,
  owner: MemoryOwner,
): DreamComparisonState {
  const pendingTargets = new Set(
    db
      .prepare(`SELECT memory_id FROM scoped_memory_proposals
        WHERE scope=? AND owner_id=? AND status='pending' AND memory_id IS NOT NULL`)
      .all(owner.scope, owner.ownerId)
      .map((row) => String(row.memory_id)),
  );
  const pendingComparisonSurvivor = new Map<string, string>();
  const recorded = new Set<string>();
  const rejected = new Set<string>();
  const rows = db
    .prepare(`SELECT d.memory_id,d.memory_updated_at,d.comparison_id,d.comparison_updated_at,
      p.status,p.text
      FROM memory_dream_comparisons d
      JOIN scoped_memory_proposals p ON p.id=d.proposal_id
      WHERE p.scope=? AND p.owner_id=?`)
    .all(owner.scope, owner.ownerId);
  for (const row of rows) {
    const memoryId = String(row.memory_id);
    const comparisonId = String(row.comparison_id);
    recorded.add(
      JSON.stringify([
        memoryId,
        String(row.memory_updated_at),
        comparisonId,
        String(row.comparison_updated_at),
      ]),
    );
    if (row.status === "pending") pendingComparisonSurvivor.set(memoryId, comparisonId);
    if (row.status === "rejected")
      rejected.add(JSON.stringify([memoryId, comparisonId, String(row.text)]));
  }
  return {
    pendingTargets,
    pendingComparisonSurvivor,
    alreadyCompared(target: Memory, head: Memory) {
      return (
        recorded.has(JSON.stringify([target.id, target.updatedAt, head.id, head.updatedAt])) ||
        rejected.has(JSON.stringify([target.id, head.id, target.text]))
      );
    },
  };
}

function polarity(text: string) {
  const pattern = /^(never |do not |don't |avoid |always |不要|禁止|不得|不|必须|务必)/u;
  const marker = text.match(pattern)?.[0] ?? "";
  return {
    text: text.replace(pattern, "").trim().replace(endPeriod, ""),
    negative: /^(never|do not|don't|avoid|不要|禁止|不得|不)/u.test(marker),
  };
}

export function conflictingWording(a: Memory, b: Memory) {
  if (haveDifferentConditions(a, b)) return false;
  const left = polarity(normalizeMemory(a.text));
  const right = polarity(normalizeMemory(b.text));
  return left.negative !== right.negative && left.text.length > 1 && left.text === right.text;
}

function selectComparisonPair(
  a: Memory,
  b: Memory,
  isConflict: boolean,
  byId: ReadonlyMap<string, Memory>,
  comparisonState: DreamComparisonState,
  retired: ReadonlySet<string>,
  survivors: ReadonlySet<string>,
): [head: Memory, candidate: Memory] | undefined {
  let [head, candidate] =
    (isConflict ? compareNoteAuthority(a, b) : compareKeep(a, b)) >= 0 ? [a, b] : [b, a];
  // Keep an already-selected survivor as the head so multiple duplicates collapse onto one note.
  if (
    !isConflict &&
    survivors.has(candidate.id) &&
    !survivors.has(head.id) &&
    !retired.has(head.id)
  )
    [head, candidate] = [candidate, head];
  // Follow a pending removal's survivor so a newly added third variant compares against the
  // active survivor instead of being dropped behind an already-pending pair.
  if (comparisonState.pendingTargets.has(head.id)) {
    const activeSurvivorId = comparisonState.pendingComparisonSurvivor.get(head.id);
    const activeSurvivor = activeSurvivorId ? byId.get(activeSurvivorId) : undefined;
    if (
      activeSurvivor &&
      activeSurvivor.id !== candidate.id &&
      !haveDifferentConditions(activeSurvivor, candidate)
    )
      head = activeSurvivor;
  }
  if (
    head.id === candidate.id ||
    retired.has(candidate.id) ||
    survivors.has(candidate.id) ||
    retired.has(head.id) ||
    comparisonState.pendingTargets.has(candidate.id) ||
    comparisonState.alreadyCompared(candidate, head)
  )
    return undefined;
  return [head, candidate];
}

function comparisonPairs(
  db: DatabaseSync,
  owner: MemoryOwner,
  notes: Memory[],
  changedSince: string | null,
  comparisonState: DreamComparisonState,
  retired: Set<string>,
  survivors: Set<string>,
  limit: number,
) {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const catalog = notes.map((note) => {
    const text = normalizeMemory(note.text);
    return { note, text, polarity: polarity(text), grams: [...memoryGrams(text, 2)] };
  });
  type Entry = (typeof catalog)[number];
  const counts = new Map<string, number>();
  const byPolarity = new Map<string, Entry[]>();
  for (const entry of catalog) {
    for (const gram of entry.grams) counts.set(gram, (counts.get(gram) ?? 0) + 1);
    const key = JSON.stringify([entry.polarity.text, entry.polarity.negative]);
    const bucket = byPolarity.get(key);
    if (bucket) bucket.push(entry);
    else byPolarity.set(key, [entry]);
  }

  const prefixBuckets = new Map<string, Entry[]>();
  const joined = new Map<string, string[]>();
  // A qualifying Dice pair also meets this Jaccard bound, so it shares a gram in these
  // prefixes when every prefix uses the same rare-first ordering within its scope.
  const bound = memorySimilarityThreshold / (2 - memorySimilarityThreshold);
  for (const entry of catalog) {
    const qualifier = memorySimilarityQualifiers(entry.text);
    const prefix = entry.grams
      .sort((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, entry.grams.length - Math.ceil(bound * entry.grams.length) + 1);
    const keys = prefix.map((gram) => JSON.stringify([qualifier, gram]));
    joined.set(entry.note.id, keys);
    for (const key of keys) {
      const bucket = prefixBuckets.get(key);
      if (bucket) bucket.push(entry);
      else prefixBuckets.set(key, [entry]);
    }
  }

  const proposals: OrganizationProposal[] = [];
  for (const entry of catalog) {
    if (proposals.length >= limit) break;
    const { note } = entry;
    if (retired.has(note.id) || (changedSince && note.updatedAt < changedSince)) continue;
    const opposite = byPolarity.get(
      JSON.stringify([entry.polarity.text, !entry.polarity.negative]),
    );
    let chosen: [head: Memory, candidate: Memory, conflict: boolean] | undefined;
    for (const other of opposite ?? []) {
      if (other.note.id === note.id || !conflictingWording(note, other.note)) continue;
      const pair = selectComparisonPair(
        note,
        other.note,
        true,
        byId,
        comparisonState,
        retired,
        survivors,
      );
      if (pair) {
        chosen = [pair[0], pair[1], true];
        break;
      }
    }
    if (!chosen) {
      const similar = new Set(
        (joined.get(note.id) ?? []).flatMap((key) => prefixBuckets.get(key) ?? []),
      );
      for (const option of similar) {
        if (
          option.note.id === note.id ||
          haveDifferentConditions(note, option.note) ||
          !similarNormalizedMemory(entry.text, option.text) ||
          !memoryLexicalOverlap(db, owner, option.note.id, entry.text)
        )
          continue;
        const pair = selectComparisonPair(
          note,
          option.note,
          false,
          byId,
          comparisonState,
          retired,
          survivors,
        );
        if (pair) {
          chosen = [pair[0], pair[1], false];
          break;
        }
      }
    }
    if (!chosen) continue;
    const [head, candidate, conflict] = chosen;
    // A person sees the competing note before deciding whether to retire either one.
    proposals.push({
      action: "remove",
      ids: [candidate.id],
      comparisonId: head.id,
      conflict,
    });
    retired.add(candidate.id);
    survivors.add(head.id);
  }
  return proposals;
}

/** Program cleanup reads a single bounded scope and never guesses a replacement for a conflict. */
export function programDreamOwner(
  db: DatabaseSync,
  owner: MemoryOwner,
  notes: Memory[],
  now: number,
  changedSince: string | null,
) {
  const declined = loadDreamDeclined(db, owner);
  const comparisonState = loadDreamComparisonState(db, owner);
  const eligible = (note: Memory) =>
    eligibleForAutomaticChange(note) && !declined.has(JSON.stringify([note.id, note.text]));
  const retires = notes.filter(
    (note) =>
      eligible(note) &&
      ((note.expiresAt != null && Date.parse(note.expiresAt) <= now) ||
        isUnconfirmedLowConfidenceExpired(note, now)),
  );
  const retiring = new Set(retires.map((note) => note.id));
  const active = notes.filter((note) => !retiring.has(note.id));
  const duplicates = new Map<string, Memory[]>();
  for (const note of active) {
    const key = automaticKey(note);
    const group = duplicates.get(key);
    if (group) group.push(note);
    else duplicates.set(key, [note]);
  }
  const mergedIds = new Set<string>();
  const merges: Memory[][] = [];
  const sharedDuplicates: OrganizationProposal[] = [];
  for (const group of duplicates.values()) {
    if (group.length < 2 || (changedSince && !group.some((n) => n.updatedAt >= changedSince)))
      continue;
    const [head, ...copies] = group.sort(
      (a, b) =>
        Number(comparisonState.pendingTargets.has(a.id)) -
          Number(comparisonState.pendingTargets.has(b.id)) ||
        Number(a.layer === "reference") - Number(b.layer === "reference") ||
        Number(eligible(a)) - Number(eligible(b)) ||
        compareNoteAuthority(b, a),
    );
    if (!head) continue;
    if (owner.scope === "user") {
      // Shared duplicates still need confirmation, even with exactly matching wording.
      for (const copy of copies) {
        if (sharedDuplicates.length >= 10) break;
        if (
          !haveDifferentConditions(head, copy) &&
          !comparisonState.pendingTargets.has(copy.id) &&
          !comparisonState.alreadyCompared(copy, head)
        )
          sharedDuplicates.push({ action: "remove", ids: [copy.id], comparisonId: head.id });
      }
      continue;
    }
    const removable = copies.filter(
      (copy) =>
        eligible(copy) &&
        !comparisonState.pendingTargets.has(copy.id) &&
        !haveDifferentConditions(head, copy),
    );
    if (!removable.length) continue;
    for (const copy of removable) mergedIds.add(copy.id);
    merges.push([head, ...removable]);
  }

  const remaining = active.filter((note) => !mergedIds.has(note.id));
  // Shared and protected notes are never changed automatically, including temporary
  // decisions at expiry. Permanent preferences and constraints do not become stale suggestions.
  const proposals: OrganizationProposal[] = remaining
    .filter(
      (note) =>
        note.expiresAt != null &&
        Date.parse(note.expiresAt) <= now &&
        note.memoryType !== "constraint" &&
        note.memoryType !== "preference",
    )
    .slice(0, 10)
    .map((note) => ({ action: "remove", ids: [note.id] }));
  for (const duplicate of sharedDuplicates) {
    if (proposals.length >= 10) break;
    if (
      !proposals.some(
        (p) =>
          p.ids.includes(duplicate.ids[0] ?? "") || p.ids.includes(duplicate.comparisonId ?? ""),
      )
    )
      proposals.push(duplicate);
  }
  const retired = new Set(proposals.flatMap((proposal) => proposal.ids));
  const survivors = new Set(
    proposals.map((proposal) => proposal.comparisonId).filter((id): id is string => !!id),
  );
  if (remaining.length > 1 && proposals.length < 10)
    proposals.push(
      ...comparisonPairs(
        db,
        owner,
        remaining.filter((n) => !retired.has(n.id)),
        changedSince,
        comparisonState,
        retired,
        survivors,
        10 - proposals.length,
      ),
    );
  if (remaining.length > 1 && proposals.length < 10) {
    const byId = new Map(remaining.map((note) => [note.id, note]));
    const pairs = db
      .prepare(`SELECT source_id,target_id,kind FROM memory_graph_edges
      WHERE scope=? AND owner_id=? AND NOT EXISTS(
        SELECT 1 FROM memory_graph_dirty d WHERE d.scope=memory_graph_edges.scope AND d.owner_id=memory_graph_edges.owner_id
      ) AND (kind='conflict' OR (kind='semantic' AND weight>=0.86 AND
        EXISTS(SELECT 1 FROM memory_semantic_settings WHERE id=1 AND enabled=1)))
      ORDER BY kind,weight DESC,id LIMIT 40`)
      .all(owner.scope, owner.ownerId);
    for (const pair of pairs) {
      if (proposals.length >= 10) break;
      const a = byId.get(String(pair.source_id));
      const b = byId.get(String(pair.target_id));
      if (!a || !b || haveDifferentConditions(a, b)) continue;
      if (changedSince && a.updatedAt < changedSince && b.updatedAt < changedSince) continue;
      const isConflict = pair.kind === "conflict";
      const chosen = selectComparisonPair(
        a,
        b,
        isConflict,
        byId,
        comparisonState,
        retired,
        survivors,
      );
      if (!chosen) continue;
      const [head, candidate] = chosen;
      proposals.push({
        action: "remove",
        ids: [candidate.id],
        comparisonId: head.id,
        conflict: isConflict,
      });
      retired.add(candidate.id);
      survivors.add(head.id);
    }
  }
  return { retires, merges, proposals };
}
