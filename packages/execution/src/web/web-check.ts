import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import type { RequestInit, Response } from "undici";
import { withDeadline } from "../core/deadline.ts";
import { ExecError } from "../core/types.ts";
import { type BlockedPageReason, blockedPage } from "./blocked-page.ts";
import { htmlText } from "./html-text.ts";
import {
  isProxyAuthenticationFailure,
  isProxyUnavailable,
  type NetworkProxy,
  ProxyCredentialsError,
  proxyAgent,
} from "./network-proxy.ts";
import { checkedUrl, checkProxyTarget, publicAddresses, waitForWeb } from "./web-address.ts";
import { webFailure } from "./web-error.ts";

export interface WebCheckFetchOptions {
  url: string;
  mode: "web" | "feed" | "status";
  method?: "GET" | "HEAD";
  /** Optional CSS selector for HTML extraction in `web` mode (never executes page scripts). */
  selector?: string;
  /** Maximum decompressed response bytes (defaults to 2 MB). */
  maxBytes?: number;
  /** Request timeout in milliseconds (defaults to 20 s). */
  timeoutMs?: number;
  /** When true (status checks), refuse to follow redirects to a different origin. */
  sameOriginRedirectsOnly?: boolean;
  proxy?: NetworkProxy;
  signal: AbortSignal;
  /** Re-evaluated on the initial URL and every redirect hop, matching `web_fetch`. */
  allowDomain(domain: string, signal: AbortSignal, url: string): Promise<boolean>;
  /**
   * The one local-network origin the person confirmed for this check. Only hops on it may dial
   * private addresses, directly (never through the proxy), and only when every DNS answer passes
   * `addressAllowed` again on this request; any other hop keeps the public-only rule.
   */
  privateTarget?: {
    matches(url: URL): boolean;
    addressAllowed(address: string, url: URL): boolean;
  };
}

export interface WebCheckFetchResult {
  url: string;
  domain: string;
  status: number;
  ok: boolean;
  latencyMs: number;
  mimeType: string;
  title: string;
  text: string;
  /** Previous HTML extraction, so a watcher can rebase without a formatting-only wake. */
  legacyText?: string;
  bytesRead: number;
  /** True when a status check stopped at a cross-origin redirect without following it. */
  redirectedCrossOrigin?: boolean;
  redirectLocationHost?: string;
  blocked?: BlockedPageReason;
  /** The final response came from the confirmed local-network origin. */
  privateNetwork?: boolean;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;

async function readBoundedBytes(
  response: Response,
  signal: AbortSignal,
  limit: number,
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await waitForWeb(reader.read(), signal);
      if (done) break;
      size += value.length;
      if (size > limit) throw new ExecError("web_failed", "response_too_large");
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    try {
      await withDeadline(reader.cancel(), 1000, new ExecError("web_failed", "cleanup_failed"));
    } finally {
      reader.releaseLock();
    }
  }
}

async function extractSelectedHtmlText(html: string, selector: string) {
  const { parseHTML } = await import("linkedom");
  const { document } = parseHTML(html);
  const title = document.querySelector("title")?.textContent?.trim() ?? "";
  for (const node of document.querySelectorAll("script,style,noscript,iframe")) node.remove();
  let nodes: Iterable<{ textContent: string | null }>;
  try {
    nodes = document.querySelectorAll(selector);
  } catch {
    throw new ExecError("invalid_input", "html_failed");
  }
  const parts: string[] = [];
  for (const node of nodes) {
    const chunk = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (chunk) parts.push(chunk);
  }
  return { title, text: parts.join("\n") };
}

function acceptHeader(mode: WebCheckFetchOptions["mode"]) {
  if (mode === "feed")
    return "application/rss+xml,application/atom+xml,application/xml,text/xml,application/feed+json,application/json,text/plain";
  if (mode === "status") return "text/html,text/plain,application/json,application/xml,*/*;q=0.1";
  return "text/html,text/plain,application/json,application/xml";
}

function supportedMime(mode: WebCheckFetchOptions["mode"], mimeType: string) {
  if (!mimeType) return true;
  if (mode === "status") return true;
  if (/^text\//.test(mimeType)) return true;
  if (
    /^application\/(?:json|xml|xhtml\+xml|rss\+xml|atom\+xml|feed\+json|[^;]+\+(?:json|xml))$/.test(
      mimeType,
    )
  )
    return true;
  return false;
}

function hopUrl(href: string, privateTarget: WebCheckFetchOptions["privateTarget"]): URL {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    throw new ExecError("web_blocked", "unsupported_url");
  }
  if (!privateTarget?.matches(parsed)) return checkedUrl(href);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new ExecError("web_blocked", "unsupported_url");
  parsed.hash = "";
  return parsed;
}

