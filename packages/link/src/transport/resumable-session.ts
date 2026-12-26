import {
  type Port,
  PortCancelMessageSchema,
  PortReservedMessageSchema,
  type PortStreamMessageSchema,
} from "@pibot/protocol-base";
import type { z } from "zod";
import { EMPTY, equal, LinkError, type RandomBytes, text, utf8 } from "../core/bytes.ts";
import type { NoiseChannel } from "../noise/channel.ts";
import { CAP_COUNTER_EPOCH } from "./capabilities.ts";
import type { BinaryTransport } from "./port.ts";
import {
  buildResumeAck,
  buildResumeRej,
  buildResumeReq,
  deriveEpochChannel,
  FRAME_TYPE_ACK,
  FRAME_TYPE_CONTROL,
  FRAME_TYPE_DATA,
  isResumeAck,
  isResumeRej,
  isResumeReq,
  isSessionDataFrame,
  MAX_SESSION_PLAINTEXT,
  openSessionFrame,
  parseResumeAck,
  parseResumeRej,
  parseResumeReq,
  peekSessionFrameHeader,
  ResumeRejectedError,
  type ResumeRejectReason,
  sealSessionFrame,
  sessionIdHex,
  verifyResumeAck,
  verifyResumeReq,
} from "./resume-protocol.ts";

/** How long a suspended session keeps its resume credential and unacked buffer before expiring. */
export const RESUME_TTL_MS = 10 * 60_000;
/** Hard caps on unacked outbound business frames; overflow abandons resume for full reconnect. */
export const MAX_UNACKED_FRAMES = 2_000;
export const MAX_UNACKED_BYTES = 4 * 1024 * 1024;
/** Cross-path receive reorder window while a path switch drains in-flight frames. */
const MAX_REORDER_FRAMES = 256;
const MAX_REORDER_BYTES = 4 * 1024 * 1024;
const ACK_DELAY_MS = 200;
const ACK_BATCH_FRAMES = 16;
const MAX_RESUME_COUNTER_JUMP = 1000n;
const RESUME_TIMEOUT_MS = 8_000;

export type WireSlot = "relay" | "direct";

interface AttachedWire {
  slot: WireSlot;
  transport: BinaryTransport;
  channel: NoiseChannel;
  epoch: number;
  off: () => void;
  onAbort: () => void;
}

export interface ResumableSessionOptions {
  role: "initiator" | "responder";
  channel: NoiseChannel;
  transport: BinaryTransport;
  /** Initial slot the Noise handshake ran on (default: "relay"). */
  initialSlot?: WireSlot;
  random: RandomBytes;
  signal: AbortSignal;
  ttlMs?: number;
  maxUnackedFrames?: number;
  maxUnackedBytes?: number;
  now?(): number;
  onWireLost?(slot: WireSlot, reason: string, failedOverTo: WireSlot | undefined): void;
  onResumed?(info: { replayedTx: number; mailboxRx: number; ms: number; standby: boolean }): void;
  onControl?(slot: WireSlot, message: Record<string, unknown>): void;
  /** Responder only: peer restarted and sent a fresh Noise handshake frame on the open relay wire. */
  onPeerFreshHandshake?(firstFrame: Uint8Array, transport: BinaryTransport): boolean;
  onError?(code: string): void;
}

/**
 * Reliable, sequenced, end-to-end encrypted session decoupled from individual physical transports.
 * Owns a single stable business Port that survives transport drops (1-RTT resume) and seamless
 * relay <-> direct path switches without recreating RPC peers or dropping in-flight frames.
 */
export class ResumableSession {
  readonly sessionId: Uint8Array;
  readonly sessionIdHex: string;
  readonly role: "initiator" | "responder";
  readonly capabilities: number;
  readonly binding: Uint8Array;
  readonly remoteStatic: Uint8Array;
  private resumeKey: Uint8Array;
  private readonly random: RandomBytes;
  private readonly ttlMs: number;
  private readonly maxUnackedFrames: number;
  private readonly maxUnackedBytes: number;
  private readonly now: () => number;
  private readonly lifetime = new AbortController();
  readonly closed = this.lifetime.signal;
  private endCode?: string;

