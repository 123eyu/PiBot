import { randomBytes } from "node:crypto";
import type { ResumableDirectWire, ResumableRelayWire, SocketLike } from "@pibot/link";
import {
  CAP_SESSION_RESUME,
  type DirectDiagnosticSink,
  destroyEndpoint,
  dhPublic,
  encryptedPort,
  endpointKeys,
  establishDirectNoise,
  establishNoise,
  negotiateDirect,
  PHONE_LINK_CAPABILITIES,
  ResumablePathSession,
  type RtcPeerFactory,
  unbase64,
} from "@pibot/link";
import { LAN_PROLOGUE, lanPathSession, signalingWire } from "@pibot/link/lan";
import { lanSocket } from "@pibot/link/lan-socket";
import type { Port } from "@pibot/protocol-base";
import { desktopNetworkHint } from "../link/network-hint.ts";
import type { LinkSession, RemoteLinkPort } from "../link/port.ts";

export type LanConnect = Parameters<RemoteLinkPort["connect"]>[0];
export async function acceptLanSession(
  socket: SocketLike,
  input: LanConnect,
  createPeer: RtcPeerFactory,
  signal: AbortSignal,
  onDirectDiagnostic?: DirectDiagnosticSink,
  openRelay?: (signal: AbortSignal, period?: number) => Promise<ResumableRelayWire>,
): Promise<LinkSession> {
  const wire = lanSocket(socket, signal);
  const seed = unbase64(input.identity.privateKey, 32);
  const keys = endpointKeys(seed);
  seed.fill(0);
  try {
    const channel = await establishNoise(wire.transport, {
      role: "responder",
      staticSecret: keys.dhSecret,
      remoteStatic: dhPublic(unbase64(input.publicKey, 32)),
      random: randomBytes,
      prologue: LAN_PROLOGUE,
      capabilities: openRelay ? PHONE_LINK_CAPABILITIES : 0,
      signal,
      timeoutMs: 5000,
    });
    const port = encryptedPort(channel, wire.transport, { signal });
    if ((channel.capabilities & CAP_SESSION_RESUME) !== 0 && openRelay) {
      let ice: string | undefined;
      const data = await negotiateDirect({
        failureHint: desktopNetworkHint,
        port,
        createPeer,
        role: "responder",
        signal,
        onDiagnostic: (event) => {
          if ((event.event === "ice" || event.event === "connection") && event.state !== "closed")
            ice =
              event.state === "failed" || event.state === "disconnected" ? event.state : undefined;
          onDirectDiagnostic?.(event);
        },
      });
      const directNoise = await establishDirectNoise(data, {
        role: "responder",
        staticSecret: keys.dhSecret,
        remoteStatic: dhPublic(unbase64(input.publicKey, 32)),
        random: randomBytes,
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
      const resumable = new ResumablePathSession({
        role: "responder",
        channel: directNoise.channel,
        initialDirect,
        random: randomBytes,
        signal,
        openRelay,
        onDiagnostic: onDirectDiagnostic,
        ...(input.onEvent ? { onEvent: input.onEvent } : {}),
        async direct(signalingPort: Port, active: AbortSignal): Promise<ResumableDirectWire> {
          let nextIce: string | undefined;
          const nextData = await negotiateDirect({
            failureHint: desktopNetworkHint,
            stunEnabled: input.stunUrl !== undefined,
            onDiagnostic: (event) => {
              if (
                (event.event === "ice" || event.event === "connection") &&
                event.state !== "closed"
              )
                nextIce =
                  event.state === "failed" || event.state === "disconnected"
                    ? event.state
                    : undefined;
              onDirectDiagnostic?.(event);
            },
            port: signalingPort,
            createPeer: (opts) => createPeer({ ...opts, stunUrl: input.stunUrl }),
            role: "responder",
            signal: active,
          });
          const nextSeed = unbase64(input.identity.privateKey, 32);
          const nextIdentity = endpointKeys(nextSeed);
          nextSeed.fill(0);
          try {
            const nextNoise = await establishDirectNoise(nextData, {
              role: "responder",
              staticSecret: nextIdentity.dhSecret,
              remoteStatic: dhPublic(unbase64(input.publicKey, 32)),
              random: randomBytes,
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
      return {
        port: resumable.port,
        signal: resumable.closed,
        keepalive: true,
        probe: (timeoutMs) => resumable.probe(timeoutMs),
        recover: (reason) => resumable.recover(reason),
        endReason: () => resumable.endReason(),
        currentPath: () => {
          const state = resumable.pathState();
          return {
            port: resumable.port,
            path: state.path,
            ...(state.kind ? { kind: state.kind } : {}),
            closed: resumable.closed,
          };
        },
        onDirectFailure: (fn) => resumable.onDirectFailure(fn),
        latency: () => resumable.latency(),
        onLatency: (fn) => resumable.onLatency(fn),
        onPresence(fn) {
          fn(!resumable.closed.aborted);
          const stop = () => fn(false);
          resumable.closed.addEventListener("abort", stop, { once: true });
          return () => resumable.closed.removeEventListener("abort", stop);
        },
        close: (reason) => resumable.close(reason),
      };
    }
    const session = await lanPathSession({
      onDiagnostic: onDirectDiagnostic,
      ...(input.onEvent ? { onEvent: input.onEvent } : {}),
      relay: signalingWire({
        port,
        closed: wire.transport.closed,
        probe: wire.probe,
        close: async () => {
          port.dispose?.();
          await wire.close();
        },
      }),
      signal,
      role: "responder",
      reconnect: async () => {
        throw new Error("lan_signaling_closed");
      },
      async direct(port, active) {
        const data = await negotiateDirect({
          failureHint: desktopNetworkHint,
          port,
          createPeer,
          role: "responder",
          signal: active,
          onDiagnostic: onDirectDiagnostic,
        });
        const seed = unbase64(input.identity.privateKey, 32);
        const identity = endpointKeys(seed);
        seed.fill(0);
        try {
          const { channel, transport } = await establishDirectNoise(data, {
            role: "responder",
            staticSecret: identity.dhSecret,
            remoteStatic: dhPublic(unbase64(input.publicKey, 32)),
            random: randomBytes,
            signal: active,
          });
          const encrypted = encryptedPort(channel, transport, { signal: active });
          return {
            port: encrypted,
            closed: transport.closed,
            close: async () => {
              encrypted.dispose?.();
            },
          };
        } finally {
          destroyEndpoint(identity);
        }
      },
    });
    return {
      get port() {
        return session.current().port;
      },
      signal: session.closed,
      keepalive: true,
      probe: (timeoutMs) => session.probe(timeoutMs),
      recover: (reason) => session.recover(reason),
      endReason: () => session.endReason(),
      currentPath: () => session.current(),
      onPath: (fn) => session.onChange(fn),
      onDirectFailure: (fn) => session.onDirectFailure(fn),
      latency: () => session.latency(),
      onLatency: (fn) => session.onLatency(fn),
      onPresence(fn) {
        fn(!session.closed.aborted);
        const stop = () => fn(false);
        session.closed.addEventListener("abort", stop, { once: true });
        return () => session.closed.removeEventListener("abort", stop);
      },
      close: (reason) => session.close(reason),
    };
  } catch (error) {
    await wire.close();
    throw error;
  } finally {
    destroyEndpoint(keys);
  }
}
