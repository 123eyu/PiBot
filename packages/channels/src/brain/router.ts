import type { ChannelTarget } from "@pibot/channels-contract";

export interface DirectoryEntry {
  target: ChannelTarget;
  name: string;
  /** Lower-cased keys this entry answers to: its name, alias, full pinyin and initials. */
  keys: string[];
  /** Keys eligible for fuzzy edit-distance matching (excludes short initials to avoid noise). */
  fuzzyKeys?: string[];
}
/** Bots and groups the sender may reach, plus Pi; built per message from the cached lists. */
export interface Directory {
  pi: DirectoryEntry;
  entries: DirectoryEntry[];
}

export type Route =
  | {
      kind: "target";
      target: ChannelTarget;
      text: string;
      via: "reply" | "topic" | "name" | "default";
    }
  | { kind: "multi_bot"; bots: DirectoryEntry[]; text: string }
  | { kind: "choose"; name: string; options: DirectoryEntry[]; text: string; fuzzy?: boolean }
  | { kind: "not_found"; name: string };

const normalize = (name: string) => name.trim().toLowerCase().replace(/\s+/g, "");
/** "小研：…", "小研, …", "@小研 …": the name and what follows. */
const LEADING = /^@?([^\s:：,，@]{1,32})\s*[:：,，]\s*([\s\S]*)$/;
const AT = /(^|\s)@([^\s@:：,，]{1,32})/g;

/** Bounded Levenshtein distance; stops early once distance exceeds `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(
        (prev[j] as number) + 1,
        (curr[j - 1] as number) + 1,
        (prev[j - 1] as number) + cost,
      );
      curr.push(val);
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > max) return max + 1;
    prev = curr;
  }
  return prev[b.length] as number;
}

function exactOrPrefix(directory: Directory, name: string): DirectoryEntry[] {
  const key = normalize(name);
  if (!key) return [];
  const all = [directory.pi, ...directory.entries];
  const exact = all.filter((e) => e.keys.includes(key));
  if (exact.length) return exact;
  // Unique prefix of a name, so "/xiao" or "@研究" still finds one; several -> the person picks.
  return key.length >= 2 ? all.filter((e) => e.keys.some((k) => k.startsWith(key))) : [];
}

function fuzzyLookup(directory: Directory, name: string): DirectoryEntry[] {
  const key = normalize(name);
  if (key.length < 2) return [];
  const maxDist = key.length >= 6 ? 2 : 1;
  const all = [directory.pi, ...directory.entries];
  const scored: { entry: DirectoryEntry; score: number }[] = [];
  for (const entry of all) {
    const candidates = entry.fuzzyKeys ?? entry.keys;
    let best = Number.POSITIVE_INFINITY;
    for (const k of candidates) {
      if (k.length < 2) continue;
      if (k.includes(key) || key.includes(k)) {
        best = Math.min(best, 0.5 + Math.abs(k.length - key.length) * 0.05);
        continue;
      }
      const d = editDistance(key, k, maxDist);
      if (d <= maxDist) best = Math.min(best, d + 1);
    }
    if (Number.isFinite(best)) scored.push({ entry, score: best });
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, 6).map((s) => s.entry);
}

function stripMentions(text: string, tokens: string[]): string {
  let out = text;
  for (const token of tokens) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|\\s)@${escaped}(?=\\s|$|[:：,，])`, "g"), "$1");
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

/**
 * Deterministic routing order:
 * 1. Quote-reply goes back to whichever Bot or group wrote the quoted message.
 * 2. Explicit mention / slash command / leading name picks that Bot or group (2+ Bots -> multi_bot;
 *    ambiguous or close fuzzy match -> interactive picker).
 * 3. Platform topic/thread stays with the Bot or group bound to that topic.
 * 4. Fallback: chat default (Pi in a private chat; mapped Pi Bot group in an IM group).
 */
export function route(input: {
  text: string;
  command?: { name: string; args: string };
  quoted?: ChannelTarget | null;
  topic?: ChannelTarget | null;
  fallback: ChannelTarget | null;
  chatKind?: "dm" | "group";
  directory: Directory;
}): Route {
  const { directory } = input;
  const named = (name: string, text: string): Route => {
    const found = exactOrPrefix(directory, name);
    if (found.length === 1)
      return { kind: "target", target: (found[0] as DirectoryEntry).target, text, via: "name" };
    if (found.length > 1) return { kind: "choose", name, options: found.slice(0, 8), text };
    const fuzzy = fuzzyLookup(directory, name);
    if (fuzzy.length > 0)
      return { kind: "choose", name, options: fuzzy.slice(0, 8), text, fuzzy: true };
    return { kind: "not_found", name };
  };
  const text = input.command ? input.command.args : input.text;
  if (input.quoted) return { kind: "target", target: input.quoted, text, via: "reply" };
  if (input.command && !["start", "help", "pi"].includes(input.command.name))
    return named(input.command.name, input.command.args);
  const leading = LEADING.exec(text);
  if (leading && exactOrPrefix(directory, leading[1] as string).length)
    return named(leading[1] as string, (leading[2] as string).trim());

  const rawMentions = [...text.matchAll(AT)].map((m) => m[2] as string);
  // In IM groups, humans also @mention each other; ignore tokens that have no Bot/group match at all.
  const mentions =
    input.chatKind === "group"
      ? rawMentions.filter(
          (n) => exactOrPrefix(directory, n).length > 0 || fuzzyLookup(directory, n).length > 0,
        )
      : rawMentions;

  if (mentions.length >= 2) {
    const resolvedBots: DirectoryEntry[] = [];
    const seenBotIds = new Set<string>();
    const matchedTokens: string[] = [];
    for (const token of mentions) {
      const hits = exactOrPrefix(directory, token);
      if (hits.length > 1) {
        return {
          kind: "choose",
          name: token,
          options: hits.slice(0, 8),
          text: stripMentions(text, [token]),
        };
      }
      if (hits.length === 1) {
        const hit = hits[0] as DirectoryEntry;
        if (hit.target.kind === "bot" && !seenBotIds.has(hit.target.botId)) {
          seenBotIds.add(hit.target.botId);
          resolvedBots.push(hit);
          matchedTokens.push(token);
        }
      }
    }
    if (resolvedBots.length >= 2) {
      return {
        kind: "multi_bot",
        bots: resolvedBots,
        text: stripMentions(text, matchedTokens),
      };
    }
  }

  if (mentions.length === 1) {
    const name = mentions[0] as string;
    return named(name, stripMentions(text, [name]));
  }
  if (input.topic) return { kind: "target", target: input.topic, text, via: "topic" };
  return { kind: "target", target: input.fallback ?? directory.pi.target, text, via: "default" };
}

export const sameTarget = (a: ChannelTarget, b: ChannelTarget) =>
  a.kind === b.kind &&
  (a.kind === "bot" ? a.botId === (b as typeof a).botId : a.groupId === (b as typeof a).groupId);