  private relayEpoch = 0;
  private lastResumeCounter = 0n;
  private wires = new Map<WireSlot, AttachedWire>();
  private activeSlot?: WireSlot;
  /** Kept across a relay drop so epoch-N relay mailbox frames can be decrypted during resume. */
  private suspendedRelayChannel?: NoiseChannel;
  private suspendedAt?: number;
  private ttlTimer?: ReturnType<typeof setTimeout>;
  private ackTimer?: ReturnType<typeof setTimeout>;

  private nextSendSeq = 0n;
  private lastAckedByPeer = 0n;
  private lastRecvSeq = 0n;
  private lastAckSent = 0n;
  private unacked: { seq: bigint; bytes: Uint8Array; requestId?: string }[] = [];
  private unackedBytes = 0;
  private bufferOverflowed = false;
  private pendingRecv = new Map<bigint, Uint8Array>();
  private pendingRecvBytes = 0;

  private listeners = new Set<(message: unknown) => void>();
  private cancelListeners = new Set<(id: string) => void>();
  private streamListeners = new Set<(message: z.output<typeof PortStreamMessageSchema>) => void>();
  private closeListeners = new Set<() => void>();
  private controlListeners = new Set<(slot: WireSlot, message: Record<string, unknown>) => void>();
  private queuedIncoming: unknown[] = [];
  private queuedIncomingBytes = 0;
  private onParentAbort: () => void;

  readonly port: Port;

  constructor(private readonly options: ResumableSessionOptions) {
    const material = options.channel.takeResumeMaterial();
    if (!material) throw new LinkError("resume_material_missing");
    this.sessionId = material.sessionId;
    this.sessionIdHex = sessionIdHex(material.sessionId);
    this.resumeKey = material.resumeKey;
    this.role = options.role;
    this.capabilities = options.channel.capabilities;
    this.binding = options.channel.binding.slice();
    this.remoteStatic = options.channel.remoteStatic.slice();
    this.random = options.random;
    this.ttlMs = options.ttlMs ?? RESUME_TTL_MS;
    this.maxUnackedFrames = options.maxUnackedFrames ?? MAX_UNACKED_FRAMES;
    this.maxUnackedBytes = options.maxUnackedBytes ?? MAX_UNACKED_BYTES;
    this.now = options.now ?? Date.now;
    if (options.onControl) this.controlListeners.add(options.onControl);

    const initialSlot = options.initialSlot ?? "relay";
    this.port = this.createPort();
    this.attachWire(initialSlot, options.transport, options.channel, 0, true);

    this.onParentAbort = () => this.dispose("stopped");
    if (options.signal.aborted) this.dispose("stopped");
    else options.signal.addEventListener("abort", this.onParentAbort, { once: true });
  }

  private createPort(): Port {
    return {
      post: (message) => this.sendBusiness(message),
      onMessage: (listener) => {
        if (this.closed.aborted) throw new LinkError("port_closed");
        this.listeners.add(listener);
        if (this.queuedIncoming.length) {
          queueMicrotask(() => {
            if (!this.listeners.size || this.closed.aborted) return;
            this.queuedIncomingBytes = 0;
            for (const raw of this.queuedIncoming.splice(0))
              for (const fn of this.listeners) this.safeDeliver(fn, raw);
          });
        }
        return () => this.listeners.delete(listener);
      },
      cancelRequest: (id) => {
        const cancel = PortCancelMessageSchema.parse({ $pibot: "rpc.cancel", id });
        // Preserve sequence continuity on reconnect without replaying a cancelled operation.
        // Also send cancellation at a fresh sequence in case the first copy arrived.
        const queued = this.unacked.find((item) => item.requestId === id);
        if (queued) {
          const bytes = utf8(JSON.stringify(cancel));
          this.unackedBytes += bytes.length - queued.bytes.length;
          queued.bytes = bytes;
          delete queued.requestId;
        }
        this.sendBusiness(cancel);
      },
      onRequestCancel: (listener) => {
        if (this.closed.aborted) throw new LinkError("port_closed");
        this.cancelListeners.add(listener);
        return () => this.cancelListeners.delete(listener);
      },
      sendStream: (message) => this.sendBusiness(PortReservedMessageSchema.parse(message)),
      onRequestStream: (listener) => {
        if (this.closed.aborted) throw new LinkError("port_closed");
        this.streamListeners.add(listener);
        return () => this.streamListeners.delete(listener);
      },
      onClose: (listener) => {
        if (this.closed.aborted) {
          queueMicrotask(listener);
          return () => {};
        }
        this.closeListeners.add(listener);
        return () => this.closeListeners.delete(listener);
      },
      dispose: () => this.dispose("local_close"),
    };
  }

