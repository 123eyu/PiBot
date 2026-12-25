import { createHash } from "node:crypto";
import type { Api, Model } from "@earendil-works/pi-ai";

/**
 * OpenRouter's sticky-routing key for one Bot's requests, or nothing for other providers.
 *
 * OpenRouter serves one model from several providers, and each keeps its own prompt cache. It
 * keeps a conversation on one provider (the request's session id, else a hash of its first
 * system and user messages), but a new chat starts from a new key and lands wherever load
 * balancing puts it. A Bot's system prompt and tools (~25k tokens) are the same in every chat,
 * yet a new chat's first turn missed that cache whenever it landed elsewhere (3 of 5 first
 * turns in the computer-use trial, on River and Cohere instead of CoreWeave). Keyed by Bot,
 * every chat of that Bot goes to the provider that already holds the prefix: in a replay of
 * four new chats over one ~21k-token prompt, 3 of 3 later first turns read 20,992 tokens from
 * the cache, against 1 of 3 without the key. Stickiness still ends after an hour idle or on a
 * provider error. The key is a hash: OpenRouter learns no Bot id or name from it.
 */
export function openRouterAffinity(model: Model<Api>, botId: string): string | undefined {
  let host: string;
  try {
    host = new URL(model.baseUrl).hostname;
  } catch {
    return undefined;
  }
  if (
    model.provider !== "openrouter" &&
    host !== "openrouter.ai" &&
    !host.endsWith(".openrouter.ai")
  )
    return undefined;
  return `pibot-${createHash("sha256").update(`pibot-affinity:${botId}`).digest("hex").slice(0, 32)}`;
}
