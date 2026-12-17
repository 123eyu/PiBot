import { randomBytes } from "node:crypto";
import {
  acceptConnectionOrResume,
  acceptIdentity,
  base64url,
  CAP_SESSION_RESUME,
  connectRunnerPunch,
  createEndpoint,
  createPairingPayload,
  type DirectDiagnosticSink,
  deriveRoomKey,
  destroyEndpoint,
  dhPublic,
  encodePairing,
  encryptedPort,
  endpointKeys,
  establishDirectNoise,
  establishNoise,
  identityProof,
  negotiateDirect,
  PathSession,
  PHONE_LINK_CAPABILITIES,
  pairingLease,
  pairingPrologue,
  pairingRoom,
  type ResumableDirectWire,
  ResumablePathSession,
  type ResumableRelayWire,
  ROOM_PERIOD_MS,
  type RtcPeerFactory,
  roomTicket,
  safetyCode,
  sharedSecret,
  unbase64,
} from "@pibot/link";
import { sealPushRoute } from "@pibot/link/room";
import type { Port } from "@pibot/protocol-base";
import { z } from "zod";
import { desktopNetworkHint } from "./network-hint.ts";
import type { EndpointIdentity, RemoteLinkPort } from "./port.ts";
import { watchResumablePresence } from "./presence.ts";
import { connectPairedRunner, pairRunner } from "./runner.ts";
import { type LinkNetwork, openRoom, RoomClosedError } from "./socket.ts";