  private safeDeliver<T>(fn: (value: T) => void, value: T) {
    try {
      fn(value);
    } catch {
      /* One subscriber cannot interrupt other subscribers or session framing. */
    }
  }

  endReason() {
    return this.closed.aborted ? (this.endCode ?? "closed") : undefined;
  }

  activeWire(): WireSlot | undefined {
    return this.activeSlot;
  }

  hasWire(slot: WireSlot) {
    const wire = this.wires.get(slot);
    return !!wire && !wire.transport.closed.aborted;
  }

  isSuspended() {
    return !this.closed.aborted && this.activeSlot === undefined;
  }

  isResumable(now = this.now()) {
    if (this.closed.aborted || this.bufferOverflowed) return false;
    if (this.suspendedAt !== undefined && now - this.suspendedAt > this.ttlMs) return false;
    return true;
  }

  /** Marks peer absence (e.g. relay reported pibot:offline) without tearing down the open relay wire. */
  notePeerAbsent() {
    if (this.closed.aborted) return;
    if (this.activeSlot === "direct" && this.hasWire("direct")) return;
    if (this.suspendedAt === undefined) {
      this.suspendedAt = this.now();
      this.armTtlTimer();
    }
  }

  notePeerPresent() {
    if (this.activeSlot !== undefined && this.hasWire(this.activeSlot)) {
      this.clearSuspendTimer();
    }
  }

  onControl(listener: (slot: WireSlot, message: Record<string, unknown>) => void) {
    this.controlListeners.add(listener);
    return () => this.controlListeners.delete(listener);
  }

