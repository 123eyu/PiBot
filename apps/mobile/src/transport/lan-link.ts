import {
  base64url,
  CAP_SESSION_RESUME,
  destroyEndpoint,
  dhPublic,
  encryptedPort,
  endpointKeys,
  establishDirectNoise,
  establishNoise,
  type LinkWire,
  negotiateDirect,
  type PathEvent,
  PHONE_LINK_CAPABILITIES,
  type RandomBytes,
  type ResumableDirectWire,
  ResumablePathSession,
  type ResumableRelayWire,
  type RtcPeerFactory,
  type SocketConstructor,
  type SocketEvent,
  unbase64,
} from "@pibot/link";
import {
  isLanAddress,
  LAN_PROLOGUE,
  lanPathSession,
  lanToken,
  signalingWire,
} from "@pibot/link/lan";
import { lanSocket } from "@pibot/link/lan-socket";
import { z } from "zod";
import { type Credential, sanitizeLanAddresses } from "./credential.ts";
import { reportDirectDiagnostic, reportPathEvent } from "./diagnostics.ts";
import type { LinkConnection } from "./link-port.ts";
import { mobileNetworkHint } from "./network-hint.ts";
import { portConnection } from "./port-connection.ts";
import { reportSocketRetired, retireSocket } from "./retire-socket.ts";

export type LanDiscover = (
  signal: AbortSignal,
  resolved: (value: unknown) => void,
) => Promise<() => void>;
const Service = z.object({
  name: z.string().regex(/^[0-9a-f]{32}$/),
  port: z.number().int().min(1).max(65535),
  addresses: z.array(z.string().max(64)).max(16),
  txt: z.object({ v: z.literal("1") }),
});
interface Options {
  WebSocket: SocketConstructor;
  random: RandomBytes;
  createRtcPeer: RtcPeerFactory;
  discover: LanDiscover;
  discoverEnabled?: boolean;
  /** T4: a relay session's TCP upgrade must remain the selected LAN transport. */
  allowDirect?: boolean;
  /** Opens a warm-standby relay wire when a resumable LAN-first session is established. */
  openRelay?: (signal: AbortSignal, period?: number) => Promise<ResumableRelayWire>;
}
async function openSocket(Socket: SocketConstructor, url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const socket = new Socket(url);
  const wire = lanSocket(socket, signal, (reason) => {
    // A socket that never opened is retired at once and is not worth a warning.
    if (reason === "close_timeout") reportSocketRetired("lan", reason);
    retireSocket(socket, "lan");
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const stop = () => {
        cleanup();
        reject(new Error("lan_socket_closed"));
      };
      const open = (_: SocketEvent) => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        socket.removeEventListener("open", open);
        wire.transport.closed.removeEventListener("abort", stop);
      };
      socket.addEventListener("open", open);
      wire.transport.closed.addEventListener("abort", stop, { once: true });
      if (wire.transport.closed.aborted) stop();
    });
    return wire;
  } catch (error) {
    await wire.close();
    throw error;
  }
}

