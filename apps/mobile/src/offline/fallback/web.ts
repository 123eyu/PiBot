import type { Context, Model, PortableApi } from "@pibot/agent/portable";
import { isPrivateHost } from "@pibot/policy/portable";
import type { OfflineSearchProvider } from "@pibot/protocol";
import { z } from "zod";
import type { Stream } from "../loop.ts";

// Searching and reading pages from the phone while no host is reachable. Search goes first to
// the Bot's own model vendor's built-in search (the conversation already goes there), then to the
// search service whose key the person shared from the computer. Pages are read with a plain,
// cookieless GET; whatever comes back is external data the caller marks as such.

export interface SearchRow {
  title: string;
  url: string;
  snippet: string;
}
const RESULTS = 6;
const PAGE_BYTES = 2_000_000;
const PAGE_CHARS = 20_000;

/** Official vendor endpoints whose built-in search is known; compatible endpoints may lack it. */
function nativeSearchTool(model: Model<PortableApi>) {
  let host: string;
  try {
    host = new URL(model.baseUrl).hostname;
  } catch {
    return undefined;
  }
  if (model.api === "anthropic-messages" && host === "api.anthropic.com")
    return { type: "web_search_20250305", name: "web_search", max_uses: 3 };
  if (model.api === "openai-responses" && host === "api.openai.com") return { type: "web_search" };
  return undefined;
}
export const hasNativeSearch = (model: Model<PortableApi>) => !!nativeSearchTool(model);
/**
 * One model call with only the vendor's search tool: the answer is the vendor's own summary of
 * what it found (with its links). Undefined when this vendor has none or the call failed.
 */
export async function nativeSearch(
  input: {
    model: Model<PortableApi>;
    apiKey: string;
    headers?: Record<string, string>;
    stream: Stream;
    language: "zh" | "en";
  },
  query: string,
  signal: AbortSignal,
) {
  const tool = nativeSearchTool(input.model);
  if (!tool) return undefined;
  const context: Context = {
    systemPrompt:
      input.language === "zh"
        ? "用联网搜索查这个问题，列出最相关的几条结果：标题、网址和一句话摘要。只写搜索到的内容。"
        : "Search the web for this and list the most relevant results: title, address and a one-line summary each. Only report what the search found.",
    messages: [{ role: "user", content: query, timestamp: Date.now() }],
  };
  let text = "";
  let failed = false;
  for await (const event of input.stream(input.model, context, {
    apiKey: input.apiKey,
    ...(input.headers ? { headers: input.headers } : {}),
    signal,
    maxTokens: Math.min(input.model.maxTokens, 2048),
    maxRetries: 0,
    timeoutMs: 60_000,
    onPayload: (payload) => {
      if (!payload || typeof payload !== "object") return undefined;
      const body = payload as { tools?: unknown[] };
      return { ...body, tools: [...(body.tools ?? []), tool] };
    },
  })) {
    if (event.type === "text_delta") text += event.delta;
    if (event.type === "error") failed = true;
  }
  return failed || !text.trim() ? undefined : text.trim().slice(0, 8000);
}

const Row = z.object({
  title: z.string().max(8192),
  url: z.string().max(32768),
  description: z.string().max(65536).optional(),
  content: z.string().max(65536).optional(),
  snippet: z.string().max(65536).optional(),
  snippets: z.array(z.string().max(65536)).optional(),
});
const BraveSchema = z.object({ web: z.object({ results: z.array(Row).max(100) }).optional() });
const ResultsSchema = z.object({ results: z.array(Row).max(1000) });
const YouSchema = z.union([
  z.object({ results: z.object({ web: z.array(Row).max(1000) }) }).transform((v) => v.results.web),
  z.object({ results: z.array(Row).max(1000) }).transform((v) => v.results),
  z.object({ web: z.array(Row).max(1000) }).transform((v) => v.web),
]);
/** The same requests as the computer's search service makes with this provider and key. */
export async function keySearch(
  provider: OfflineSearchProvider,
  key: string,
  query: string,
  signal: AbortSignal,
): Promise<SearchRow[]> {
  const headers: Record<string, string> = { accept: "application/json" };
  let url: URL;
  let body: string | undefined;
  if (provider === "brave") {
    url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(RESULTS));
    headers["X-Subscription-Token"] = key;
  } else if (provider === "tavily") {
    url = new URL("https://api.tavily.com/search");
    headers.authorization = `Bearer ${key}`;
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ query, max_results: RESULTS, include_answer: false });
  } else if (provider === "keenable") {
    url = new URL("https://api.keenable.ai/v1/search");
    headers["X-API-Key"] = key;
    headers["Content-Type"] = "application/json";
    headers["X-Keenable-Title"] = "Pi Bot";
    body = JSON.stringify({ query, max_results: RESULTS, snippet_max_length: 1000 });
  } else {
    url = new URL("https://ydc-index.io/v1/search");
    headers["X-API-Key"] = key;
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ query, count: RESULTS });
  }
  const response = await fetch(url.href, {
    method: body ? "POST" : "GET",
    headers,
    ...(body ? { body } : {}),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  // The status alone: a provider's error text can echo the request.
  if (!response.ok) throw new Error(`search_http_${response.status}`);
  const data: unknown = await response.json();
  const rows =
    provider === "brave"
      ? (BraveSchema.parse(data).web?.results ?? [])
      : provider === "you"
        ? YouSchema.parse(data)
        : ResultsSchema.parse(data).results;
  return rows.slice(0, RESULTS).flatMap((row) => {
    try {
      const address = new URL(row.url);
      if (!["http:", "https:"].includes(address.protocol)) return [];
      const snippet =
        row.snippet ||
        row.description ||
        row.content ||
        row.snippets?.filter(Boolean).join(" ") ||
        "";
      return [
        { title: row.title.slice(0, 300), url: address.href, snippet: snippet.slice(0, 600) },
      ];
    } catch {
      return [];
    }
  });
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
function decode(text: string) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1]?.toLowerCase() === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : all;
    }
    return ENTITIES[name.toLowerCase()] ?? all;
  });
}
/** A page's readable text: scripts, styles and markup gone, blocks on their own lines. */
export function pageText(html: string) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim();
  const body = html
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decode(body)
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\r]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return {
    title: title ? decode(title).slice(0, 300) : undefined,
    text: text.slice(0, PAGE_CHARS),
  };
}
/**
 * One public page, no cookies or credentials. A redirect that lands on a private address is
 * refused like the address itself would have been.
 */
export async function fetchPage(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    method: "GET",
    credentials: "omit",
    headers: { accept: "text/html,text/plain;q=0.9,*/*;q=0.5" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  const landed = response.url || url;
  if (isPrivateHost(new URL(landed).hostname))
    throw new Error("private_network_unavailable_on_phone");
  if (!response.ok) throw new Error(`page_http_${response.status}`);
  const type = response.headers.get("content-type") ?? "";
  if (!/text\/|html|xml|json/.test(type)) throw new Error("page_not_text");
  const raw = await response.text();
  const sized = raw.length > PAGE_BYTES ? raw.slice(0, PAGE_BYTES) : raw;
  const page = /html|xml/.test(type) ? pageText(sized) : { text: sized.slice(0, PAGE_CHARS) };
  return { url: landed, ...page, truncated: page.text.length >= PAGE_CHARS };
}
