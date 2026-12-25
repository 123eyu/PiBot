import { createRequire } from "node:module";
import { isIP } from "node:net";
import type { Dispatcher, RequestInit } from "undici";
import {
  isProxyAuthenticationFailure,
  isProxyUnavailable,
  type NetworkProxy,
  ProxyAuthenticationError,
  ProxyUnavailableError,
  proxyAgent,
} from "./network-proxy.ts";

/**
 * How long an idle connection is kept. undici drops one after 4 s unless the server names a time,
 * so a request after a short pause paid for a new handshake. Kept under the 60 s and 75 s at which
 * common load balancers close idle connections: one closed by the server just as it is reused
 * fails the request.
 */
const IDLE_MS = 45_000;

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  return host === "::1" || /^::ffff:(?:127\.|7f[0-9a-f]{2}:)/.test(host);
}

/**
 * One brain owns the dispatchers until shutdown. Connections are kept and reused per route (direct,
 * or the configured proxy): a dispatcher made and destroyed for every request opened a new TCP
 * and TLS connection for each model turn, ~0.5 s of every OpenRouter turn measured from a Mac
 * (TLS 0.50-0.52 s of a 1.7-2.0 s request). A changed proxy closes the old route's dispatcher once
 * its requests finish; a cancelled request is ended by its own signal and leaves the pool alone.
 */
export function createNetworkFetch(
  proxy: () => NetworkProxy | undefined,
  { responseTimeoutMs }: { responseTimeoutMs?: number } = {},
) {
  const lifetime = new AbortController();
  const completions = new Set<Promise<void>>();
  const closing = new Set<Promise<void>>();
  let route: { key: string; agent: Dispatcher } | undefined;
  let cleanupFailed = false;
  const retire = (agent: Dispatcher, graceful: boolean) => {
    const done = (graceful ? agent.close() : agent.destroy())
      .catch(() => {
        cleanupFailed = true;
      })
      .finally(() => closing.delete(done));
    closing.add(done);
  };
  // The route key holds the proxy address with its credentials; it stays in this closure only.
  const dispatcherFor = (selected: NetworkProxy | undefined, timeouts: object) => {
    const key = selected ? `proxy:${selected.url}` : "direct";
    if (route?.key === key) return route.agent;
    const { Agent } = createRequire(import.meta.url)("undici") as typeof import("undici");
    if (route) retire(route.agent, true);
    const agent = selected
      ? proxyAgent(selected, timeouts)
      : new Agent({
          ...timeouts,
          connect: { timeout: 20_000 },
          keepAliveTimeout: IDLE_MS,
          keepAliveMaxTimeout: IDLE_MS,
        });
    route = { key, agent };
    return agent;
  };
  const networkFetch: typeof globalThis.fetch = async (input, init) => {
    const { fetch } = createRequire(import.meta.url)("undici") as typeof import("undici");

    lifetime.signal.throwIfAborted();
    const request = new Request(input, init);
    // A Request only exposes its body as a stream, which is sent in chunks without a length. Some
    // gateways and simple webhook receivers refuse that or read an empty body.
    const sized =
      typeof init?.body === "string" || init?.body instanceof Uint8Array ? init.body : undefined;
    const signal = AbortSignal.any([
      request.signal,
      lifetime.signal,
      AbortSignal.timeout(1_200_000),
    ]);
    const targetUrl = new URL(request.url);
    const loopback = isLoopbackHost(targetUrl.hostname);
    // Literal loopback servers (e.g. local Magpie) must never route through an outbound proxy,
    // and must reject redirects so a loopback request cannot escape without the proxy.
    const selected = loopback ? undefined : proxy();
    const timeouts = { headersTimeout: responseTimeoutMs, bodyTimeout: responseTimeoutMs };
    const agent = dispatcherFor(selected, timeouts);
    let complete = () => {};
    const completion = new Promise<void>((resolve) => {
      complete = resolve;
    });
    completions.add(completion);
    let finished = false;
    // The request is over (body read, cancelled or failed): stop() no longer waits for it.
    const close = async () => {
      if (finished) return;
      finished = true;
      completions.delete(completion);
      complete();
    };
    try {
      signal.throwIfAborted();
      const response = await fetch(request.url, {
        method: request.method,
        headers: [...request.headers],
        ...(sized !== undefined
          ? { body: sized }
          : request.body
            ? { body: request.body, duplex: "half" }
            : {}),
        signal,
        redirect: loopback && request.redirect !== "manual" ? "error" : request.redirect,
        dispatcher: agent,
      } as RequestInit);
      if (!response.body) {
        await close();
        return new Response(null, {
          status: response.status,
          statusText: response.statusText,
          headers: [...response.headers],
        });
      }
      const reader = response.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await reader.read();
            if (next.done) {
              await close();
              reader.releaseLock();
              controller.close();
            } else controller.enqueue(next.value);
          } catch (error) {
            await close();
            reader.releaseLock();
            controller.error(isProxyUnavailable(error) ? new ProxyUnavailableError() : error);
          }
        },
        async cancel(reason) {
          try {
            await reader.cancel(reason);
          } finally {
            await close();
            reader.releaseLock();
          }
        },
      });
      const result = new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers],
      });
      Object.defineProperty(result, "url", { value: response.url });
      return result;
    } catch (error) {
      await close();
      throw isProxyAuthenticationFailure(error)
        ? new ProxyAuthenticationError()
        : isProxyUnavailable(error)
          ? new ProxyUnavailableError()
          : error;
    }
  };
  return {
    fetch: networkFetch,
    async stop() {
      lifetime.abort();
      if (route) retire(route.agent, false);
      route = undefined;
      await Promise.all([...closing]);
      await Promise.all([...completions]);
      if (cleanupFailed) throw new Error("Network cleanup failed");
    },
  };
}