  sendControl(slot: WireSlot, message: Record<string, unknown>) {
    if (this.closed.aborted) return false;
    const wire = this.wires.get(slot);
    if (!wire || wire.transport.closed.aborted) return false;
    try {
      const bytes = utf8(JSON.stringify(message));
      const frame = sealSessionFrame(
        wire.channel,
        wire.epoch,
        FRAME_TYPE_CONTROL,
        0n,
        this.lastRecvSeq,
        bytes,
      );
      this.lastAckSent = this.lastRecvSeq;
      wire.transport.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  private sendBusiness(message: unknown) {
    if (this.closed.aborted) throw new LinkError("port_closed");
    const bytes = utf8(JSON.stringify(message));
    if (bytes.length > MAX_SESSION_PLAINTEXT) throw new LinkError("frame_too_large");
    const seq = ++this.nextSendSeq;
    const requestId =
      message &&
      typeof message === "object" &&
      "method" in message &&
      "id" in message &&
      typeof message.id === "string" &&
      typeof message.method === "string" &&
      /^(phoneControl|phoneData|runner)\./.test(message.method) &&
      !/\.(stop|cancel)$/.test(message.method)
        ? message.id
        : undefined;
    this.unacked.push({ seq, bytes, requestId });
    this.unackedBytes += bytes.length;
    if (this.unacked.length > this.maxUnackedFrames || this.unackedBytes > this.maxUnackedBytes) {
      this.bufferOverflowed = true;
      if (this.activeSlot === undefined) {
        this.dispose("buffer_overflow");
        throw new LinkError("buffer_overflow");
      }
      // Keep memory bounded while the live wire is still open; a later drop falls back to full reconnect.
      while (
        this.unacked.length > this.maxUnackedFrames ||
        this.unackedBytes > this.maxUnackedBytes
      ) {
        const dropped = this.unacked.shift();
        if (!dropped) break;
        this.unackedBytes -= dropped.bytes.length;
      }
    }
    const wire = this.activeSlot ? this.wires.get(this.activeSlot) : undefined;
    if (!wire || wire.transport.closed.aborted) return;
    try {
      this.sendDataOn(wire, seq, bytes);
    } catch {
      // Frame remains buffered in `this.unacked`; transport close/failover will replay it.
    }
  }

  private sendDataOn(wire: AttachedWire, seq: bigint, bytes: Uint8Array) {
    const frame = sealSessionFrame(
      wire.channel,
      wire.epoch,
      FRAME_TYPE_DATA,
      seq,
      this.lastRecvSeq,
      bytes,
    );
    this.lastAckSent = this.lastRecvSeq;
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    wire.transport.send(frame);
  }

  private sendAckOn(wire: AttachedWire) {
    if (this.closed.aborted || wire.transport.closed.aborted) return;
    try {
      const frame = sealSessionFrame(
        wire.channel,
        wire.epoch,
        FRAME_TYPE_ACK,
        0n,
        this.lastRecvSeq,
        EMPTY,
      );
      this.lastAckSent = this.lastRecvSeq;
      wire.transport.send(frame);
    } catch {
      /* Wire failure is handled by its close listener. */
    }
  }

  private scheduleAck() {
    if (this.closed.aborted || this.lastRecvSeq <= this.lastAckSent) return;
    const wire = this.activeSlot ? this.wires.get(this.activeSlot) : undefined;
    if (!wire || wire.transport.closed.aborted) return;
    if (this.lastRecvSeq - this.lastAckSent >= BigInt(ACK_BATCH_FRAMES)) {
      clearTimeout(this.ackTimer);
      this.ackTimer = undefined;
      this.sendAckOn(wire);
      return;
    }
    if (this.ackTimer !== undefined) return;
    this.ackTimer = setTimeout(() => {
      this.ackTimer = undefined;
      const current = this.activeSlot ? this.wires.get(this.activeSlot) : undefined;
      if (current && this.lastRecvSeq > this.lastAckSent) this.sendAckOn(current);
    }, ACK_DELAY_MS);
  }

  private processAck(ackSeq: bigint) {
    if (ackSeq <= this.lastAckedByPeer) return;
    this.lastAckedByPeer = ackSeq > this.nextSendSeq ? this.nextSendSeq : ackSeq;
    while (this.unacked.length && (this.unacked[0]?.seq ?? 0n) <= this.lastAckedByPeer) {
      const removed = this.unacked.shift();
      if (removed) this.unackedBytes -= removed.bytes.length;
    }
  }

  private replayUnacked(wire: AttachedWire): number {
    let replayed = 0;
    for (const item of this.unacked) {
      if (wire.transport.closed.aborted) break;
      try {
        this.sendDataOn(wire, item.seq, item.bytes);
        replayed++;
      } catch {
        break;
      }
    }
    return replayed;
  }

  private hasUnackedAfter(peerLastRecvSeq: bigint) {
    if (peerLastRecvSeq > this.nextSendSeq) return false;
    if (peerLastRecvSeq === this.nextSendSeq) return true;
    if (this.bufferOverflowed) return false;
    const first = this.unacked[0];
    return !!first && first.seq <= peerLastRecvSeq + 1n;
  }

  private attachWire(
    slot: WireSlot,
    transport: BinaryTransport,
    channel: NoiseChannel,
    epoch: number,
    makeActive: boolean,
  ) {
    const previous = this.wires.get(slot);
    if (previous) {
      previous.off();
      previous.transport.closed.removeEventListener("abort", previous.onAbort);
      if (previous.transport !== transport) {
        try {
          previous.transport.close();
        } catch {
          /* Best-effort teardown of superseded wire. */
        }
      }
      if (previous.channel !== channel) previous.channel.dispose();
      this.wires.delete(slot);
    }
    if (slot === "relay") {
      if (this.suspendedRelayChannel && this.suspendedRelayChannel !== channel) {
        this.suspendedRelayChannel.dispose();
      }
      this.suspendedRelayChannel = undefined;
      this.relayEpoch = epoch;
    }
    const onAbort = () => this.detachWire(slot, "transport_closed");
    const wire: AttachedWire = {
      slot,
      transport,
      channel,
      epoch,
      off: () => {},
      onAbort,
    };
    wire.off = transport.subscribe((frame) => this.handleFrame(wire, frame));
    this.wires.set(slot, wire);
    if (makeActive || this.activeSlot === undefined) {
      this.activeSlot = slot;
      this.clearSuspendTimer();
    }
    if (transport.closed.aborted) onAbort();
    else transport.closed.addEventListener("abort", onAbort, { once: true });
  }

  /** Attaches a freshly established direct (WebRTC/LAN) wire without switching active yet. */
  attachDirectWire(transport: BinaryTransport, channel: NoiseChannel) {
    if (this.closed.aborted) throw new LinkError("port_closed");
    this.attachWire("direct", transport, channel, 0, false);
  }

  /** Switches active outbound traffic between attached relay and direct wires without closing Port. */
  switchActive(target: WireSlot, replay = false): number {
    if (this.closed.aborted) throw new LinkError("port_closed");
    const wire = this.wires.get(target);
    if (!wire || wire.transport.closed.aborted) throw new LinkError("path_closed");
    this.activeSlot = target;
    this.clearSuspendTimer();
    return replay ? this.replayUnacked(wire) : 0;
  }

  /** Detaches one wire slot; fails over immediately if the other slot is live, else suspends. */
  detachWire(slot: WireSlot, reason = "transport_closed", allowFailover = true) {
    const wire = this.wires.get(slot);
    if (!wire) return;
    this.wires.delete(slot);
    wire.off();
    wire.transport.closed.removeEventListener("abort", wire.onAbort);
    if (slot === "relay" && !this.closed.aborted) {
      if (this.suspendedRelayChannel && this.suspendedRelayChannel !== wire.channel)
        this.suspendedRelayChannel.dispose();
      this.suspendedRelayChannel = wire.channel;
    } else {
      wire.channel.dispose();
    }
    try {
      wire.transport.close();
    } catch {
      /* Transport already closed. */
    }
    if (this.closed.aborted) return;
    const wasActive = this.activeSlot === slot;
    if (!wasActive) {
      this.options.onWireLost?.(slot, reason, this.activeSlot);
      return;
    }
    const other: WireSlot = slot === "relay" ? "direct" : "relay";
    const fallback = allowFailover ? this.wires.get(other) : undefined;
    if (fallback && !fallback.transport.closed.aborted) {
      this.activeSlot = other;
      this.clearSuspendTimer();
      this.replayUnacked(fallback);
      this.options.onWireLost?.(slot, reason, other);
      return;
    }
    this.activeSlot = undefined;
    if (this.bufferOverflowed) {
      this.dispose("buffer_overflow");
      return;
    }
    this.suspendedAt = this.now();
    this.armTtlTimer();
    this.options.onWireLost?.(slot, reason, undefined);
  }

  /** Lets go of a wire that someone else now owns: stays open, no failover and no loss report. */
  private releaseWire(wire: AttachedWire) {
    this.wires.delete(wire.slot);
    wire.off();
    wire.transport.closed.removeEventListener("abort", wire.onAbort);
    wire.channel.dispose();
  }

  /** Initiator: resumes this session in 1 RTT over a newly opened relay transport. */
  resumeAsInitiator(
    transport: BinaryTransport,
    signal: AbortSignal,
    opts: { standbyOnly?: boolean; timeoutMs?: number } = {},
  ): Promise<{ replayedTx: number; mailboxRx: number; ms: number }> {
    return new Promise((resolve, reject) => {
      if (!this.isResumable()) {
        reject(new ResumeRejectedError(this.bufferOverflowed ? "buffer_overflow" : "expired"));
        return;
      }
      const started = this.now();
      const counter = ++this.lastResumeCounter;
      const clientNonce = this.random(32);
      const standby = opts.standbyOnly === true;
      let mailboxRx = 0;
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        off();
        signal.removeEventListener("abort", onAbort);
        transport.closed.removeEventListener("abort", onAbort);
        this.closed.removeEventListener("abort", onAbort);
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const onAbort = () => fail(new LinkError("resume_aborted"));

      const off = transport.subscribe((frame) => {
        if (settled) return;
        if (isSessionDataFrame(frame)) {
          // Relay mailbox frames from the prior epoch may arrive before RESUME_ACK; decrypt them now.
          const header = peekSessionFrameHeader(frame);
          const prev = this.suspendedRelayChannel ?? this.wires.get("relay")?.channel;
          if (header && prev && header.epoch === this.relayEpoch) {
            try {
              const opened = openSessionFrame(prev, frame, false);
              if (opened.type === FRAME_TYPE_DATA) {
                mailboxRx++;
                this.receiveData(opened.seq, opened.ackSeq, opened.payload);
              } else if (opened.type === FRAME_TYPE_ACK) {
                this.processAck(opened.ackSeq);
              }
            } catch {
              /* Un-decryptable mailbox frames are safely ignored; RESUME_ACK replays any gap. */
            }
          }
          return;
        }
        if (isResumeRej(frame)) {
          const rej = parseResumeRej(frame);
          if (rej && equal(rej.sessionId, this.sessionId))
            fail(new ResumeRejectedError(rej.reason));
          return;
        }
        if (!isResumeAck(frame)) return;
        const ack = parseResumeAck(frame);
        if (
          !ack ||
          !equal(ack.sessionId, this.sessionId) ||
          ack.counter !== counter ||
          !verifyResumeAck(ack, this.resumeKey, clientNonce)
        ) {
          fail(new ResumeRejectedError("auth_failed"));
          return;
        }
        if (!this.hasUnackedAfter(ack.lastRecvSeq)) {
          fail(new ResumeRejectedError("buffer_overflow"));
          return;
        }
        const nextEpoch = this.epochAfterResume(counter);
        const channel = deriveEpochChannel({
          role: "initiator",
          resumeKey: this.resumeKey,
          sessionId: this.sessionId,
          counter,
          clientNonce,
          serverNonce: ack.serverNonce,
          binding: this.binding,
          remoteStatic: this.remoteStatic,
          capabilities: this.capabilities,
        });
        settled = true;
        cleanup();
        this.processAck(ack.lastRecvSeq);
        transport.confirm?.();
        const activate = !standby || this.activeSlot !== "direct";
        this.attachWire("relay", transport, channel, nextEpoch, activate);
        const relayWire = this.wires.get("relay");
        const replayedTx = activate && relayWire ? this.replayUnacked(relayWire) : 0;
        const ms = Math.max(0, this.now() - started);
        this.options.onResumed?.({ replayedTx, mailboxRx, ms, standby: !activate });
        resolve({ replayedTx, mailboxRx, ms });
      });

      const timer = setTimeout(
        () => fail(new LinkError("resume_timeout")),
        opts.timeoutMs ?? RESUME_TIMEOUT_MS,
      );
      signal.addEventListener("abort", onAbort, { once: true });
      transport.closed.addEventListener("abort", onAbort, { once: true });
      this.closed.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted || transport.closed.aborted || this.closed.aborted) {
        onAbort();
        return;
      }
      try {
        const req = buildResumeReq({
          sessionId: this.sessionId,
          resumeKey: this.resumeKey,
          counter,
          lastRecvSeq: this.lastRecvSeq,
          clientNonce,
          flags: standby ? 1 : 0,
        });
        transport.send(req);
      } catch {
        fail(new LinkError("resume_send_failed"));
      }
    });
  }

  /** Responder: validates a RESUME_REQ frame and attaches the transport to this session in 1 RTT. */
  acceptResume(
    reqFrame: Uint8Array,
    transport: BinaryTransport,
  ):
    | { ok: true; replayedTx: number; standby: boolean }
    | { ok: false; reason: ResumeRejectReason } {
    const started = this.now();
    const req = parseResumeReq(reqFrame);
    if (!req || !equal(req.sessionId, this.sessionId))
      return { ok: false, reason: "unknown_session" };
    if (this.closed.aborted) return { ok: false, reason: "expired" };
    if (this.bufferOverflowed) return { ok: false, reason: "buffer_overflow" };
    if (!this.isResumable()) return { ok: false, reason: "expired" };
    if (
      req.counter <= this.lastResumeCounter ||
      req.counter > this.lastResumeCounter + MAX_RESUME_COUNTER_JUMP
    )
      return { ok: false, reason: "replay" };
    if (!verifyResumeReq(req, this.resumeKey)) return { ok: false, reason: "auth_failed" };
    if (!this.hasUnackedAfter(req.lastRecvSeq)) return { ok: false, reason: "buffer_overflow" };

    this.lastResumeCounter = req.counter;
    const serverNonce = this.random(32);
    const ackFrame = buildResumeAck({
      sessionId: this.sessionId,
      resumeKey: this.resumeKey,
      counter: req.counter,
      lastRecvSeq: this.lastRecvSeq,
      clientNonce: req.clientNonce,
      serverNonce,
    });
    const nextEpoch = this.epochAfterResume(req.counter);
    const channel = deriveEpochChannel({
      role: "responder",
      resumeKey: this.resumeKey,
      sessionId: this.sessionId,
      counter: req.counter,
      clientNonce: req.clientNonce,
      serverNonce,
      binding: this.binding,
      remoteStatic: this.remoteStatic,
      capabilities: this.capabilities,
    });
    try {
      transport.send(ackFrame);
    } catch {
      channel.dispose();
      return { ok: false, reason: "auth_failed" };
    }
    this.processAck(req.lastRecvSeq);
    const standby = (req.flags & 1) !== 0 && this.activeSlot === "direct" && this.hasWire("direct");
    const activate = !standby;
    this.attachWire("relay", transport, channel, nextEpoch, activate);
    const relayWire = this.wires.get("relay");
    const replayedTx = activate && relayWire ? this.replayUnacked(relayWire) : 0;
    const ms = Math.max(0, this.now() - started);
    this.options.onResumed?.({ replayedTx, mailboxRx: 0, ms, standby });
    return { ok: true, replayedTx, standby };
  }

  /**
   * A lost RESUME_ACK leaves the responder one resume ahead of the initiator. Counting resumes on
   * each side would then keep their frame numbers apart for good; the counter is the same on both.
   */
  private epochAfterResume(counter: bigint): number {
    return (this.capabilities & CAP_COUNTER_EPOCH) !== 0
      ? Number(BigInt.asUintN(32, counter))
      : this.relayEpoch + 1;
  }

  private handleFrame(wire: AttachedWire, frame: Uint8Array) {
    if (this.closed.aborted) return;
    if (wire.slot === "relay" && this.role === "responder" && isResumeReq(frame)) {
      const result = this.acceptResume(frame, wire.transport);
      if (!result.ok) {
        const parsed = parseResumeReq(frame);
        if (parsed) {
          try {
            wire.transport.send(buildResumeRej(parsed.sessionId, result.reason));
          } catch {
            /* Best-effort rejection on a failing transport. */
          }
        }
      }
      return;
    }
    if (!isSessionDataFrame(frame)) {
      // A peer that restarted while this relay wire stayed open sends a fresh Noise IK msg1.
      if (wire.slot === "relay" && this.role === "responder" && this.options.onPeerFreshHandshake) {
        const claimed = this.options.onPeerFreshHandshake(frame, wire.transport);
        if (claimed) {
          // The wire now belongs to the peer's new session. Reporting it as lost would close it
          // and drop the handshake, which the peer sends only once (about 30 s to reconnect).
          this.releaseWire(wire);
          this.dispose("peer_restarted");
          return;
        }
      }
      return;
    }
    const header = peekSessionFrameHeader(frame);
    if (!header || header.epoch !== wire.epoch) return;
    let opened: ReturnType<typeof openSessionFrame>;
    try {
      opened = openSessionFrame(wire.channel, frame);
    } catch {
      this.options.onError?.("invalid_encrypted_message");
      this.detachWire(wire.slot, "invalid_encrypted_message");
      return;
    }
    if (opened.type === FRAME_TYPE_ACK) {
      this.processAck(opened.ackSeq);
      return;
    }
    if (opened.type === FRAME_TYPE_CONTROL) {
      this.processAck(opened.ackSeq);
      let message: unknown;
      try {
        message = JSON.parse(text(opened.payload));
      } catch {
        return;
      }
      if (message && typeof message === "object" && !Array.isArray(message)) {
        const record = message as Record<string, unknown>;
        for (const fn of [...this.controlListeners])
          this.safeDeliver((f) => f(wire.slot, record), fn);
      }
      return;
    }
    this.receiveData(opened.seq, opened.ackSeq, opened.payload);
  }

  private receiveData(seq: bigint, ackSeq: bigint, payload: Uint8Array) {
    this.processAck(ackSeq);
    if (seq === 0n) return;
    if (seq <= this.lastRecvSeq) {
      // Duplicate from mailbox or path-switch replay: acknowledge so sender trims its buffer.
      this.scheduleAck();
      return;
    }
    if (seq === this.lastRecvSeq + 1n) {
      this.lastRecvSeq = seq;
      this.deliverPayload(payload);
      while (!this.closed.aborted) {
        const next = this.pendingRecv.get(this.lastRecvSeq + 1n);
        if (!next) break;
        this.pendingRecv.delete(this.lastRecvSeq + 1n);
        this.pendingRecvBytes -= next.length;
        this.lastRecvSeq++;
        this.deliverPayload(next);
      }
      this.scheduleAck();
      return;
    }
    if (
      seq > this.lastRecvSeq + BigInt(MAX_REORDER_FRAMES) ||
      this.pendingRecv.size >= MAX_REORDER_FRAMES ||
      this.pendingRecvBytes + payload.length > MAX_REORDER_BYTES
    ) {
      this.options.onError?.("reorder_overflow");
      this.dispose("reorder_overflow");
      return;
    }
    if (!this.pendingRecv.has(seq)) {
      const copy = payload.slice();
      this.pendingRecv.set(seq, copy);
      this.pendingRecvBytes += copy.length;
    }
    this.scheduleAck();
  }

  private deliverPayload(payload: Uint8Array) {
    let value: unknown;
    try {
      value = JSON.parse(text(payload));
    } catch {
      this.options.onError?.("invalid_encrypted_message");
      this.dispose("invalid_encrypted_message");
      return;
    }
    const reserved = PortReservedMessageSchema.safeParse(value);
    if (reserved.success) {
      if (reserved.data.$pibot === "rpc.cancel") {
        for (const fn of [...this.cancelListeners]) this.safeDeliver(fn, reserved.data.id);
      } else {
        for (const fn of [...this.streamListeners]) this.safeDeliver(fn, reserved.data);
      }
      return;
    }
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.hasOwn(value, "$pibot")
    ) {
      this.options.onError?.("invalid_reserved_message");
      this.dispose("invalid_reserved_message");
      return;
    }
    if (!this.listeners.size) {
      this.queuedIncomingBytes += payload.length;
      if (this.queuedIncoming.length >= 64 || this.queuedIncomingBytes > 2 * 1024 * 1024) {
        this.dispose("receive_overflow");
        return;
      }
      this.queuedIncoming.push(value);
      return;
    }
    for (const fn of [...this.listeners]) this.safeDeliver(fn, value);
  }