const RoomSecret = z.strictObject({ key: z.string(), publicKey: z.string(), rotation: z.string() });
const keys = (identity: EndpointIdentity) => {
  const value = endpointKeys(unbase64(identity.privateKey, 32));
  if (base64url(value.signingPublic) !== identity.publicKey) {
    destroyEndpoint(value);
    throw new Error("remote_identity_mismatch");
  }
  return value;
};
const secret = (value: string) => {
  const parsed = RoomSecret.parse(JSON.parse(value));
  return { ...parsed, bytes: unbase64(parsed.key, 32) };
};
/** Pairing metadata uses the same authenticated channel, before any business Peer exists. */
export function nextMessage(port: Port, signal: AbortSignal): Promise<unknown> {
  const pending = new Promise((resolve, reject) => {
    const abort = () => {
      off();
      signal.removeEventListener("abort", abort);
      reject(new Error("remote_exchange_cancelled"));
    };
    const off = port.onMessage((value) => {
      off();
      signal.removeEventListener("abort", abort);
      resolve(value);
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  // A send may fail before the caller awaits its reply; cancellation must still be observed.
  void pending.catch(() => {});
  return pending;
}
export function createRemoteLink(
  network: LinkNetwork & {
    officialRelayUrl?: string;
    createRtcPeer?: RtcPeerFactory;
    onDirectDiagnostic?: DirectDiagnosticSink;
  } = {},
): RemoteLinkPort {
  const revoked = new Set<string>();
  const relayLink: RemoteLinkPort = {
    kind: "link",
    officialRelayUrl: network.officialRelayUrl,
    pairRunner: (input) => pairRunner(network, input),
    async createIdentity(signal) {
      signal.throwIfAborted();
      const value = createEndpoint(randomBytes);
      try {
        return { publicKey: base64url(value.signingPublic), privateKey: base64url(value.secret) };
      } finally {
        destroyEndpoint(value);
      }
    },
    async pair(input) {
      const identity = keys(input.identity);
      const payload = createPairingPayload(
        input.relayUrl,
        identity.signingPublic,
        input.name,
        randomBytes,
      );
      payload.expiresAt = Math.min(payload.expiresAt, Date.parse(input.expiresAt));
      const encoded = encodePairing(payload);
      const lease = pairingLease(payload.psk, payload.expiresAt);
      const lifetime = new AbortController();
      const signal = AbortSignal.any([
        input.signal,
        lifetime.signal,
        AbortSignal.timeout(Math.max(1, payload.expiresAt - Date.now())),
      ]);
      let room: Awaited<ReturnType<typeof openRoom>>;
      try {
        // No lifecycle retries a pairing room: keep reopening until the pairing setup deadline.
        room = await openRoom(
          network,
          input.relayUrl,
          pairingRoom(payload),
          "desktop",
          signal,
          undefined,
          {
            retryUntilOpen: true,
          },
        );
      } catch (error) {
        lease.dispose();
        destroyEndpoint(identity);
        throw error;
      }
      const completed = (async () => {
        let port: Port | undefined;
        const connected = AbortSignal.any([signal, room.signal]);
        try {
          // The responder is installed immediately; presence alone does not authenticate a phone.
          const channel = await establishNoise(room.transport, {
            role: "responder",
            staticSecret: identity.dhSecret,
            psk: lease.claim(),
            random: randomBytes,
            prologue: pairingPrologue(payload),
            signal: connected,
            timeoutMs: Math.max(1, payload.expiresAt - Date.now()),
          });
          const exchange = AbortSignal.any([connected, AbortSignal.timeout(10_000)]);
          port = encryptedPort(channel, room.transport, { signal: connected });
          const phone = acceptIdentity(await nextMessage(port, exchange), channel);
          const rotation = randomBytes(32);
          const shared = sharedSecret(identity, phone.publicKey);
          const key = deriveRoomKey(shared, rotation);
          shared.fill(0);
          try {
            const confirmation = nextMessage(port, exchange);
            port.post({
              identity: identityProof(identity, channel, input.name),
              rotation: base64url(rotation),
            });
            const ack = z.strictObject({ paired: z.literal(true) }).parse(await confirmation);
            if (!ack.paired) throw new Error("remote_pair_unconfirmed");
            signal.throwIfAborted();
            lease.commit();
            return {
              publicKey: base64url(phone.publicKey),
              name: phone.name,
              room: base64url(rotation),
              roomSecret: JSON.stringify({
                key: base64url(key),
                rotation: base64url(rotation),
                publicKey: base64url(phone.publicKey),
              }),
              securityCode: safetyCode(identity.signingPublic, phone.publicKey),
            };
          } finally {
            key.fill(0);
            rotation.fill(0);
          }
        } finally {
          port?.dispose?.();
          lease.dispose();
          destroyEndpoint(identity);
          await room.close();
        }
      })();
      void completed.catch(() => {});
      return {
        payload: encoded,
        completed,
        async close() {
          lifetime.abort();
          await room.close();
          await completed.catch(() => {});
        },
      };
    },
    async connect(input) {
      if (revoked.has(input.room)) throw new Error("remote_device_revoked");
      if (input.kind === "runner") return connectPairedRunner(network, input);
      const identity = keys(input.identity);
      const value = secret(input.roomSecret);
      if (value.publicKey !== input.publicKey || value.rotation !== input.room) {
        destroyEndpoint(identity);
        value.bytes.fill(0);
        throw new Error("remote_room_mismatch");
      }
      const lifetime = new AbortController();
      let room: Awaited<ReturnType<typeof openRoom>> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unwatch: (() => void) | undefined;
      // The idle waiting room reached the end of its UTC day; not a failure (see below).
      let rotated = false;
      try {
        const ticket = roomTicket(value.bytes, input.period);
        room = await openRoom(
          network,
          input.relayUrl,
          ticket,
          "desktop",
          AbortSignal.any([input.signal, lifetime.signal]),
          input.onPhase,
          // Below mobile carrier NAT idle timeouts on the desktop's own uplink too.
          { heartbeatMs: 20_000 },
        );
        // Wait in the room for as long as it takes the phone to show up; only the handshake itself
        // is bounded. A 20 s wait plus growing backoff on both ends made the two sides miss
        // each other for minutes even though both were online.
        // An idle room for the current day still rolls over at UTC midnight so arriving phones
        // find the desktop in the new day's room; explicit pre-join periods rely on input.signal.
        // Checked against the wall clock at least once a minute: a timer does not count the time
        // the computer sleeps, and one long timer fired 40 ms before midnight (owner log
        // 2026-12-09), which would rejoin the old day's room.
        if (input.period === undefined) {
          const check = () => {
            const left = (ticket.period + 1) * ROOM_PERIOD_MS - Date.now() + 20;
            if (left > 0) {
              timer = setTimeout(check, Math.min(left, 60_000));
              return;
            }
            rotated = true;
            lifetime.abort();
          };
          check();
        }
        input.onRelayProbe?.(room.probe);
        await room.waitPresence();
        const current = room;
        let ended: string | undefined;
        const end = (reason: string) => {
          ended ??= reason;
          lifetime.abort();
        };
        clearTimeout(timer);
        const signal = AbortSignal.any([
          input.signal,
          lifetime.signal,
          AbortSignal.timeout(20_000),
        ]);
        timer = setTimeout(() => lifetime.abort(), 20_000);
        input.onPhase?.("handshake");
        const channel = await establishNoise(room.transport, {
          role: "responder",
          staticSecret: identity.dhSecret,
          remoteStatic: dhPublic(unbase64(input.publicKey, 32)),
          random: randomBytes,
          signal,
        });
        clearTimeout(timer);
        if (revoked.has(input.room)) {
          channel.dispose();
          throw new Error("remote_device_revoked");
        }
        const port = encryptedPort(channel, room.transport, { signal: room.signal });
        // The phone's next visit starts a fresh handshake; drop this session as soon as it leaves
        // so the desktop is back to waiting instead of holding a stale channel.
        unwatch = room.watchPresence((online) => {
          if (!online) end("peer_left");
        });
        // Active phone sessions rotate make-before-break inside PathSession using `period`.
        return {
          port,
          period: ticket.period,
          signal: room.signal,
          probe: current.probe,
          endReason: () => ended ?? current.reason(),
          onRtt: current.onRtt,
          onPresence(fn) {
            fn(!room?.signal.aborted);
            const off = () => fn(false);
            room?.signal.addEventListener("abort", off, { once: true });
            return () => room?.signal.removeEventListener("abort", off);
          },
          async close() {
            clearTimeout(timer);
            unwatch?.();
            ended ??= "local_close";
            lifetime.abort();
            input.onRelayProbe?.(undefined);
            port.dispose?.();
            await room?.close();
          },
        };
      } catch (error) {
        clearTimeout(timer);
        unwatch?.();
        lifetime.abort();
        input.onRelayProbe?.(undefined);
        await room?.close();
        // Nobody was in the room: the caller rejoins the new day's room at once and logs it as
        // a planned rotation, not as an error.
        if (rotated && !input.signal.aborted) throw new RoomClosedError("room_rotation");
        throw error;
      } finally {
        destroyEndpoint(identity);
        value.bytes.fill(0);
      }
    },
    async revoke(input) {
      input.signal.throwIfAborted();
      const value = secret(input.roomSecret);
      // Revoked devices are removed durably before this call; no server-side revoke list exists.
      // A fresh rotation destroys the old local room key. Never rejoin the old room after this.
      const rotated = deriveRoomKey(value.bytes, randomBytes(32));
      rotated.fill(0);
      value.bytes.fill(0);
      revoked.add(input.room);
    },
    async push(input) {
      const value = secret(input.roomSecret);
      try {
        if (revoked.has(input.room)) throw new Error("remote_device_revoked");
        const response = await (network.fetch ?? globalThis.fetch)(
          `${input.relayUrl.replace(/^wss:/, "https:")}/push`,
          {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([input.signal, AbortSignal.timeout(10_000)]),
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              room: roomTicket(value.bytes),
              expoToken: input.token,
              kind: input.kind,
              route: sealPushRoute(value.bytes, JSON.stringify(input.route), randomBytes),
            }),
          },
        );
        await response.body?.cancel();
        // 410: the relay heard DeviceNotRegistered from Expo; the caller clears the token.
        if (response.status === 410) throw new Error("remote_push_unregistered");
        if (!response.ok) throw new Error("remote_push_failed");
      } finally {
        value.bytes.fill(0);
      }
    },
  };
  const createPeer = network.createRtcPeer;
  const freshStash = new Map<
    string,
    { firstFrame: Uint8Array; room: ResumableRelayWire; timer: ReturnType<typeof setTimeout> }
  >();
  const stashFresh = (roomKey: string, firstFrame: Uint8Array, room: ResumableRelayWire) => {
    const prev = freshStash.get(roomKey);
    if (prev) {
      clearTimeout(prev.timer);
      void prev.room.close().catch(() => {});
    }
    const timer = setTimeout(() => {
      const current = freshStash.get(roomKey);
      if (current?.room === room) {
        freshStash.delete(roomKey);
        void room.close().catch(() => {});
      }
    }, 5_000);
    freshStash.set(roomKey, { firstFrame, room, timer });
  };
  const takeFresh = (roomKey: string) => {
    const item = freshStash.get(roomKey);
    if (!item) return undefined;
    clearTimeout(item.timer);
    freshStash.delete(roomKey);
    return item;
  };
  const openPhoneRelayWire = async (
    input: Parameters<RemoteLinkPort["connect"]>[0],
    signal: AbortSignal,
    period: number | undefined,
    reportPhase: boolean,
  ): Promise<ResumableRelayWire> => {
    if (revoked.has(input.room)) throw new Error("remote_device_revoked");
    const value = secret(input.roomSecret);
    if (value.publicKey !== input.publicKey || value.rotation !== input.room) {
      value.bytes.fill(0);
      throw new Error("remote_room_mismatch");
    }
    const lifetime = new AbortController();
    let room: Awaited<ReturnType<typeof openRoom>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rotated = false;
    // `signal` ends the opening only. An open room may outlive the session that opened it: a
    // restarted phone's handshake moves the room to the next session.
    const cancelOpening = () => lifetime.abort();
    signal.addEventListener("abort", cancelOpening, { once: true });
    if (signal.aborted) cancelOpening();
    try {
      const ticket = roomTicket(value.bytes, period);
      room = await openRoom(
        network,
        input.relayUrl,
        ticket,
        "desktop",
        AbortSignal.any([input.signal, lifetime.signal]),
        reportPhase ? input.onPhase : undefined,
        { heartbeatMs: 20_000 },
      );
      if (period === undefined) {
        const check = () => {
          const left = (ticket.period + 1) * ROOM_PERIOD_MS - Date.now() + 20;
          if (left > 0) {
            timer = setTimeout(check, Math.min(left, 60_000));
            return;
          }
          rotated = true;
          lifetime.abort();
        };
        check();
      }
      if (reportPhase) input.onRelayProbe?.(room.probe);
      await room.waitPresence();
      clearTimeout(timer);
      const current = room;
      return {
        transport: current.transport,
        period: ticket.period,
        probe: current.probe,
        reason: current.reason,
        onRtt: current.onRtt,
        onPresence: current.watchPresence,
        onMailboxDropped: current.onMailboxDropped,
        async close() {
          clearTimeout(timer);
          lifetime.abort();
          if (reportPhase) input.onRelayProbe?.(undefined);
          await current.close();
        },
      };
    } catch (error) {
      clearTimeout(timer);
      lifetime.abort();
      if (reportPhase) input.onRelayProbe?.(undefined);
      await room?.close();
      if (rotated && !signal.aborted) throw new RoomClosedError("room_rotation");
      throw error;
    } finally {
      signal.removeEventListener("abort", cancelOpening);
      value.bytes.fill(0);
    }
  };
  /**
   * Phone sessions negotiate CAP_SESSION_RESUME during Noise IK:
   * - Resumable peers use ResumablePathSession (1-RTT resume, warm standby relay, ICE restart).
   * - Legacy peers negotiate caps=0 and run the existing PathSession unchanged.
   */
  const connectPhone: RemoteLinkPort["connect"] = async (input) => {
    if (revoked.has(input.room)) throw new Error("remote_device_revoked");
    const stashed = takeFresh(input.room);
    const initialRelay =
      stashed?.room ?? (await openPhoneRelayWire(input, input.signal, input.period, true));
    const identity = keys(input.identity);
    let channel: import("@pibot/link").NoiseChannel;
    try {
      const handshakeSignal = AbortSignal.any([
        input.signal,
        initialRelay.transport.closed,
        AbortSignal.timeout(20_000),
      ]);
      input.onPhase?.("handshake");
      const accepted = await acceptConnectionOrResume<never>(initialRelay.transport, {
        staticSecret: identity.dhSecret,
        remoteStatic: dhPublic(unbase64(input.publicKey, 32)),
        random: randomBytes,
        capabilities: PHONE_LINK_CAPABILITIES,
        signal: handshakeSignal,
        ...(stashed ? { initialFrame: stashed.firstFrame } : {}),
        onResume: () => ({ ok: false, reason: "unknown_session" }),
      });
      if (accepted.kind !== "fresh") throw new Error("remote_handshake_failed");
      channel = accepted.channel;
      if (revoked.has(input.room)) {
        channel.dispose();
        throw new Error("remote_device_revoked");
      }
    } catch (error) {
      await initialRelay.close().catch(() => {});
      throw error;
    } finally {
      destroyEndpoint(identity);
    }

    if ((channel.capabilities & CAP_SESSION_RESUME) !== 0) {
      let currentRelayWire: ResumableRelayWire | undefined = initialRelay;
      const openNextRelay = async (sig: AbortSignal, period?: number) => {
        const next = await openPhoneRelayWire(input, sig, period, false);
        currentRelayWire = next;
        return next;
      };
      const resumable = new ResumablePathSession({
        role: "responder",
        channel,
        relay: initialRelay,
        random: randomBytes,
        signal: input.signal,
        openRelay: openNextRelay,
        onDiagnostic: network.onDirectDiagnostic,
        ...(input.onEvent ? { onEvent: input.onEvent } : {}),
        onPeerFreshHandshake: (firstFrame, transport) => {
          if (currentRelayWire && currentRelayWire.transport === transport) {
            stashFresh(input.room, firstFrame, currentRelayWire);
            currentRelayWire = undefined;
            return true;
          }
          return false;
        },
        ...(createPeer
          ? {
              async direct(port: Port, signal: AbortSignal): Promise<ResumableDirectWire> {
                let ice: string | undefined;
                const data = await negotiateDirect({
                  failureHint: desktopNetworkHint,
                  stunEnabled: input.stunUrl !== undefined,
                  onDiagnostic: (event) => {
                    if (
                      (event.event === "ice" || event.event === "connection") &&
                      event.state !== "closed"
                    )
                      ice =
                        event.state === "failed" || event.state === "disconnected"
                          ? event.state
                          : undefined;
                    network.onDirectDiagnostic?.(event);
                  },
                  port,
                  createPeer: (options) => createPeer({ ...options, stunUrl: input.stunUrl }),
                  role: "responder",
                  signal,
                });
                const directIdentity = keys(input.identity);
                try {
                  const directNoise = await establishDirectNoise(data, {
                    role: "responder",
                    staticSecret: directIdentity.dhSecret,
                    remoteStatic: dhPublic(unbase64(input.publicKey, 32)),
                    random: randomBytes,
                    capabilities: PHONE_LINK_CAPABILITIES,
                    signal,
                  });
                  return {
                    transport: directNoise.transport,
                    channel: directNoise.channel,
                    pathKind: directNoise.pathKind,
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
                } finally {
                  destroyEndpoint(directIdentity);
                }
              },
            }
          : {}),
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
        onDirectFailure: (listener) => resumable.onDirectFailure(listener),
        latency: () => resumable.latency(),
        onLatency: (listener) => resumable.onLatency(listener),
        onPresence: (listener) => watchResumablePresence(resumable, listener),
        close: (reason) => resumable.close(reason),
      };
    }

    // Legacy peer: preserve exact existing PathSession + encryptedPort behavior.
    const legacyLifetime = new AbortController();
    let legacyEnded: string | undefined;
    const legacyEnd = (reason: string) => {
      legacyEnded ??= reason;
      legacyLifetime.abort();
    };
    const legacySignal = AbortSignal.any([
      input.signal,
      initialRelay.transport.closed,
      legacyLifetime.signal,
    ]);
    const initialPort = encryptedPort(channel, initialRelay.transport, { signal: legacySignal });
    const unwatch = initialRelay.onPresence?.((online) => {
      if (!online) legacyEnd("peer_left");
    });
    const relay = {
      port: initialPort,
      closed: legacySignal,
      close: async () => {
        unwatch?.();
        legacyEnded ??= "local_close";
        legacyLifetime.abort();
        initialPort.dispose?.();
        await initialRelay.close();
      },
      ...(initialRelay.probe ? { probe: initialRelay.probe } : {}),
      reason: () => legacyEnded ?? initialRelay.reason?.(),
      ...(initialRelay.period !== undefined ? { period: initialRelay.period } : {}),
      ...(initialRelay.onRtt ? { onRtt: initialRelay.onRtt } : {}),
    };
    const open = async (signal: AbortSignal, period?: number) => {
      const session = await relayLink.connect({
        ...input,
        signal,
        onRelayProbe: undefined,
        ...(period !== undefined ? { period } : {}),
      });
      return {
        port: session.port,
        closed: session.signal as AbortSignal,
        close: () => session.close(),
        ...(session.probe ? { probe: session.probe } : {}),
        reason: () => session.endReason?.(),
        ...(session.period !== undefined ? { period: session.period } : {}),
        ...(session.onRtt ? { onRtt: session.onRtt } : {}),
      };
    };
    const session = new PathSession({
      onDiagnostic: network.onDirectDiagnostic,
      ...(input.onEvent ? { onEvent: input.onEvent } : {}),
      relay,
      reconnect: (signal, period) => open(signal, period),
      role: "responder",
      signal: input.signal,
      ...(createPeer
        ? {
            async direct(port: Port, signal: AbortSignal) {
              // Diagnostics only: the last bad ICE state names why an open direct path ended.
              let ice: string | undefined;
              const data = await negotiateDirect({
                failureHint: desktopNetworkHint,
                stunEnabled: input.stunUrl !== undefined,
                onDiagnostic: (event) => {
                  if (
                    (event.event === "ice" || event.event === "connection") &&
                    event.state !== "closed"
                  )
                    ice =
                      event.state === "failed" || event.state === "disconnected"
                        ? event.state
                        : undefined;
                  network.onDirectDiagnostic?.(event);
                },
                port,
                createPeer: (options) => createPeer({ ...options, stunUrl: input.stunUrl }),
                role: "responder",
                signal,
              });
              const directIdentity = keys(input.identity);
              try {
                const { transport, channel: directChannel } = await establishDirectNoise(data, {
                  role: "responder",
                  staticSecret: directIdentity.dhSecret,
                  remoteStatic: dhPublic(unbase64(input.publicKey, 32)),
                  random: randomBytes,
                  signal,
                });
                const encrypted = encryptedPort(directChannel, transport, { signal });
                return {
                  port: encrypted,
                  closed: transport.closed,
                  pathKind: data.pathKind,
                  ...(data.pathIpv6 ? { pathIpv6: true as const } : {}),
                  ...(data.pathStats ? { stats: data.pathStats } : {}),
                  async close() {
                    encrypted.dispose?.();
                  },
                  reason: () =>
                    ice === "failed"
                      ? "direct_ice_failed"
                      : ice === "disconnected"
                        ? "direct_ice_disconnected"
                        : "direct_channel_closed",
                };
              } finally {
                destroyEndpoint(directIdentity);
              }
            },
          }
        : {}),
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
      onPath: (listener) => session.onChange(listener),
      onDirectFailure: (listener) => session.onDirectFailure(listener),
      latency: () => session.latency(),
      onLatency: (listener) => session.onLatency(listener),
      onPresence(listener) {
        listener(!session.closed.aborted);
        const off = () => listener(false);
        session.closed.addEventListener("abort", off, { once: true });
        return () => session.closed.removeEventListener("abort", off);
      },
      close: (reason) => session.close(reason),
    };
  };
  const link: RemoteLinkPort = {
    ...relayLink,
    openRelayWire: (input, signal, period) => openPhoneRelayWire(input, signal, period, false),
    connect: (input) => (input.kind === "runner" ? relayLink.connect(input) : connectPhone(input)),
  };
  if (!createPeer) return link;
  return {
    ...link,
    async connectRunnerPunch(input) {
      const identity = keys(input.identity);
      const id = randomBytes(16).toString("hex");
      const stop = new AbortController();
      let pending: ReturnType<typeof connectRunnerPunch> | undefined;
      try {
        pending = connectRunnerPunch({
          ...input,
          id,
          signal: AbortSignal.any([input.signal, stop.signal]),
          keys: identity,
          role: "responder",
          random: randomBytes,
          createPeer,
          failureHint: desktopNetworkHint,
          onDiagnostic: network.onDirectDiagnostic,
        });
        void pending.catch(() => {});
        input.port.post({
          jsonrpc: "2.0",
          method: "link.runner.punch",
          params: { id, stunUrl: input.stunUrl },
        });
        const session = await pending;
        return {
          ...session,
          runnerPath: "punched" as const,
          onPresence(listener) {
            listener(!session.signal.aborted);
            const closed = () => listener(false);
            session.signal.addEventListener("abort", closed, { once: true });
            return () => session.signal.removeEventListener("abort", closed);
          },
        };
      } catch (error) {
        stop.abort();
        if (pending) await Promise.allSettled([pending]);
        throw error;
      } finally {
        destroyEndpoint(identity);
      }
    },
  };
}
