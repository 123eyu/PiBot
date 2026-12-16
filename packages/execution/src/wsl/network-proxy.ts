import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
} from "node:http";
import { type AddressInfo, createServer as createTcpServer, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import type { IsolationStartFacts, IsolationStartReason } from "../core/types.ts";
import { dialTarget } from "../sandbox/network-dial.ts";
import {
  checkedTarget,
  listedTarget,
  targetAllowed,
  targetUrl,
} from "../sandbox/network-target.ts";
import type { NetworkProxy } from "../web/network-proxy.ts";
import {
  guestCommand,
  WSL_START_TIMEOUT_MS,
  type WslHost,
  type WslRegistration,
  wslHostCode,
} from "./host.ts";
import type { WslProcessResult } from "./process.ts";

export interface WslNetworkProxyOptions {
  listenHost: string;
  allowAll: boolean;
  allowedDomains: readonly string[];
  privateNetworkHosts?: readonly string[];
  silentDenyDomains?: readonly string[];
  parentProxy?: NetworkProxy;
}

export interface WslNetworkProxy {
  host: string;
  port: number;
  user: string;
  password: string;
  violations(): string[];
  telemetryDenied(): boolean;
  close(): Promise<void>;
}

/**
 * Per-command authenticated HTTP/CONNECT proxy on the Windows host for WSL2 `bwrap --unshare-net`
 * commands. Enforces the exact same domain allowlist, silent telemetry deny, private-address
 * blocking, DNS-rebinding pinning, and upstream proxy rules as the SRT sandbox proxy.
 */
export async function createWslNetworkProxy(
  options: WslNetworkProxyOptions,
): Promise<WslNetworkProxy> {
  const allowed = [...options.allowedDomains];
  const privateHosts = [...(options.privateNetworkHosts ?? [])];
  const silentDenySet = new Set(
    (options.silentDenyDomains ?? []).map((host) => host.trim().toLowerCase().replace(/\.$/, "")),
  );
  const isSilentDeny = (host: string) => {
    const clean = host
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
    return silentDenySet.has(clean) || /^o\d+\.ingest(?:\.[a-z0-9-]+)?\.sentry\.io$/u.test(clean);
  };

  const user = "pibot";
  const password = randomBytes(32).toString("hex");
  const authorization = Buffer.from(
    `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
  );
  const lifetime = new AbortController();
  const sockets = new Set<Socket>();
  const active = new Set<Promise<void>>();
  const violationSet = new Set<string>();
  let sawTelemetryDeny = false;

  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("error", () => {
      /* Socket owner handles errors; never leak unhandled socket exceptions. */
    });
    socket.once("close", () => sockets.delete(socket));
  };

  const authenticated = (req: IncomingMessage) => {
    const value = Buffer.from(req.headers["proxy-authorization"] ?? "");
    return value.length === authorization.length && timingSafeEqual(value, authorization);
  };

  const dial = async (value: string, tunnel: boolean, signal: AbortSignal) => {
    const target = targetUrl(value, tunnel);
    const { url, host, port } = target;
    if (isSilentDeny(host)) {
      sawTelemetryDeny = true;
      throw new Error("telemetry_denied");
    }
    if (!targetAllowed(host, port, privateHosts)) {
      violationSet.add(`deny ${host}:${port}`);
      throw new Error("private_address");
    }
    if (!options.allowAll && !listedTarget(host, port, allowed)) {
      violationSet.add(`deny ${host}:${port}`);
      throw new Error("domain_not_allowed");
    }
    const upstream = options.parentProxy?.url || undefined;
    const address = await checkedTarget(
      host,
      port,
      privateHosts,
      !!upstream && listedTarget(host, port, privateHosts),
      signal,
    );
    signal.throwIfAborted();
    return {
      url,
      socket: await dialTarget({
        host: address,
        address,
        port,
        upstream,
        signal,
        track,
      }),
    };
  };

  const run = (work: () => Promise<void>, fail: () => void) => {
    if (lifetime.signal.aborted || active.size >= 64 || sockets.size >= 256) return fail();
    const pending = work()
      .catch(fail)
      .finally(() => active.delete(pending));
    active.add(pending);
  };

  const server = createServer((req, res) => {
    if (!authenticated(req)) {
      res.writeHead(407).end();
      return;
    }
    run(
      async () => {
        const cancelled = new AbortController();
        const setup = new AbortController();
        const started = performance.now();
        let timer = setTimeout(() => setup.abort(), 20_000);
        let receivedHeaders = false;
        const abort = () => cancelled.abort();
        res.once("close", abort);
        const signal = AbortSignal.any([lifetime.signal, cancelled.signal, setup.signal]);
        let socket: Socket | undefined;
        try {
          const target = await dial(req.url ?? "", false, signal);
          socket = target.socket;
          clearTimeout(timer);
          const headerBudget = Math.max(0, 20_000 - (performance.now() - started));
          const headers: IncomingHttpHeaders = { ...req.headers, host: target.url.host };
          delete headers["proxy-authorization"];
          delete headers["proxy-connection"];
          delete headers.upgrade;
          headers.connection = "close";
          await new Promise<void>((resolve, reject) => {
            const request = httpRequest(
              {
                method: req.method,
                path: target.url.pathname + target.url.search,
                headers,
                createConnection: () => target.socket,
                signal,
              },
              (response) => {
                receivedHeaders = true;
                clearTimeout(timer);
                res.writeHead(response.statusCode ?? 502, response.headers);
                response.on("error", reject);
                response.once("end", resolve);
                response.pipe(res);
              },
            );
            request.once("finish", () => {
              if (!receivedHeaders) timer = setTimeout(() => setup.abort(), headerBudget);
            });
            request.once("error", reject);
            req.once("error", () => request.destroy(new Error("request_failed")));
            req.pipe(request);
            target.socket.resume();
          });
        } finally {
          clearTimeout(timer);
          res.off("close", abort);
          socket?.destroy();
        }
      },
      () => {
        if (res.headersSent) res.destroy();
        else res.writeHead(403).end("sandbox_network_denied");
      },
    );
  });

  server.on("connect", (req, client, head) => {
    if (!authenticated(req)) {
      client.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
      return;
    }
    run(
      async () => {
        const cancelled = new AbortController();
        const abort = () => cancelled.abort();
        client.once("close", abort);
        const signal = AbortSignal.any([
          lifetime.signal,
          cancelled.signal,
          AbortSignal.timeout(20_000),
        ]);
        try {
          const { socket } = await dial(req.url ?? "", true, signal);
          if (client.destroyed || lifetime.signal.aborted) {
            socket.destroy();
            return;
          }
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length) socket.write(head);
          client.once("close", () => socket.destroy());
          socket.once("close", () => client.destroy());
          socket.pipe(client);
          client.pipe(socket);
          socket.resume();
        } finally {
          client.off("close", abort);
        }
      },
      () => client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\nsandbox_network_denied"),
    );
  });

  server.on("connection", (socket) => {
    if (sockets.size >= 256 || lifetime.signal.aborted) {
      socket.destroy();
      return;
    }
    track(socket);
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 0;
  server.on("clientError", (_error, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, options.listenHost, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const port = (server.address() as AddressInfo).port;
  return {
    host: options.listenHost,
    port,
    user,
    password,
    violations: () => [...violationSet],
    telemetryDenied: () => sawTelemetryDeny,
    async close() {
      lifetime.abort();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      await Promise.allSettled([...active]);
      await closed;
    },
  };
}

export type WslProxyTransport =
  | { available: true; mode: "direct"; host: string }
  | { available: true; mode: "hvsocket"; host: "127.0.0.1" }
  | { available: false; reason: IsolationStartReason; facts: IsolationStartFacts };

const transportCache = new Map<string, { at: number; transport: WslProxyTransport }>();
const TRANSPORT_CACHE_MS = 60_000;
/** The stdio bridge depends on no address or firewall rule, so a network change cannot break it. */
const BRIDGE_CACHE_MS = 15 * 60_000;
const HELPER_READY = "pibot-socat-ready";
const HELPER_MISSING_EXIT = 43;

function wslAdapterIpv4s(): string[] {
  const result: string[] = [];
  const interfaces = networkInterfaces();
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!/wsl/i.test(name) || !entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal && entry.address) {
        result.push(entry.address);
      }
    }
  }
  return result;
}

async function testDirectReachable(
  host: WslHost,
  registration: WslRegistration,
  listenHost: string,
  signal: AbortSignal,
): Promise<boolean> {
  const nonce = randomBytes(12).toString("hex");
  const probeServer = createTcpServer((socket) => {
    socket.on("error", () => {
      /* Ignore probe disconnects. */
    });
    socket.end(`${nonce}\n`);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      probeServer.once("error", reject);
      probeServer.listen(0, listenHost, () => {
        probeServer.off("error", reject);
        resolve();
      });
    });
    const port = (probeServer.address() as AddressInfo).port;
    const res = await guestCommand(
      host,
      registration,
      [
        "/usr/bin/timeout",
        "2",
        "/usr/bin/socat",
        "-T",
        "2",
        "-",
        `TCP:${listenHost}:${port},connect-timeout=1`,
      ],
      signal,
      { timeout: 5_000 },
    );
    return res.code === 0 && res.stdout.trim() === nonce;
  } catch {
    return false;
  } finally {
    await new Promise<void>((resolve) => probeServer.close(() => resolve()));
  }
}

/**
 * Probes whether the selected WSL2 distro can bridge `bwrap --unshare-net` traffic to Pi Bot's
 * host per-domain proxy:
 * 1. Requires `/usr/bin/socat` inside the distro (installed in Pi Bot's managed Alpine). A distro
 *    that did not answer is reported as such and never remembered: a slow start used to be cached
 *    as "socat missing", which refused every command for the next minute.
 * 2. Prefers Direct TCP to `127.0.0.1` (WSL2 mirrored mode) or the `vEthernet (WSL)` IPv4
 *    address (NAT mode when allowed by Windows Firewall).
 * 3. Falls back to the `wsl.exe` hvsocket stdio bridge when Windows Firewall blocks WSL2→host TCP.
 */
export async function probeWslProxyTransport(
  host: WslHost,
  registration: WslRegistration,
  signal: AbortSignal,
): Promise<WslProxyTransport> {
  const key = registration.id.toLowerCase();
  const cached = transportCache.get(key);
  const bridged = cached?.transport.available && cached.transport.mode === "hvsocket";
  if (cached && Date.now() - cached.at < (bridged ? BRIDGE_CACHE_MS : TRANSPORT_CACHE_MS)) {
    return cached.transport;
  }

  signal.throwIfAborted();
  const started = performance.now();
  const helper = await guestCommand(
    host,
    registration,
    [
      "/bin/sh",
      "-c",
      `/usr/bin/socat -V >/dev/null 2>&1 || exit ${HELPER_MISSING_EXIT}; printf ${HELPER_READY}`,
    ],
    signal,
    { timeout: WSL_START_TIMEOUT_MS },
  ).catch((): WslProcessResult => {
    // Only a stop is thrown; a client that could not run at all is a failed start.
    signal.throwIfAborted();
    return { code: null, stdout: "", stderr: "" };
  });
  if (helper.code !== 0 || helper.stdout.trim() !== HELPER_READY) {
    const elapsedMs = Math.round(performance.now() - started);
    const hostCode = wslHostCode(helper);
    const facts = {
      elapsedMs,
      ...(helper.code === null ? {} : { exitCode: helper.code }),
      ...(hostCode ? { hostCode } : {}),
    };
    if (helper.code === HELPER_MISSING_EXIT) {
      const transport: WslProxyTransport = {
        available: false,
        reason: "wsl_network_helper_missing",
        facts,
      };
      transportCache.set(key, { at: Date.now(), transport });
      return transport;
    }
    return {
      available: false,
      reason: helper.timedOut ? "wsl_unresponsive" : "isolation_start_failed",
      facts,
    };
  }

  // Try WSL2 mirrored loopback first, then any dedicated WSL vEthernet IPv4 interface.
  for (const candidate of ["127.0.0.1", ...wslAdapterIpv4s()]) {
    if (await testDirectReachable(host, registration, candidate, signal)) {
      const transport: WslProxyTransport = { available: true, mode: "direct", host: candidate };
      transportCache.set(key, { at: Date.now(), transport });
      return transport;
    }
    // A cancelled attempt proves nothing about the route, so it must not be remembered.
    signal.throwIfAborted();
  }

  // Direct TCP was blocked (typical default NAT + Windows Firewall). The hvsocket stdio bridge
  // uses `wsl.exe --exec /usr/bin/socat STDIO UNIX-CONNECT:...` and works without firewall rules.
  const transport: WslProxyTransport = { available: true, mode: "hvsocket", host: "127.0.0.1" };
  transportCache.set(key, { at: Date.now(), transport });
  return transport;
}