  private armTtlTimer() {
    clearTimeout(this.ttlTimer);
    this.ttlTimer = setTimeout(() => {
      if (!this.closed.aborted && !this.isResumable()) this.dispose("resume_expired");
    }, this.ttlMs);
  }

  private clearSuspendTimer() {
    this.suspendedAt = undefined;
    clearTimeout(this.ttlTimer);
    this.ttlTimer = undefined;
  }

  dispose(reason = "closed") {
    if (this.closed.aborted) return;
    this.endCode ??= reason;
    this.clearSuspendTimer();
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    this.options.signal.removeEventListener("abort", this.onParentAbort);
    this.resumeKey.fill(0);
    for (const wire of [...this.wires.values()]) {
      wire.off();
      wire.transport.closed.removeEventListener("abort", wire.onAbort);
      wire.channel.dispose();
      try {
        wire.transport.close();
      } catch {
        /* Transport already closed. */
      }
    }
    this.wires.clear();
    this.suspendedRelayChannel?.dispose();
    this.suspendedRelayChannel = undefined;
    this.activeSlot = undefined;
    this.unacked.length = 0;
    this.unackedBytes = 0;
    this.pendingRecv.clear();
    this.pendingRecvBytes = 0;
    this.queuedIncoming.length = 0;
    this.queuedIncomingBytes = 0;
    this.lifetime.abort();
    for (const listener of [...this.closeListeners]) this.safeDeliver((fn) => fn(), listener);
    this.listeners.clear();
    this.cancelListeners.clear();
    this.streamListeners.clear();
    this.closeListeners.clear();
    this.controlListeners.clear();
  }
}
