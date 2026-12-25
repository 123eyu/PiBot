import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import { type ExtensionEvents, ExtensionHost } from "./extension-host.ts";

const MAX_LINE = 2 * 1024 * 1024;
const ENDPOINT_FILE = "browser-extension.json";
/** Where the native host finds us: written next to the owner's socket, readable by this user only. */
export const ExtensionEndpointSchema = z.strictObject({
  endpoint: z.string().min(1).max(512),
  token: z.string().regex(/^[a-f0-9]{64}$/),
});

/**
 * The background end of the user's browser. The browser starts our native host, which
 * connects here (a Unix socket inside the data folder's 0700 runtime directory; loopback TCP on
 * Windows) and must present the token from the endpoint file first. Every connected browser stays
 * connected: with ego lite and Chrome both open, Bots use the one `preferred` names (the default
 * browser), and otherwise the newest. Once Bots work in a browser they stay there: a reconnect of
 * another browser, or this one's own service-worker restart, must not move the next step to a
 * different browser whose tabs, logins and tab names are not the ones the Bot is using.
 */
const PIN_GRACE_MS = 20_000;
const PIN_IDLE_MS = 10 * 60_000;

export async function startExtensionServer(options: {
  dataDir: string;
  logger: { info(message: string): void; warn(message: string): void };
  onChange(): void;
  events: ExtensionEvents;
  /** A connection closed: whatever it held (a takeover) ends with it. */
  onClosed?(host: ExtensionHost): void;
  /** The browser to use when several are connected, by the id `ExtensionHost.id` reports. */
  preferred?(): string | undefined;
}) {
  const runtime = join(await realpath(options.dataDir), "background-runtime");
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("hex");
  const windows = process.platform === "win32";
  const socketPath = join(runtime, "browser.sock");
  if (!windows) await rm(socketPath, { force: true });
  // Insertion order is connection order: the last live one is the newest.
  const connections = new Map<Socket, ExtensionHost>();
  // The browser Bots work in, and since when it has been away (0 = connected). An extension comes
  // back about two seconds after a drop; past the grace the browser is treated as gone.
  // Pinned by Bot actions only (`used`), so a status read never picks the browser; ten idle
  // minutes release it and the default browser is chosen again.
  let pinned: string | undefined;
  let pinnedAwaySince = 0;
  let usedAt = 0;
  const liveHosts = () => [...connections.values()].filter((host) => host.connected);
  const pinnedAway = () =>
    !!pinned && !!pinnedAwaySince && Date.now() - pinnedAwaySince < PIN_GRACE_MS;
  const log = (event: string, extra: Record<string, unknown> = {}) =>
    options.logger.info(JSON.stringify({ module: "browser-extension", event, ...extra }));

  const server: Server = createServer((socket) => {
    let authed = false;
    let buffer = "";
    let host: ExtensionHost | undefined;
    const send = (message: unknown) =>
      new Promise<void>((resolve, reject) =>
        socket.write(`${JSON.stringify(message)}\n`, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    const authTimer = setTimeout(() => socket.destroy(), 5_000);
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_LINE) {
        log("frame_too_large");
        socket.destroy();
        return;
      }
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line) as Record<string, unknown>;
        } catch {
          socket.destroy();
          return;
        }
        if (!authed) {
          // Nothing is read before the token: a process that merely opened the endpoint can do
          // nothing (Windows loopback is reachable by any local process).
          const given = Buffer.from(String(message.auth ?? ""));
          const expected = Buffer.from(token);
          if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
            log("auth_refused");
            socket.destroy();
            return;
          }
          authed = true;
          clearTimeout(authTimer);
          const app = typeof message.app === "string" ? message.app.slice(0, 200) : undefined;
          host = new ExtensionHost(send, options.events, app);
          connections.set(socket, host);
          continue;
        }
        try {
          if (message.event === "hello") {
            host?.hello(message.payload);
            log("connected", { browser: host?.id ?? "unknown", open: connections.size });
            options.onChange();
          } else if (message.event === "app") {
            // From our own native host, which looked up who started it.
            if (typeof message.app === "string") host?.startedBy(message.app.slice(0, 200));
            options.onChange();
          } else if (message.event === "stop") host?.stop(message.payload);
          else if (message.event === "takeover") host?.takeover(message.payload);
          else if (typeof message.id === "string") host?.response(message);
        } catch {
          // A malformed frame from the extension fails only itself; the bridge stays up.
          log("frame_invalid");
        }
      }
    });
    const closed = () => {
      clearTimeout(authTimer);
      const id = host?.id;
      host?.close();
      if (host) options.onClosed?.(host);
      if (connections.delete(socket)) {
        if (id && id === pinned && !liveHosts().some((other) => other.id === id))
          pinnedAwaySince = Date.now();
        log("disconnected", { open: connections.size });
        options.onChange();
      }
    };
    socket.on("close", closed);
    socket.on("error", () => socket.destroy());
  });

  const endpoint = await new Promise<string>((resolve, reject) => {
    server.once("error", reject);
    if (windows)
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve(typeof address === "object" && address ? `tcp:127.0.0.1:${address.port}` : "");
      });
    else server.listen(socketPath, () => resolve(socketPath));
  });
  if (!windows) await chmod(socketPath, 0o600);
  const file = join(runtime, ENDPOINT_FILE);
  await writeFile(file, JSON.stringify({ endpoint, token }), { mode: 0o600 });
  return {
    /** The live extension, if one said hello. */
    get host() {
      const live = liveHosts();
      if (pinned && Date.now() - usedAt > PIN_IDLE_MS) {
        pinned = undefined;
        pinnedAwaySince = 0;
      }
      if (pinned) {
        const same = live.findLast((host) => host.id === pinned);
        if (same) {
          pinnedAwaySince = 0;
          return same;
        }
        // Reconnecting: no browser for now (callers wait) rather than another browser.
        if (pinnedAway()) return undefined;
        pinned = undefined;
        pinnedAwaySince = 0;
      }
      const preferred = live.length > 1 ? options.preferred?.() : undefined;
      return (preferred && live.findLast((host) => host.id === preferred)) || live.at(-1);
    },
    /**
     * The live extension of this very browser, whichever one Bots work in now. One that only
     * says "chrome" may run in any Chromium browser, so it is found under no name.
     */
    find: (browser: string) =>
      liveHosts().findLast(({ identity }) => identity?.exact && identity.browser === browser),
    /** A Bot acted through this browser: keep its next steps there. */
    used(host: ExtensionHost) {
      if (!host.id) return;
      if (pinned !== host.id) pinnedAwaySince = 0;
      pinned = host.id;
      usedAt = Date.now();
    },
    /** Resolves when the browser Bots work in is back, or its grace has run out. */
    async reconnected(signal?: AbortSignal) {
      while (pinnedAway() && !liveHosts().some((host) => host.id === pinned)) {
        signal?.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    },
    /**
     * Ends the connection Bots use now. Its native host exits with it, the extension sees the
     * disconnect and connects again by itself: the way out of a connection that answers nothing.
     */
    drop() {
      const current = this.host;
      for (const [socket, host] of connections)
        if (host === current) {
          log("dropped", { browser: host.id ?? "unknown" });
          host.close();
          socket.destroy();
        }
    },
    async close() {
      for (const [socket, host] of connections) {
        host.close();
        socket.destroy();
      }
      connections.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(file, { force: true });
      if (!windows) await rm(socketPath, { force: true });
    },
  };
}

export const extensionEndpointFile = (runtime: string) => join(runtime, ENDPOINT_FILE);
