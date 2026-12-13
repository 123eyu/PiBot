import type { BuiltinRoleView } from "@pibot/protocol";

const STOP_WORDS = new Set([
  "帮我",
  "一个",
  "用来",
  "负责",
  "可以",
  "主要",
  "这个",
  "那个",
  "一些",
  "the",
  "and",
  "for",
  "with",
  "help",
  "bot",
  "that",
  "this",
]);

function extractTerms(query: string): string[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [];
  const words = normalized
    .split(/[\s,，。、；;：:！!？?/\-+()（）【】[\]「」""''·]+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
  // Also extract 2-char CJK bigrams so natural Chinese sentences like "运营小红书写笔记配图" match role copy.
  const cjk = normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  const bigrams: string[] = [];
  for (const run of cjk) {
    if (run.length <= 4) bigrams.push(run);
    for (let i = 0; i + 2 <= run.length && bigrams.length < 24; i += 1) {
      const pair = run.slice(i, i + 2);
      if (!STOP_WORDS.has(pair)) bigrams.push(pair);
    }
  }
  return [...new Set([...words, ...bigrams])];
}

/**
 * Scores roles against a free-form job description so the picker can highlight the closest
 * built-in roles without hiding the rest of the catalog.
 */
export function matchRolesByDescription(
  roles: readonly BuiltinRoleView[],
  query: string,
): BuiltinRoleView[] {
  const trimmed = query.trim().toLocaleLowerCase();
  if (!trimmed) return [];
  const terms = extractTerms(trimmed);
  const scored: { role: BuiltinRoleView; score: number }[] = [];
  for (const role of roles) {
    const haystack = [
      role.name,
      role.defaultBotName,
      role.summary,
      role.persona.slice(0, 600),
      ...role.skills.map((s) => `${s.name} ${s.description}`),
    ]
      .join(" ")
      .toLocaleLowerCase();
    let score = 0;
    if (role.name.toLocaleLowerCase().includes(trimmed)) score += 10;
    if (role.summary.toLocaleLowerCase().includes(trimmed)) score += 6;
    for (const term of terms) {
      if (role.name.toLocaleLowerCase().includes(term)) score += 4;
      else if (role.summary.toLocaleLowerCase().includes(term)) score += 3;
      else if (haystack.includes(term)) score += 1;
    }
    if (score >= 2) scored.push({ role, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3).map((entry) => entry.role);
}
