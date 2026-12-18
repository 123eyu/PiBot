import { createHash } from "node:crypto";
import {
  ROUTINE_CHECK_NOISE_KEPT_MAX,
  ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS,
  ROUTINE_CHECK_NOISE_RULES_MAX,
  ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES,
  ROUTINE_CHECK_NOISE_SUGGESTION_THRESHOLD,
  type RoutineCheckNoiseCandidate,
  type RoutineCheckNoiseRule,
  RoutineCheckNoiseRuleSchema,
  RoutineCheckNoiseSuggestionSchema,
} from "@pibot/protocol";
import { z } from "zod";

const MAX_SAMPLE_DISPLAY_CHARS = 100;

export const RoutineCheckNoiseStateSchema = z.strictObject({
  baselineDone: z.boolean().default(false),
  rules: z.array(RoutineCheckNoiseRuleSchema).max(ROUTINE_CHECK_NOISE_RULES_MAX).default([]),
  keptIds: z.array(z.string().min(1).max(64)).max(ROUTINE_CHECK_NOISE_KEPT_MAX).default([]),
  consecutiveSmallChanges: z.number().int().min(0).max(10_000).default(0),
  recentChangeRuleIds: z
    .array(z.array(z.string().min(1).max(64)).max(ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES))
    .max(ROUTINE_CHECK_NOISE_SUGGESTION_THRESHOLD)
    .default([]),
  suggestion: RoutineCheckNoiseSuggestionSchema.nullable().default(null),
});

export type RoutineCheckNoiseState = z.output<typeof RoutineCheckNoiseStateSchema>;

export type NoiseOutcomeUpdate =
  | { kind: "baseline"; autoRules: RoutineCheckNoiseRule[] }
  | { kind: "unchanged" }
  | {
      kind: "changed";
      changedLineCount: number;
      candidates: RoutineCheckNoiseCandidate[];
      checkedAt: string;
    };

export function emptyNoiseState(): RoutineCheckNoiseState {
  return {
    baselineDone: false,
    rules: [],
    keptIds: [],
    consecutiveSmallChanges: 0,
    recentChangeRuleIds: [],
    suggestion: null,
  };
}

/** Parses stored `noise_json`; null or corrupted values safely fall back to empty state. */
export function parseNoiseState(raw: unknown): RoutineCheckNoiseState {
  if (raw == null || raw === "") return emptyNoiseState();
  try {
    const parsed = RoutineCheckNoiseStateSchema.safeParse(JSON.parse(String(raw)));
    return parsed.success ? parsed.data : emptyNoiseState();
  } catch {
    // Corrupted local JSON should never break scheduled checks; treat as fresh noise state.
    return emptyNoiseState();
  }
}

function capText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/u, "");
}

function normalizeLineSpaces(line: string): string {
  return line.replace(/[ \t]+/g, " ").trim();
}

export function truncateNoiseSample(line: string, maxChars = MAX_SAMPLE_DISPLAY_CHARS): string {
  const clean = normalizeLineSpaces(line);
  if (clean.length <= maxChars) return clean;
  const limit = Math.max(1, maxChars - 1);
  return `${capText(clean, limit)}…`;
}

/**
 * Generalizes variable numeric/time/token spans into canonical placeholders so recurring dynamic
 * noise ("3 分钟前" -> "4 分钟前", "128 次浏览" -> "129 次浏览") matches reliably without matching
 * unrelated content lines.
 */
export function noisePatternForLine(rawLine: string): string {
  const clean = normalizeLineSpaces(rawLine);
  if (!clean) return "";
  const generalized = clean
    // ISO / SQL timestamps first so date/time components collapse together.
    .replace(
      /\b\d{4}[-/]\d{1,2}[-/]\d{1,2}[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/gu,
      "<ts>",
    )
    // Clock times (14:32, 14:32:05, 2:32 PM).
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?[APap][Mm])?\b/gu, "<time>")
    // English relative times ("3 minutes ago", "just now", "5m ago").
    .replace(
      /\b(?:just now|a few seconds ago|a minute ago|an hour ago|\d+\s*(?:sec(?:ond)?s?|min(?:ute)?s?|hours?|hrs?|days?|weeks?|months?|years?)\s+ago|\d+\s*[smhd]\s+ago)\b/giu,
      "<reltime>",
    )
    // Chinese relative times ("3 分钟前", "59 秒前", "刚刚").
    .replace(/(?:\d+\s*(?:秒钟?|分钟|小时|天|周|个月|年)前|刚刚)/gu, "<reltime>")
    // UUIDs.
    .replace(
      /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/gu,
      "<id>",
    )
    // Hex request IDs / nonces (0x... or >=8 chars containing both a digit and a hex letter).
    .replace(/\b(?:0x)?[0-9a-fA-F]{6,}\b/gu, (token) => {
      if (token.startsWith("0x") || token.startsWith("0X")) return "<hex>";
      if (token.length >= 8 && /\d/.test(token) && /[a-fA-F]/.test(token)) return "<hex>";
      return token;
    })
    // General numbers including comma separators and decimals.
    .replace(/\d+(?:[.,]\d+)*/gu, "<num>");
  return capText(normalizeLineSpaces(generalized), ROUTINE_CHECK_NOISE_PATTERN_MAX_CHARS);
}