/** Answers for a confirmed local origin, pinned for the dial; a public or refused one fails closed. */
async function privateAddresses(
  url: URL,
  signal: AbortSignal,
  privateTarget: NonNullable<WebCheckFetchOptions["privateTarget"]>,
): Promise<LookupAddress[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(hostname);
  const list = family
    ? [{ address: hostname, family }]
    : await new Promise<LookupAddress[]>((resolve, reject) => {
        // DNS itself is not cancellable; bound its caller while ignoring any late completion.
        const abort = () => {
          signal.removeEventListener("abort", abort);
          reject(new ExecError("web_failed", "cancelled"));
        };
        signal.addEventListener("abort", abort, { once: true });
        void lookup(hostname, { all: true, verbatim: true })
          .then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", abort));
        if (signal.aborted) abort();
      });
  if (!list.length || list.some(({ address }) => !privateTarget.addressAllowed(address, url)))
    throw new ExecError("web_blocked", "local_address_changed");
  return list;
}

/**
 * An error status from a watched page. The status travels with the error so the routine can say
 * "404" instead of only "an error status"; it is a number from the response line, never content.
 */
export class CheckHttpStatusError extends ExecError {
  constructor(readonly status: number) {
    super("web_failed", "http_status");
    this.name = "CheckHttpStatusError";
  }
}

/**
 * Fetches one target URL for routine check-first watchers using the same DNS pinning, private
 * network refusal, cookie-less transport, proxy handling and per-hop domain policy as `fetchPage`.
 */
