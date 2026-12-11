import { ROUTINE_CHECK_SEEN_IDS_MAX } from "@pibot/protocol";
import { boundDiffSummary, sha256 } from "./diff.ts";

export interface ParsedFeedItem {
  id: string;
  title: string;
  link: string;
  published: string;
  summary: string;
}

export interface ParsedFeed {
  format: "rss" | "atom" | "json";
  items: ParsedFeedItem[];
}

const MAX_PARSED_ITEMS = 200;

function decodeEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d{1,7});/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'");
}

function stripTags(raw: string): string {
  return decodeEntities(raw)
    .replace(/<[^>]{0,2000}>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Linear scan for all blocks bounded by `<tag ...>...</tag>` without backtracking regexes. */
function findBlocks(xml: string, tagName: string, limit: number): string[] {
  const lower = xml.toLowerCase();
  const openPrefix = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  const blocks: string[] = [];
  let cursor = 0;
  while (blocks.length < limit) {
    const start = lower.indexOf(openPrefix, cursor);
    if (start < 0) break;
    const afterName = lower[start + openPrefix.length];
    if (
      afterName !== ">" &&
      afterName !== " " &&
      afterName !== "\t" &&
      afterName !== "\n" &&
      afterName !== "\r" &&
      afterName !== "/"
    ) {
      cursor = start + openPrefix.length;
      continue;
    }
    const openEnd = lower.indexOf(">", start);
    if (openEnd < 0) break;
    if (lower[openEnd - 1] === "/") {
      cursor = openEnd + 1;
      continue;
    }
    const close = lower.indexOf(closeTag, openEnd + 1);
    if (close < 0) break;
    blocks.push(xml.slice(openEnd + 1, close));
    cursor = close + closeTag.length;
  }
  return blocks;
}

/** Extracts the inner text of the first matching element in a single feed item block. */
function firstTagText(block: string, tagNames: readonly string[]): string {
  const lower = block.toLowerCase();
  for (const name of tagNames) {
    const openPrefix = `<${name}`;
    const closeTag = `</${name}>`;
    let pos = 0;
    while (pos < lower.length) {
      const start = lower.indexOf(openPrefix, pos);
      if (start < 0) break;
      const next = lower[start + openPrefix.length];
      if (next !== ">" && next !== " " && next !== "\t" && next !== "\n" && next !== "\r") {
        pos = start + openPrefix.length;
        continue;
      }
      const openEnd = lower.indexOf(">", start);
      if (openEnd < 0) break;
      if (lower[openEnd - 1] === "/") {
        pos = openEnd + 1;
        continue;
      }
      const close = lower.indexOf(closeTag, openEnd + 1);
      if (close < 0) break;
      const inner = block.slice(openEnd + 1, close);
      return stripTags(inner);
    }
  }
  return "";
}

/** Extracts an Atom `<link href="...">` attribute (preferring alternate or unlabeled links). */
function atomLinkHref(block: string): string {
  const lower = block.toLowerCase();
  let cursor = 0;
  let fallback = "";
  while (cursor < lower.length) {
    const start = lower.indexOf("<link", cursor);
    if (start < 0) break;
    const next = lower[start + 5];
    if (next !== ">" && next !== " " && next !== "\t" && next !== "\n" && next !== "\r") {
      cursor = start + 5;
      continue;
    }
    const end = lower.indexOf(">", start);
    if (end < 0) break;
    const tag = block.slice(start, end + 1);
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]{1,2048})"|'([^']{1,2048})')/i.exec(tag);
    const href = decodeEntities(hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim();
    if (href) {
      const relMatch = /\brel\s*=\s*(?:"([^"]{1,64})"|'([^']{1,64})')/i.exec(tag);
      const rel = (relMatch?.[1] ?? relMatch?.[2] ?? "").toLowerCase();
      if (!rel || rel === "alternate") return href;
      if (!fallback) fallback = href;
    }
    cursor = end + 1;
  }
  return fallback || firstTagText(block, ["link"]);
}

function stableItemId(rawId: string, title: string, link: string, published: string): string {
  const base = rawId.trim() || link.trim() || `${title}|${published}`;
  if (base.length <= 240 && !/[\r\n\0]/.test(base)) return base;
  return sha256(base).slice(0, 40);
}