async function connectAddress(
  options: Options,
  credential: Credential,
  url: string,
  signal: AbortSignal,
): Promise<LinkConnection> {
  const wire = await openSocket(options.WebSocket, url, signal);
  const seed = unbase64(credential.seed, 32);
  const keys = endpointKeys(seed);
  seed.fill(0);
  try {
    const channel = await establishNoise(wire.transport, {
      role: "initiator",
      staticSecret: keys.dhSecret,
      remoteStatic: dhPublic(unbase64(credential.publicKey, 32)),
      random: options.random,
      prologue: LAN_PROLOGUE,
      capabilities:
        options.openRelay && options.allowDirect !== false ? PHONE_LINK_CAPABILITIES : 0,
      signal,
      timeoutMs: 5000,
    });
    const port = encryptedPort(channel, wire.transport, { signal });
    if ((channel.capabilities & CAP_SESSION_RESUME) !== 0 && options.openRelay) {
      let ice: string | undefined;
      const hint = await mobileNetworkHint(signal);
      const data = await negotiateDirect({
        failureHint: () => hint,
        onDiagnostic: (event) => {
          if ((event.event === "ice" || event.event === "connection") && event.state !== "closed")
            ice =
              event.state === "failed" || event.state === "disconnected" ? event.state : undefined;
          reportDirectDiagnostic(event);
        },
        port,
        createPeer: options.createRtcPeer,
        role: "initiator",
        signal,
      });
      const directNoise = await establishDirectNoise(data, {
        role: "initiator",
        staticSecret: keys.dhSecret,
        remoteStatic: dhPublic(unbase64(credential.publicKey, 32)),
        random: options.random,
        capabilities: PHONE_LINK_CAPABILITIES,
        signal,
      });
      port.dispose?.();
      await wire.close().catch(() => {});
      const initialDirect: ResumableDirectWire = {
        transport: directNoise.transport,
        channel: directNoise.channel,
        pathKind: "lan",
        ...(directNoise.pathIpv6 ? { pathIpv6: true as const } : {}),
        ...(directNoise.pathStats ? { stats: directNoise.pathStats } : {}),
        ...(directNoise.ice ? { ice: directNoise.ice } : {}),
        async close() {
          directNoise.channel.dispose();
          directNoise.transport.close();
        },
        reason: () =>
          ice === "failed"
            ? "direct_ice_failed"
            : ice === "disconnected"
              ? "direct_ice_disconnected"
              : "direct_channel_closed",
      };
      let stunUrl: string | undefined;
      const linkEvents = new Set<(event: PathEvent) => void>();
      const openRelay = options.openRelay;
      const resumable = new ResumablePathSession({
        role: "initiator",
        channel: directNoise.channel,
        initialDirect,
        random: options.random,
        signal,
        openRelay,
        onDiagnostic: reportDirectDiagnostic,
        onEvent: (event) => {
          reportPathEvent(event);
          for (const listener of [...linkEvents]) {
            try {
              listener(event);
            } catch {
              /* Observers never interrupt transport lifecycle. */
            }
          }
        },
        async direct(signalingPort, active): Promise<ResumableDirectWire> {
          let nextIce: string | undefined;
          const nextHint = await mobileNetworkHint(active);
          const nextData = await negotiateDirect({
            failureHint: () => nextHint,
            stunEnabled: stunUrl !== undefined,
            onDiagnostic: (event) => {
              if (
                (event.event === "ice" || event.event === "connection") &&
                event.state !== "closed"
              )
                nextIce =
                  event.state === "failed" || event.state === "disconnected"
                    ? event.state
                    : undefined;
              reportDirectDiagnostic(event);
            },
            port: signalingPort,
            createPeer: (rtc) => options.createRtcPeer({ ...rtc, stunUrl }),
            role: "initiator",
            signal: active,
          });
          const nextSeed = unbase64(credential.seed, 32);
          const nextIdentity = endpointKeys(nextSeed);
          nextSeed.fill(0);
          try {
            const nextNoise = await establishDirectNoise(nextData, {
              role: "initiator",
              staticSecret: nextIdentity.dhSecret,
              remoteStatic: dhPublic(unbase64(credential.publicKey, 32)),
              random: options.random,
              capabilities: PHONE_LINK_CAPABILITIES,
              signal: active,
            });
            return {
              transport: nextNoise.transport,
              channel: nextNoise.channel,
              pathKind: nextNoise.pathKind,
              ...(nextNoise.pathIpv6 ? { pathIpv6: true as const } : {}),
              ...(nextNoise.pathStats ? { stats: nextNoise.pathStats } : {}),
              ...(nextNoise.ice ? { ice: nextNoise.ice } : {}),
              async close() {
                nextNoise.channel.dispose();
                nextNoise.transport.close();
              },
              reason: () =>
                nextIce === "failed"
                  ? "direct_ice_failed"
                  : nextIce === "disconnected"
                    ? "direct_ice_disconnected"
                    : "direct_channel_closed",
            };
          } finally {
            destroyEndpoint(nextIdentity);
          }
        },
      });
      const epoch = `link:${base64url(options.random(16))}`;
      const base = portConnection({
        port: resumable.port,
        path: "direct",
        pathKind: "lan",
        closed: resumable.closed,
        epoch,
        onDirectSettings: (settings) => {
          stunUrl = settings.mode === "stun" ? settings.stunUrl : undefined;
        },
        close: (reason) => resumable.close(reason),
      });
      return {
        ...base,
        path: "lan",
        lanAddress: url,
        onClose(fn) {
          const abort = () => fn();
          resumable.closed.addEventListener("abort", abort, { once: true });
          if (resumable.closed.aborted) abort();
          return () => resumable.closed.removeEventListener("abort", abort);
        },
        onPathState: (fn) =>
          resumable.onPathState((state) =>
            fn({
              path: state.path === "direct" && state.kind === "lan" ? "lan" : state.path,
              ...(state.path === "direct" && (state.kind === "lan" || state.kind === "punched")
                ? { pathKind: state.kind }
                : {}),
              suspended: state.suspended,
            }),
          ),
        onLinkEvent: (fn) => {
          linkEvents.add(fn);
          return () => linkEvents.delete(fn);
        },
        onDirectFailure: (fn) => resumable.onDirectFailure(fn),
        latency: () => resumable.latency(),
        onLatency: (fn) => resumable.onLatency(fn),
        networkChanged: () => resumable.networkChanged(),
        suspend: (reason) => resumable.suspend(reason),
        resumeFromSuspend: () => resumable.resumeFromSuspend(),
        isResumable: () => !resumable.closed.aborted && resumable.session.isResumable(),
        pulse: () => resumable.pulse(),
        setExternalClock: (active: boolean) => resumable.setExternalClock(active),
        probe: (timeoutMs) => resumable.probe(timeoutMs),
        endReason: () => resumable.endReason(),
      };
    }
    const session = await lanPathSession({
      onDiagnostic: reportDirectDiagnostic,
      onEvent: reportPathEvent,
      relay: signalingWire({
        port,
        closed: wire.transport.closed,
        close: async () => {
          port.dispose?.();
          await wire.close();
        },
      }),
      role: "initiator",
      signal,
      reconnect: async () => {
        throw new Error("lan_signaling_closed");
      },
      ...(options.allowDirect === false
        ? {}
        : {
            async direct(
              port: import("@pibot/protocol-base").Port,
              active: AbortSignal,
            ): Promise<LinkWire> {
              const hint = await mobileNetworkHint(active);
              const data = await negotiateDirect({
                failureHint: () => hint,
                onDiagnostic: reportDirectDiagnostic,
                port,
                createPeer: options.createRtcPeer,
                role: "initiator",
                signal: active,
              });
              const seed = unbase64(credential.seed, 32);
              const identity = endpointKeys(seed);
              seed.fill(0);
              try {
                const { channel, transport } = await establishDirectNoise(data, {
                  role: "initiator",
                  staticSecret: identity.dhSecret,
                  remoteStatic: dhPublic(unbase64(credential.publicKey, 32)),
                  random: options.random,
                  signal: active,
                });
                const encrypted = encryptedPort(channel, transport, { signal: active });
                return {
                  port: encrypted,
                  closed: transport.closed,
                  pathKind: data.pathKind,
                  close: async () => {
                    encrypted.dispose?.();
                  },
                };
              } finally {
                destroyEndpoint(identity);
              }
            },
          }),
    });
    const epoch = `link:${base64url(options.random(16))}`;
    const snapshot = () => {
      const path = session.current();
      return portConnection({
        port: path.port,
        path: path.path,
        ...(path.kind ? { pathKind: path.kind } : {}),
        closed: path.closed,
        epoch,
        onKeepalive: () => session.enableKeepalive(),
        close: (reason) => session.close(reason),
      });
    };
    return {
      ...snapshot(),
      lanAddress: url,
      onClose(fn) {
        const abort = () => fn();
        session.closed.addEventListener("abort", abort, { once: true });
        if (session.closed.aborted) abort();
        return () => session.closed.removeEventListener("abort", abort);
      },
      onPath: (fn) => session.onChange(() => fn(snapshot())),
      latency: () => session.latency(),
      onLatency: (fn) => session.onLatency(fn),
      networkChanged: () => session.networkChanged(),
      pulse: () => session.pulse(),
      setExternalClock: (active: boolean) => session.setExternalClock(active),
      probe: (timeoutMs) => session.probe(timeoutMs),
      endReason: () => session.endReason(),
    };
  } catch (error) {
    await wire.close();
    throw error;
  } finally {
    destroyEndpoint(keys);
  }
}