export async function fetchCheckTarget(
  options: WebCheckFetchOptions,
): Promise<WebCheckFetchResult> {
  const maxBytes = Math.min(
    DEFAULT_MAX_BYTES,
    Math.max(1024, options.maxBytes ?? DEFAULT_MAX_BYTES),
  );
  const timeoutMs = Math.min(60_000, Math.max(1000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const method = options.method ?? "GET";
  const timeout = new AbortController();
  const { Agent, fetch } = createRequire(import.meta.url)("undici") as typeof import("undici");
  const signal = AbortSignal.any([options.signal, timeout.signal]);
  const startedAt = performance.now();
  let remaining = timeoutMs;
  let stageStart = startedAt;
  let timer = setTimeout(() => timeout.abort(), remaining);
  let url = hopUrl(options.url, options.privateTarget);
  const initialOrigin = url.origin;
  let stage: NonNullable<ExecError["reason"]> = "dns_failed";

  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      signal.throwIfAborted();
      const domain = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      stage = "dns_failed";
      const granted = options.privateTarget?.matches(url) === true;
      const proxy = granted ? undefined : options.proxy;
      if (proxy) await checkProxyTarget(url, signal);
      const addresses =
        granted && options.privateTarget
          ? await privateAddresses(url, signal, options.privateTarget)
          : proxy
            ? []
            : await publicAddresses(url, signal);

      clearTimeout(timer);
      remaining -= performance.now() - stageStart;
      const allowed = await waitForWeb(options.allowDomain(domain, signal, url.href), signal);
      stageStart = performance.now();
      timer = setTimeout(() => timeout.abort(), Math.max(1, remaining));
      if (!allowed) throw new ExecError("web_blocked", "domain_denied");
      signal.throwIfAborted();

      const agent = proxy
        ? proxyAgent(proxy)
        : new Agent({
            connect: {
              ...(url.protocol === "https:" && !isIP(domain) ? { servername: domain } : {}),
              lookup: (_host, lookupOptions, callback) => {
                if (lookupOptions.all) callback(null, addresses);
                else {
                  const address = addresses[0];
                  if (!address) callback(new Error("No address"), "", 4);
                  else callback(null, address.address, address.family);
                }
              },
            },
          });

      let response: Response | undefined;
      try {
        const init: RequestInit = {
          method,
          signal,
          dispatcher: agent,
          redirect: "manual",
          credentials: "omit",
          headers: {
            "User-Agent": "Pi Bot/0.0.0 (web_fetch)",
            Accept: acceptHeader(options.mode),
          },
        };
        stage = "connection_failed";
        response = await waitForWeb(fetch(url, init), signal);
        const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));

        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get("location");
          if (!location) {
            if (options.mode === "status") {
              return {
                url: url.href,
                domain,
                ...(granted ? { privateNetwork: true } : {}),
                status: response.status,
                ok: false,
                latencyMs,
                mimeType: "",
                title: "",
                text: "",
                bytesRead: 0,
              };
            }
            throw new ExecError("web_failed", "redirect_limit");
          }
          const nextUrl = hopUrl(new URL(location, url).href, options.privateTarget);
          if (options.sameOriginRedirectsOnly && nextUrl.origin !== initialOrigin) {
            return {
              url: url.href,
              domain,
              ...(granted ? { privateNetwork: true } : {}),
              status: response.status,
              ok: false,
              latencyMs,
              mimeType: "",
              title: "",
              text: "",
              bytesRead: 0,
              redirectedCrossOrigin: true,
              redirectLocationHost: nextUrl.hostname.toLowerCase(),
            };
          }
          if (redirects === 5) throw new ExecError("web_failed", "redirect_limit");
          url = nextUrl;
          continue;
        }

        const mimeType =
          response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";

        if (options.mode === "status") {
          if (method === "HEAD") {
            return {
              url: url.href,
              domain,
              ...(granted ? { privateNetwork: true } : {}),
              status: response.status,
              ok: response.ok,
              latencyMs,
              mimeType,
              title: "",
              text: "",
              bytesRead: 0,
            };
          }
          stage = "body_failed";
          const bytes = await readBoundedBytes(response, signal, maxBytes);
          const content = new TextDecoder().decode(bytes);
          return {
            url: url.href,
            domain,
            ...(granted ? { privateNetwork: true } : {}),
            status: response.status,
            ok: response.ok,
            latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
            mimeType,
            title: "",
            text: content,
            bytesRead: bytes.length,
          };
        }

        if (!response.ok && ![403, 429, 503].includes(response.status))
          throw new CheckHttpStatusError(response.status);
        if (!supportedMime(options.mode, mimeType))
          throw response.ok
            ? new ExecError("web_blocked", "unsupported_content_type")
            : new CheckHttpStatusError(response.status);

        stage = "body_failed";
        const bytes = await readBoundedBytes(response, signal, maxBytes);
        const content = new TextDecoder().decode(bytes);

        if (options.mode === "feed") {
          if (!response.ok) throw new CheckHttpStatusError(response.status);
          return {
            url: url.href,
            domain,
            ...(granted ? { privateNetwork: true } : {}),
            status: response.status,
            ok: true,
            latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
            mimeType,
            title: "",
            text: content,
            bytesRead: bytes.length,
          };
        }

        stage = "html_failed";
        const isHtml = mimeType.includes("html");
        const extracted = isHtml
          ? options.selector
            ? await extractSelectedHtmlText(content, options.selector)
            : await htmlText(content, { preserveBlockLines: options.mode === "web" })
          : { title: "", text: content };
        signal.throwIfAborted();
        const text = extracted.text.trim();
        const responseFacts = { status: response.status, url: url.href };
        const blocked =
          blockedPage(responseFacts, content) ??
          blockedPage(responseFacts, `${extracted.title}\n${text}`);
        if (!response.ok && !blocked) throw new CheckHttpStatusError(response.status);
        return {
          url: url.href,
          domain,
          ...(granted ? { privateNetwork: true } : {}),
          status: response.status,
          ok: response.ok,
          latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
          mimeType,
          title: extracted.title,
          text,
          ...("legacyText" in extracted && typeof extracted.legacyText === "string"
            ? { legacyText: extracted.legacyText.trim() }
            : {}),
          bytesRead: bytes.length,
          ...(blocked ? { blocked } : {}),
        };
      } finally {
        await withDeadline(
          Promise.all([
            response?.body && !response.body.locked ? response.body.cancel() : Promise.resolve(),
            agent.destroy(),
          ]),
          1000,
          new ExecError("web_failed", "cleanup_failed"),
        );
      }
    }
    throw new ExecError("web_failed", "redirect_limit");
  } catch (error) {
    if (options.signal.aborted) throw new ExecError("web_failed", "cancelled");
    if (timeout.signal.aborted) throw new ExecError("web_failed", "timeout");
    if (isProxyAuthenticationFailure(error)) throw new ExecError("web_failed", "proxy_auth_failed");
    if (error instanceof ProxyCredentialsError)
      throw new ExecError("web_failed", "proxy_credentials_unavailable");
    if (isProxyUnavailable(error)) throw new ExecError("web_failed", "proxy_unavailable");
    if (error instanceof ExecError) {
      if (error.code === "web_failed" && !error.reason) throw new ExecError("web_failed", stage);
      throw error;
    }
    throw webFailure(error, stage);
  } finally {
    clearTimeout(timer);
  }
}
