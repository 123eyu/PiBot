import { createHash } from "node:crypto";
import { textDiff } from "@pibot/brain/kit";
import { ROUTINE_CHECK_DIFF_MAX_CHARS } from "@pibot/protocol";

const TRUNCATED_SUFFIX = "\n[已截断 / Truncated]";

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Normalizes line endings and trailing whitespace so insignificant formatting jitter never wakes. */
export function normalizeText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Plain-text section/snippet filter: retains matching lines (case-insensitive) plus 1 line of
 * surrounding context so a narrow watch ignores unrelated page chrome.
 */
export function applyTextFilter(text: string, filter: string): string {
  const needle = filter.trim().toLowerCase();
  if (!needle) return text;
  const lines = text.split("\n");
  const keep = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? "").toLowerCase().includes(needle)) {
      if (i > 0) keep.add(i - 1);
      keep.add(i);
      if (i + 1 < lines.length) keep.add(i + 1);
    }
  }
  if (!keep.size) return "";
  const indices = [...keep].sort((a, b) => a - b);
  const out: string[] = [];
  let prev = -2;
  for (const index of indices) {
    if (prev >= 0 && index > prev + 1) out.push("...");
    out.push(lines[index] ?? "");
    prev = index;
  }
  return out.join("\n").trim();
}

/** Bounds any diff summary strictly to 4 KB (4096 UTF-16 code units) without splitting surrogates. */
export function boundDiffSummary(text: string): string {
  const clean = text.trim();
  if (clean.length <= ROUTINE_CHECK_DIFF_MAX_CHARS) return clean;
  const limit = ROUTINE_CHECK_DIFF_MAX_CHARS - TRUNCATED_SUFFIX.length;
  return clean.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "") + TRUNCATED_SUFFIX;
}

/** Computes a bounded before/after unified diff for web or command output changes. */
export async function formatTextDiff(
  label: string,
  before: string | null,
  after: string,
  signal: AbortSignal,
): Promise<string> {
  const diff = await textDiff(label, before, after, signal);
  return boundDiffSummary(diff || after);
}