export async function connectLan(
  options: Options,
  credential: Credential,
  signal: AbortSignal,
  timeoutMs = 25_000,
  preferred: readonly string[] = [],
): Promise<LinkConnection> {
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  const deadline = setTimeout(() => lifetime.abort(), timeoutMs);
  const attempts = new Set<Promise<void>>();
  const queue: { url: string; controller: AbortController }[] = [];
  const controllers = new Set<AbortController>();
  const seen = new Set<string>();
  const key = unbase64(credential.roomKey, 32);
  let selected: LinkConnection | undefined;
  let stop: (() => void) | undefined;
  let finish: (value: LinkConnection) => void;
  let fail: (error: Error) => void;
  let failExhausted: (error: Error) => void;
  const ready = new Promise<LinkConnection>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  void ready.catch(() => {});
  const exhausted = new Promise<LinkConnection>((_, reject) => {
    failExhausted = reject;
  });
  void exhausted.catch(() => {});
  const abort = () => fail(new Error("lan_discovery_cancelled"));
  active.addEventListener("abort", abort, { once: true });
  const pump = () => {
    while (!selected && !active.aborted && attempts.size < 2 && queue.length) {
      const item = queue.shift();
      if (!item) break;
      let timer: ReturnType<typeof setTimeout>;
      const task = (async () => {
        // The attempt deadline ends after commit, never becoming a direct session's lifetime.
        timer = setTimeout(() => item.controller.abort(), 15_000);
        try {
          const value = await connectAddress(
            options,
            credential,
            item.url,
            AbortSignal.any([active, item.controller.signal]),
          );
          if (selected || active.aborted) {
            await value.close();
            return;
          }
          selected = value;
          for (const c of controllers) if (c !== item.controller) c.abort();
          finish(value);
        } catch (error) {
          if (error instanceof Error && error.message === "drain_unconfirmed") fail(error);
        } finally {
          clearTimeout(timer);
        }
      })();
      attempts.add(task);
      void task
        .finally(() => {
          attempts.delete(task);
          pump();
          if (!selected && queue.length === 0 && attempts.size === 0)
            failExhausted(new Error("lan_unavailable"));
        })
        .catch(() => fail(new Error("drain_unconfirmed")));
    }
  };
  try {
    for (const url of sanitizeLanAddresses(preferred)) {
      const controller = new AbortController();
      controllers.add(controller);
      queue.push({ url, controller });
    }
    pump();
    // A remembered-only attempt has a finite owner: once every address has failed,
    // do not leave firstConnection waiting on a discovery promise that was never real.
    if (options.discoverEnabled === false) {
      const connection = await Promise.race([ready, exhausted]);
      await Promise.all([...attempts]);
      return connection;
    }
    if (selected) {
      const connection = await ready;
      return connection;
    }
    stop = await options.discover(active, (raw) => {
      if (active.aborted || selected || seen.size >= 32) return;
      const parsed = Service.safeParse(raw);
      if (!parsed.success) return;
      const service = parsed.data;
      for (const address of service.addresses.filter(isLanAddress)) {
        const url = `ws://${address}:${service.port}/link/${lanToken(key, service.name)}`;
        if (seen.has(url) || seen.size >= 32) continue;
        seen.add(url);
        const controller = new AbortController();
        controllers.add(controller);
        queue.push({ url, controller });
      }
      pump();
    });
    if (active.aborted) abort();
    const connection = await ready;
    stop();
    stop = undefined;
    await Promise.all([...attempts]);
    active.throwIfAborted();
    return connection;
  } catch (error) {
    lifetime.abort();
    await Promise.allSettled([...attempts]);
    await selected?.close();
    throw error;
  } finally {
    clearTimeout(deadline);
    stop?.();
    active.removeEventListener("abort", abort);
    key.fill(0);
  }
}
