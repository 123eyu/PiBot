import type { Memory } from "@pibot/protocol-base";
import { memoryGrams, memorySimilarityQualifiers, normalizeMemory } from "@pibot/storage";
import { haveDifferentConditions } from "./memory-conflict.ts";
import type { OrganizationProposal } from "./memory-organization.ts";

// Character bigrams so Chinese notes, which have no word breaks, compare as well as English ones.
// Below this the model's "remove" names no note it plausibly repeats and stays dropped.
const pairThreshold = 0.5;

function dice(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared++;
  return (2 * shared) / (a.size + b.size);
}

/**
 * Models often answer a reworded copy with `remove` instead of listing it under `duplicates`.
 * A remove of a note the program did not mark unused is otherwise dropped, so the copies were
 * never offered. Each such note is paired with the closest remaining note under the same
 * condition and the same numbers and negations; the pair then goes through the duplicate
 * checks as a group, which only proposes a comparison for the person to confirm.
 */
export function redundantRemovePairs(
  proposals: readonly OrganizationProposal[],
  notes: readonly Memory[],
  unusedIds: readonly string[],
) {
  const unused = new Set(unusedIds);
  const removed = new Set(
    proposals
      .filter((proposal) => proposal.action === "remove" && !proposal.comparisonId)
      .flatMap((proposal) => proposal.ids)
      .filter((id) => !unused.has(id)),
  );
  if (!removed.size) return [];
  const catalog = notes.map((note) => {
    const text = normalizeMemory(note.text);
    return { note, grams: memoryGrams(text, 2), qualifiers: memorySimilarityQualifiers(text) };
  });
  const pairs: [survivor: string, copy: string][] = [];
  for (const entry of catalog) {
    if (!removed.has(entry.note.id)) continue;
    let best: { id: string; score: number } | undefined;
    for (const other of catalog) {
      if (
        removed.has(other.note.id) ||
        other.qualifiers !== entry.qualifiers ||
        haveDifferentConditions(entry.note, other.note)
      )
        continue;
      const score = dice(entry.grams, other.grams);
      if (score >= pairThreshold && score > (best?.score ?? 0)) best = { id: other.note.id, score };
    }
    if (best) pairs.push([best.id, entry.note.id]);
  }
  return pairs;
}