/**
 * Purely numeric patterns (like "<num>") could match unrelated prices or counts elsewhere on the
 * page, so they require an adjacent stable anchor line; patterns with fixed words or typed time/ID
 * placeholders are specific enough to stand on their own.
 */
function isSelfStandingPattern(pattern: string): boolean {
  if (!pattern) return false;
  if (/<(?:ts|time|reltime|id|hex)>/.test(pattern)) return true;
  const stripped = pattern.replace(/<num>/g, "");
  return /\p{L}/u.test(stripped);
}

export function noiseRuleId(pattern: string, context?: string): string {
  const input = context ? `${context}\0${pattern}` : pattern;
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}

/** Filters lines matching any active noise rule in O(n) time before fingerprinting and diffing. */
export function applyNoiseRules(text: string, rules: readonly RoutineCheckNoiseRule[]): string {
  if (!text || !rules.length) return text;
  const noContext = new Set<string>();
  const byContext = new Map<string, Set<string>>();
  for (const rule of rules) {
    if (rule.context) {
      let set = byContext.get(rule.context);
      if (!set) {
        set = new Set<string>();
        byContext.set(rule.context, set);
      }
      set.add(rule.pattern);
    } else {
      noContext.add(rule.pattern);
    }
  }

  const kept: string[] = [];
  let prevNonEmptyPattern: string | null = null;
  for (const line of text.split("\n")) {
    const clean = normalizeLineSpaces(line);
    if (!clean) {
      kept.push("");
      continue;
    }
    const pattern = noisePatternForLine(clean);
    const matches =
      noContext.has(pattern) ||
      (prevNonEmptyPattern !== null && (byContext.get(prevNonEmptyPattern)?.has(pattern) ?? false));
    prevNonEmptyPattern = pattern;
    if (!matches) kept.push(line);
  }
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function nonEmptyLineCounts(lines: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) {
    const clean = normalizeLineSpaces(line);
    if (!clean) continue;
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
  }
  return counts;
}

function collectCandidatesFromLines(
  lines: readonly string[],
  ownCounts: ReadonlyMap<string, number>,
  otherCounts: ReadonlyMap<string, number>,
  skipIds: ReadonlySet<string>,
  out: Map<string, RoutineCheckNoiseCandidate>,
  maxCandidates: number,
): void {
  let prevStablePattern: string | null = null;
  for (const line of lines) {
    const clean = normalizeLineSpaces(line);
    if (!clean) continue;
    const own = ownCounts.get(clean) ?? 0;
    const other = otherCounts.get(clean) ?? 0;
    const pattern = noisePatternForLine(clean);
    if (own === other) {
      prevStablePattern = pattern || null;
      continue;
    }
    if (own > other && pattern && out.size < maxCandidates) {
      if (isSelfStandingPattern(pattern)) {
        const id = noiseRuleId(pattern);
        if (!skipIds.has(id) && !out.has(id)) {
          out.set(id, { id, pattern, sample: truncateNoiseSample(clean) });
        }
      } else if (prevStablePattern) {
        const id = noiseRuleId(pattern, prevStablePattern);
        if (!skipIds.has(id) && !out.has(id)) {
          out.set(id, {
            id,
            pattern,
            context: prevStablePattern,
            sample: truncateNoiseSample(clean),
          });
        }
      }
    }
    prevStablePattern = null;
  }
}

/**
 * Compares two normalized texts in O(n) time to count non-empty changed lines and extract bounded
 * candidate noise rules (excluding any IDs in `skipIds`).
 */
export function analyzeLineChanges(
  beforeText: string,
  afterText: string,
  skipIds: ReadonlySet<string>,
  options: { includeBefore?: boolean; maxCandidates?: number } = {},
): { changedLineCount: number; candidates: RoutineCheckNoiseCandidate[] } {
  const beforeLines = beforeText ? beforeText.split("\n") : [];
  const afterLines = afterText ? afterText.split("\n") : [];
  const beforeCounts = nonEmptyLineCounts(beforeLines);
  const afterCounts = nonEmptyLineCounts(afterLines);

  let removedCount = 0;
  for (const [line, count] of beforeCounts) {
    const diff = count - (afterCounts.get(line) ?? 0);
    if (diff > 0) removedCount += diff;
  }
  let addedCount = 0;
  for (const [line, count] of afterCounts) {
    const diff = count - (beforeCounts.get(line) ?? 0);
    if (diff > 0) addedCount += diff;
  }
  const changedLineCount = Math.max(removedCount, addedCount);
  if (changedLineCount === 0) return { changedLineCount: 0, candidates: [] };

  const maxCandidates = options.maxCandidates ?? ROUTINE_CHECK_NOISE_RULES_MAX;
  const candidates = new Map<string, RoutineCheckNoiseCandidate>();
  collectCandidatesFromLines(
    afterLines,
    afterCounts,
    beforeCounts,
    skipIds,
    candidates,
    maxCandidates,
  );
  if (options.includeBefore || candidates.size === 0) {
    collectCandidatesFromLines(
      beforeLines,
      beforeCounts,
      afterCounts,
      skipIds,
      candidates,
      maxCandidates,
    );
  }
  return { changedLineCount, candidates: [...candidates.values()] };
}