function parseJsonFeed(raw: string): ParsedFeed | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.items)) return null;
  const items: ParsedFeedItem[] = [];
  for (const entry of record.items.slice(0, MAX_PARSED_ITEMS)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const title = typeof item.title === "string" ? item.title.trim().slice(0, 300) : "";
    const link =
      typeof item.url === "string"
        ? item.url.trim().slice(0, 1024)
        : typeof item.external_url === "string"
          ? item.external_url.trim().slice(0, 1024)
          : "";
    const published =
      typeof item.date_published === "string"
        ? item.date_published.trim().slice(0, 64)
        : typeof item.date_modified === "string"
          ? item.date_modified.trim().slice(0, 64)
          : "";
    const rawSummary =
      typeof item.summary === "string"
        ? item.summary
        : typeof item.content_text === "string"
          ? item.content_text
          : typeof item.content_html === "string"
            ? stripTags(item.content_html)
            : "";
    const rawId = typeof item.id === "string" ? item.id : "";
    if (!rawId && !title && !link) continue;
    items.push({
      id: stableItemId(rawId, title, link, published),
      title: title || link || "(untitled)",
      link,
      published,
      summary: rawSummary.replace(/\s+/g, " ").trim().slice(0, 240),
    });
  }
  return { format: "json", items };
}

/** Safely parses RSS 2.0, Atom 1.0, or JSON Feed responses without regex backtracking or eval. */
export function parseFeed(raw: string): ParsedFeed | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) return parseJsonFeed(trimmed);

  const lower = trimmed.toLowerCase();
  const isAtom = lower.includes("<feed") && (lower.includes("<entry") || lower.includes("atom"));
  const isRss = lower.includes("<rss") || lower.includes("<rdf:rdf") || lower.includes("<channel");
  if (!isAtom && !isRss) return null;

  if (isAtom) {
    const entries = findBlocks(trimmed, "entry", MAX_PARSED_ITEMS);
    const items: ParsedFeedItem[] = [];
    for (const block of entries) {
      const title = firstTagText(block, ["title"]).slice(0, 300);
      const link = atomLinkHref(block).slice(0, 1024);
      const published = firstTagText(block, ["published", "updated"]).slice(0, 64);
      const rawId = firstTagText(block, ["id"]);
      const summary = firstTagText(block, ["summary", "content"]).slice(0, 240);
      if (!rawId && !title && !link) continue;
      items.push({
        id: stableItemId(rawId, title, link, published),
        title: title || link || "(untitled)",
        link,
        published,
        summary,
      });
    }
    return { format: "atom", items };
  }

  const rssItems = findBlocks(trimmed, "item", MAX_PARSED_ITEMS);
  const items: ParsedFeedItem[] = [];
  for (const block of rssItems) {
    const title = firstTagText(block, ["title"]).slice(0, 300);
    const link = firstTagText(block, ["link"]).slice(0, 1024);
    const published = firstTagText(block, ["pubdate", "dc:date", "updated"]).slice(0, 64);
    const rawId = firstTagText(block, ["guid", "id"]);
    const summary = firstTagText(block, ["description", "content:encoded", "summary"]).slice(
      0,
      240,
    );
    if (!rawId && !title && !link) continue;
    items.push({
      id: stableItemId(rawId, title, link, published),
      title: title || link || "(untitled)",
      link,
      published,
      summary,
    });
  }
  return { format: "rss", items };
}

/** Merges newly seen feed item IDs with existing ones, evicting the oldest beyond 500. */
export function mergeFeedSeenIds(
  previous: readonly string[],
  currentItems: readonly ParsedFeedItem[],
): { seenIds: string[]; newItems: ParsedFeedItem[] } {
  const seenSet = new Set(previous);
  const newItems: ParsedFeedItem[] = [];
  const merged = [...previous];
  for (const item of currentItems) {
    if (!seenSet.has(item.id)) {
      seenSet.add(item.id);
      newItems.push(item);
      merged.push(item.id);
    }
  }
  const seenIds =
    merged.length > ROUTINE_CHECK_SEEN_IDS_MAX ? merged.slice(-ROUTINE_CHECK_SEEN_IDS_MAX) : merged;
  return { seenIds, newItems };
}

/** Formats ONLY the newly arrived feed items into a concise <=4 KB diff summary. */
export function formatNewFeedItemsDiff(
  feedUrl: string,
  newItems: readonly ParsedFeedItem[],
): string {
  const lines: string[] = [`New feed items (${newItems.length}) from ${feedUrl}:`];
  for (const item of newItems) {
    const meta = [item.published, item.link].filter(Boolean).join(" · ");
    lines.push(`- ${item.title}${meta ? ` (${meta})` : ""}`);
    if (item.summary) lines.push(`  ${item.summary}`);
  }
  return boundDiffSummary(lines.join("\n"));
}