/**
 * Detects auto-ignored noise rules from two baseline fetches taken a few seconds apart.
 * Refuses to return rules that would wipe out every non-empty line of the baseline.
 */
export function detectBaselineNoise(
  firstText: string,
  secondText: string,
  existing: RoutineCheckNoiseState,
  createdAt: string,
): RoutineCheckNoiseRule[] {
  if (!firstText || !secondText || firstText === secondText) return [];
  const skipIds = new Set<string>([...existing.keptIds, ...existing.rules.map((rule) => rule.id)]);
  const room = Math.max(0, ROUTINE_CHECK_NOISE_RULES_MAX - existing.rules.length);
  if (room === 0) return [];

  const { candidates } = analyzeLineChanges(firstText, secondText, skipIds, {
    includeBefore: true,
    maxCandidates: room,
  });
  if (!candidates.length) return [];

  const detected: RoutineCheckNoiseRule[] = candidates.map((candidate) => ({
    ...candidate,
    source: "auto",
    createdAt,
  }));
  const remaining = applyNoiseRules(secondText, [...existing.rules, ...detected]);
  if (!remaining.trim()) return [];
  return detected;
}

export function formatSuggestionSample(candidates: readonly RoutineCheckNoiseCandidate[]): string {
  const first = candidates[0];
  if (!first) return "";
  const second = candidates[1];
  if (!second) return truncateNoiseSample(first.sample, MAX_SAMPLE_DISPLAY_CHARS);
  return truncateNoiseSample(
    `${truncateNoiseSample(first.sample, 46)} / ${truncateNoiseSample(second.sample, 46)}`,
    MAX_SAMPLE_DISPLAY_CHARS,
  );
}

/**
 * Applies a check execution's noise delta onto the latest stored noise state inside the DB
 * transaction so concurrent user actions (ignore / keep / restore) are never clobbered.
 */
export function applyNoiseOutcomeUpdate(
  current: RoutineCheckNoiseState,
  update: NoiseOutcomeUpdate,
): RoutineCheckNoiseState {
  if (update.kind === "baseline") {
    const kept = new Set(current.keptIds);
    const existingIds = new Set(current.rules.map((rule) => rule.id));
    const merged = [...current.rules];
    for (const rule of update.autoRules) {
      if (merged.length >= ROUTINE_CHECK_NOISE_RULES_MAX) break;
      if (kept.has(rule.id) || existingIds.has(rule.id)) continue;
      existingIds.add(rule.id);
      merged.push(rule);
    }
    return {
      ...current,
      baselineDone: true,
      rules: merged,
      consecutiveSmallChanges: 0,
      recentChangeRuleIds: [],
    };
  }

  if (update.kind === "unchanged") {
    return {
      ...current,
      consecutiveSmallChanges: 0,
      recentChangeRuleIds: [],
    };
  }

  // outcome === "changed"
  const ignoredOrKept = new Set<string>([
    ...current.keptIds,
    ...current.rules.map((rule) => rule.id),
  ]);
  const eligible = update.candidates
    .filter((candidate) => !ignoredOrKept.has(candidate.id))
    .slice(0, ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES);

  if (
    update.changedLineCount >= 1 &&
    update.changedLineCount <= ROUTINE_CHECK_NOISE_SMALL_CHANGE_MAX_LINES &&
    eligible.length > 0
  ) {
    const consecutiveSmallChanges = Math.min(10_000, current.consecutiveSmallChanges + 1);
    const recentChangeRuleIds = [
      ...current.recentChangeRuleIds,
      eligible.map((candidate) => candidate.id),
    ].slice(-ROUTINE_CHECK_NOISE_SUGGESTION_THRESHOLD);
    const suggestion =
      current.suggestion ??
      (consecutiveSmallChanges >= ROUTINE_CHECK_NOISE_SUGGESTION_THRESHOLD
        ? {
            rules: eligible,
            sample: formatSuggestionSample(eligible),
            consecutiveCount: consecutiveSmallChanges,
            suggestedAt: update.checkedAt,
          }
        : null);
    return {
      ...current,
      consecutiveSmallChanges,
      recentChangeRuleIds,
      suggestion,
    };
  }

  return {
    ...current,
    consecutiveSmallChanges: 0,
    recentChangeRuleIds: [],
  };
}

export function capKeptIds(ids: readonly string[]): string[] {
  const ordered = new Set<string>();
  for (const id of ids) {
    const trimmed = id.trim().slice(0, 64);
    if (!trimmed) continue;
    ordered.delete(trimmed);
    ordered.add(trimmed);
  }
  const list = [...ordered];
  return list.length > ROUTINE_CHECK_NOISE_KEPT_MAX
    ? list.slice(-ROUTINE_CHECK_NOISE_KEPT_MAX)
    : list;
}
