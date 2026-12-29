import type { Port } from "@pibot/protocol-base";
import { LinkError, type RandomBytes } from "../core/bytes.ts";
import type { NoiseChannel } from "../noise/channel.ts";
import {
  ROOM_PERIOD_MS,
  ROOM_PREJOIN_MS,
  ROOM_ROTATION_WINDOW_MS,
  roomPeriod,
} from "../room/ticket.ts";
import { CAP_ICE_RESTART } from "./capabilities.ts";
import { NoiseHandshakeError } from "./handshake.ts";
import { pathDelay } from "./path-control.ts";
import {
  KEEPALIVE_DEAD_MS,
  KEEPALIVE_MS,
  KeepaliveSchema,
  PATH_BYE_REASONS,
  type PathByeReason,
  type PathEvent,
  type PathKind,
} from "./path-keepalive.ts";
import type { BinaryTransport } from "./port.ts";
import {
  parseRestartSignal,
  ResumableDirectProbes,
  type ResumableDirectWire,
  ResumableSignalingBridge,
} from "./resumable-direct.ts";
import { ResumableSession, type WireSlot } from "./resumable-session.ts";
import {
  buildResumeRej,
  isResumeReq,
  isSessionDataFrame,
  parseResumeReq,
  ResumeRejectedError,
} from "./resume-protocol.ts";
import {
  DirectConnectionError,
  type DirectDiagnosticSink,
  type DirectFailure,
  DirectSkipped,
  emitDirectDiagnostic,
} from "./rtc-diagnostics.ts";
import {
  MAX_RTT_SAMPLE_MS,
  monotonicNow,
  type PathLatency,
  pathLatencyEqual,
  RttTracker,
} from "./rtt.ts";
import type { DirectRole } from "./upgrade.ts";

export interface ResumableRelayWire {
  transport: BinaryTransport;
  period?: number;
  close(): Promise<void>;
  probe?(timeoutMs?: number): Promise<boolean>;
  reason?(): string | undefined;
  onRtt?(listener: (sampleMs: number) => void): () => void;
  onPresence?(listener: (online: boolean) => void): () => void;
  onMailboxDropped?(listener: () => void): () => void;
}

export interface ResumablePathState {
  path: "relay" | "direct";
  kind?: PathKind;
  ipv6?: true;
  suspended: boolean;
  /** True when the peer has already been silent past KEEPALIVE_DEAD_MS (no extra offline grace needed). */
  stale?: true;
}

export interface ResumablePathSessionOptions {
  role: DirectRole;
  channel: NoiseChannel;
  relay?: ResumableRelayWire;
  /** Optional: session started on direct/LAN first, with relay attached as standby afterwards. */
  initialDirect?: ResumableDirectWire;
  random: RandomBytes;
  signal: AbortSignal;
  /** Opens a fresh relay room transport (without running Noise) for 1-RTT resume or rotation. */
  openRelay(signal: AbortSignal, period?: number): Promise<ResumableRelayWire>;
  /** Negotiates a direct WebRTC wire over the signaling Port on the relay control channel. */
  direct?(port: Port, signal: AbortSignal): Promise<ResumableDirectWire>;
  onDiagnostic?: DirectDiagnosticSink;
  onEvent?(event: PathEvent): void;
  onPeerFreshHandshake?(firstFrame: Uint8Array, transport: BinaryTransport): boolean;
  ttlMs?: number;
  now?(): number;
}

const UPGRADE_RETRY_MS = [5_000, 30_000, 60_000, 120_000, 300_000] as const;
const QUICK_RETRY_LIMIT = 6;
const ICE_RESTART_TIMEOUT_MS = 10_000;
/** What a phone relay room rejects with when it opened but the computer never joined. */
const ROOM_EMPTY_ERROR = "remote_room_empty";
const ROOM_EMPTY_LIMIT = 2;

/**
 * Multi-path session orchestrator over ResumableSession:
 * - Keeps the business Port stable across transport drops, 1-RTT resumes, and relay <-> direct switches.
 * - Keeps relay open in warm standby while direct is active so direct drops fail over in 0 ms.
 * - Attempts in-place WebRTC ICE restart on network change before rebuilding from scratch.
 * - Rotates across UTC midnight via 1-RTT resume on the next day's room.
 */
export class ResumablePathSession {
  readonly session: ResumableSession;
  readonly port: Port;
  readonly closed: AbortSignal;

  private readonly now: () => number;
  private readonly lifetime = new AbortController();
  private relay?: ResumableRelayWire;
  private direct?: ResumableDirectWire;
  private relayHeard = Date.now();
  private directHeard = Date.now();
  private relayOffs: (() => void)[] = [];
  private relayRtt = new RttTracker();
  private relayHopRtt = new RttTracker();
  private directRtt = new RttTracker();
  private lastLatency?: PathLatency;
  private pendingRelayProbes = new Map<number, number>();
  private pendingDirectProbes = new Map<number, number>();
  private probeSeq = 0;
  /** Newest probe the peer answered, and since when one has gone unanswered, per wire. */
  private answeredProbe: Record<WireSlot, number> = { relay: 0, direct: 0 };
  private unansweredSince: Partial<Record<WireSlot, number>> = {};
  private ticks = 1;
  private keepalive?: ReturnType<typeof setInterval>;
  private externalClock = false;

  private signaling: ResumableSignalingBridge;
  private probes = new ResumableDirectProbes();
  private upgradeAttempt?: AbortController;
  private upgradeTimer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private quickRetries = 0;
  private directFailure?: DirectFailure;

  private relayReconnecting = false;
  private relayWake = new AbortController();
  /** Wall-clock deadline of the current reconnect backoff so native background ticks can wake it. */
  private relayRetryAt?: number;
  private manualSuspended = false;
  /** Responder / relay-only peer absence reported by the relay or peer background suspend. */
  private peerAbsent = false;
  private suspendedSince?: number;
  private suspendReason = "relay_lost";
  private rotating = false;
  private rotateTimer?: ReturnType<typeof setTimeout>;

  private iceRestarting?: AbortController;
  private iceRestartId = 0;
  private iceRestartResolve?: (answer: string) => void;
  private offRestartCandidates?: () => void;

  private stateListeners = new Set<(state: ResumablePathState) => void>();
  private failureListeners = new Set<(reason: DirectFailure | undefined) => void>();
  private latencyListeners = new Set<(latency: PathLatency) => void>();
  private closing?: Promise<void>;

  constructor(private readonly options: ResumablePathSessionOptions) {
    this.now = options.now ?? Date.now;
    const initialSlot: WireSlot = options.initialDirect ? "direct" : "relay";
    const initialTransport = options.initialDirect?.transport ?? options.relay?.transport;
    if (!initialTransport) throw new LinkError("path_closed");
    this.session = new ResumableSession({
      role: options.role,
      channel: options.channel,
      transport: initialTransport,
      initialSlot,
      random: options.random,
      signal: AbortSignal.any([options.signal, this.lifetime.signal]),
      ttlMs: options.ttlMs,
      now: this.now,
      onControl: (slot, msg) => this.handleControl(slot, msg),
      onWireLost: (slot, reason, failedOverTo) => this.handleWireLost(slot, reason, failedOverTo),
      onResumed: (info) => this.handleResumed(info),
      onPeerFreshHandshake: options.onPeerFreshHandshake,
    });
    this.port = this.session.port;
    this.closed = this.session.closed;

    this.signaling = new ResumableSignalingBridge(
      (msg) => this.session.sendControl("relay", msg),
      () => {
        if (options.role === "responder") void this.upgradeDirect();
      },
      () => !!options.direct && !this.direct,
    );

    if (options.initialDirect) {
      this.direct = options.initialDirect;
      this.directHeard = this.now();
    } else if (options.relay) {
      this.bindRelayMeta(options.relay);
    }

    const onClosed = () => {
      clearInterval(this.keepalive);
      clearTimeout(this.upgradeTimer);
      clearTimeout(this.rotateTimer);
      this.upgradeAttempt?.abort();
      this.iceRestarting?.abort();
      this.offRestartCandidates?.();
      this.probes.dispose();
      // Both owner.close() and a parent abort dispose the session synchronously. Capture the
      // remaining owners before clearing metadata. A fresh handshake already owns its relay.
      const relay = this.endReason() === "peer_restarted" ? undefined : this.relay;
      const direct = this.direct;
      this.clearRelayMeta();
      this.direct = undefined;
      this.stateListeners.clear();
      this.failureListeners.clear();
      this.latencyListeners.clear();
      this.closing = Promise.allSettled([relay?.close(), direct?.close()]).then(() => {});
    };
    if (this.closed.aborted) {
      onClosed();
      return;
    }
    this.closed.addEventListener("abort", onClosed, { once: true });

    this.startKeepalive();
    if (options.role === "initiator" && options.direct && !options.initialDirect) {
      this.scheduleUpgrade(500);
    }
    if (options.initialDirect) {
      // Establish a warm-standby relay in the background when the session starts on direct/LAN.
      void this.ensureRelayLoop();
    }
  }

  get sessionIdHex() {
    return this.session.sessionIdHex;
  }

  endReason() {
    return this.session.endReason();
  }

  pathState(): ResumablePathState {
    const active = this.session.activeWire();
    if (active === "direct" && this.direct) {
      return {
        path: "direct",
        ...(this.direct.pathKind ? { kind: this.direct.pathKind } : {}),
        ...(this.direct.pathIpv6 ? { ipv6: true as const } : {}),
        suspended: false,
      };
    }
    const suspended = active === undefined || this.manualSuspended || this.peerAbsent;
    const stale =
      suspended && this.now() - Math.max(this.relayHeard, this.directHeard) >= KEEPALIVE_DEAD_MS;
    return {
      path: "relay",
      suspended,
      ...(stale ? { stale: true as const } : {}),
    };
  }

  onPathState(listener: (state: ResumablePathState) => void) {
    this.stateListeners.add(listener);
    this.safeCall(() => listener(this.pathState()));
    return () => this.stateListeners.delete(listener);
  }

  onDirectFailure(listener: (reason: DirectFailure | undefined) => void) {
    this.failureListeners.add(listener);
    this.safeCall(() => listener(this.directFailure));
    return () => this.failureListeners.delete(listener);
  }

  latency(): PathLatency {
    const relayServer = this.relayHopRtt.snapshot();
    const relay = this.relayRtt.snapshot() ?? relayServer;
    const direct = this.directRtt.snapshot();
    const active = this.session.activeWire() === "direct" ? direct : relay;
    return {
      ...(active ? { active } : {}),
      ...(relay ? { relay } : {}),
      ...(direct ? { direct } : {}),
      ...(relayServer ? { relayServer } : {}),
    };
  }

  onLatency(listener: (latency: PathLatency) => void) {
    this.latencyListeners.add(listener);
    this.safeCall(() => listener(this.latency()));
    return () => this.latencyListeners.delete(listener);
  }

  setExternalClock(active: boolean) {
    this.externalClock = active;
  }

  pulse() {
    if (this.closed.aborted) return;
    this.tick();
    // React Native suspends JS setTimeout while backgrounded (e.g. while operating another app).
    // Native ticks wake the relay retry loop once its wall-clock backoff has elapsed.
    if (this.manualSuspended || this.session.hasWire("relay")) return;
    if (this.relayReconnecting) {
      if (this.relayRetryAt !== undefined && this.now() >= this.relayRetryAt) {
        this.wakeRelayLoop();
      }
    } else {
      void this.ensureRelayLoop();
    }
  }

  /** Responder: accepts a 1-RTT resume arriving on a newly opened relay room transport. */
  acceptExternalResume(reqFrame: Uint8Array, nextRelay: ResumableRelayWire) {
    const result = this.session.acceptResume(reqFrame, nextRelay.transport);
    if (result.ok) {
      this.bindRelayMeta(nextRelay);
      this.relayHeard = this.now();
    }
    return result;
  }

  /** Initiator: suspends physical transports (e.g. app backgrounded) while keeping session alive. */
  async suspend(reason: PathByeReason = "background") {
    if (this.closed.aborted || this.manualSuspended) return;
    this.manualSuspended = true;
    this.suspendReason = reason === "background" ? "app_backgrounded" : reason;
    this.suspendedSince ??= this.now();
    this.upgradeAttempt?.abort();
    this.iceRestarting?.abort();
    clearTimeout(this.upgradeTimer);
    clearTimeout(this.rotateTimer);
    this.session.sendControl("relay", {
      jsonrpc: "2.0",
      method: "link.keepalive",
      params: { bye: reason, suspend: 1 },
    });
    const oldRelay = this.relay;
    const oldDirect = this.direct;
    this.direct = undefined;
    this.session.detachWire("direct", this.suspendReason);
    this.session.detachWire("relay", this.suspendReason);
    this.clearRelayMeta();
    this.emitState();
    await Promise.allSettled([oldRelay?.close(), oldDirect?.close()]);
  }

  /** Initiator: resumes a manually suspended session (e.g. phone returning from background). */
  resumeFromSuspend() {
    if (this.closed.aborted) return;
    if (!this.session.isResumable()) {
      this.session.dispose("resume_expired");
      return;
    }
    this.manualSuspended = false;
    this.wakeRelayLoop();
    void this.ensureRelayLoop();
  }

  /**
   * Proactively verifies the active path and standby relay after host wake or foreground return.
   * Only the answer to this probe counts: a wire can keep delivering what the peer sends while
   * nothing sent here arrives (phone test: requests reached the computer 51 s late, and the phone
   * called that link healthy because the computer's own events still came in).
   */
  async probe(timeoutMs = 3000): Promise<boolean> {
    if (this.closed.aborted || this.manualSuspended) return false;
    const slot = this.session.activeWire();
    if (!slot) {
      this.wakeRelayLoop();
      return false;
    }
    const seq = this.sendProbe(slot);
    const deadline = this.now() + timeoutMs;
    while (!this.closed.aborted && this.now() < deadline) {
      if (seq !== undefined && this.answeredProbe[slot] >= seq) return true;
      await pathDelay(this.closed, 50);
    }
    if (!this.closed.aborted) {
      if (slot === "direct") this.retireDirect("probe_timeout");
      else this.session.detachWire("relay", "probe_timeout");
    }
    return false;
  }

  /** Host wake or network change on desktop/mobile: verify paths, resume relay, ICE restart direct. */
  async recover(reason: "wake" | "network_change") {
    if (this.closed.aborted || this.manualSuspended) return;
    if (reason === "network_change") {
      await this.networkChanged();
      return;
    }
    const alive = await this.probe(3000);
    if (!alive && !this.closed.aborted) this.wakeRelayLoop();
    if (this.session.hasWire("relay") && this.relay?.probe) {
      const relayOk = await this.relay.probe(3000).catch(() => false);
      if (!relayOk && !this.closed.aborted) this.session.detachWire("relay", "probe_timeout");
    }
  }

  /**
   * Network change handler: keeps the resumable session alive instead of tearing it down.
   * 1. Fails over active direct traffic to warm-standby relay (or triggers 1-RTT relay resume).
   * 2. Attempts in-place WebRTC ICE restart on the existing peer once relay signaling is live.
   * 3. Switches seamlessly back to direct if ICE restart succeeds, else stays on relay and retries.
   */
  async networkChanged() {
    if (this.closed.aborted || this.manualSuspended) return;
    this.retries = 0;
    this.quickRetries = 0;
    this.suspendReason = "network_change";
    const hadDirect = !!this.direct && !this.direct.transport.closed.aborted;
    const started = this.now();
    if (this.session.activeWire() === "direct" && this.session.hasWire("relay")) {
      this.session.switchActive("relay", true);
      this.emitEvent({
        event: "path_switch",
        from: "direct",
        to: "relay",
        reason: "network_change",
        ms: Math.max(0, this.now() - started),
      });
      this.emitState();
      this.emitLatency();
    }
    // Proactively reconnect the relay socket on the new interface via 1-RTT resume without
    // bouncing active traffic back onto a stale direct wire before ICE restart proves it.
    if (this.options.role === "initiator") {
      const oldRelay = this.relay;
      this.session.detachWire("relay", "network_change", false);
      this.clearRelayMeta();
      await oldRelay?.close().catch(() => {});
      this.wakeRelayLoop();
      void this.ensureRelayLoop();
      if (
        hadDirect &&
        this.direct?.ice?.restartOffer &&
        (this.session.capabilities & CAP_ICE_RESTART) !== 0
      ) {
        void this.attemptIceRestart();
      }
    } else if (this.relay?.probe) {
      const ok = await this.relay.probe(2000).catch(() => false);
      if (!ok && !this.closed.aborted) this.session.detachWire("relay", "network_change", false);
    }
  }

  retryDirectNow() {
    if (this.closed.aborted || this.direct || this.upgradeAttempt) return;
    this.retries = 0;
    this.quickRetries = 0;
    this.scheduleUpgrade(0);
  }

  async close(reason?: PathByeReason) {
    if (reason && !this.closed.aborted) {
      this.session.sendControl("relay", {
        jsonrpc: "2.0",
        method: "link.keepalive",
        params: { bye: reason },
      });
      if (this.session.hasWire("direct")) {
        this.session.sendControl("direct", {
          jsonrpc: "2.0",
          method: "link.keepalive",
          params: { bye: reason },
        });
      }
    }
    this.manualSuspended = false;
    this.lifetime.abort();
    this.session.dispose(reason ?? "closed");
    return this.closing;
  }

  private bindRelayMeta(relay: ResumableRelayWire) {
    this.clearRelayMeta();
    this.relay = relay;
    this.relayHeard = this.now();
    this.unansweredSince.relay = undefined;
    if (relay.onRtt) {
      this.relayOffs.push(
        relay.onRtt((ms) => {
          if (this.closed.aborted || this.relay !== relay) return;
          this.relayHopRtt.record(ms);
          this.emitLatency();
        }),
      );
    }
    if (relay.onPresence) {
      this.relayOffs.push(
        relay.onPresence((online) => {
          if (this.closed.aborted || this.relay !== relay) return;
          if (!online) {
            this.suspendReason = "peer_gone";
            this.suspendedSince ??= this.now();
            this.session.notePeerAbsent();
            if (!this.peerAbsent) {
              this.peerAbsent = true;
              this.emitState();
            }
          } else {
            this.session.notePeerPresent();
            this.peerReturned();
          }
        }),
      );
    }
    if (relay.onMailboxDropped) {
      this.relayOffs.push(
        relay.onMailboxDropped(() => {
          if (this.closed.aborted || this.relay !== relay) return;
          this.emitEvent({ event: "mailbox_dropped" });
        }),
      );
    }
    this.scheduleRotation();
  }

  private clearRelayMeta() {
    clearTimeout(this.rotateTimer);
    this.rotateTimer = undefined;
    for (const off of this.relayOffs.splice(0)) off();
    this.relay = undefined;
  }

  private handleWireLost(slot: WireSlot, reason: string, failedOverTo: WireSlot | undefined) {
    if (this.closed.aborted) return;
    if (slot === "direct") {
      const oldDirect = this.direct;
      const directReason = oldDirect?.reason?.() ?? reason;
      this.direct = undefined;
      this.directRtt.reset();
      this.pendingDirectProbes.clear();
      this.offRestartCandidates?.();
      this.offRestartCandidates = undefined;
      this.iceRestarting?.abort();
      void oldDirect?.close().catch(() => {});
      this.emitEvent({ event: "path_lost", path: "direct", reason: directReason });
      if (failedOverTo === "relay") {
        this.emitEvent({
          event: "path_switch",
          from: "direct",
          to: "relay",
          reason: directReason,
          ms: 0,
        });
        this.setFailure("channel_failed");
      } else {
        this.suspendReason = directReason;
        this.suspendedSince ??= this.now();
      }
      this.emitState();
      this.emitLatency();
      if (!this.manualSuspended && this.options.role === "initiator") {
        if (!failedOverTo) void this.ensureRelayLoop();
        this.scheduleUpgrade();
      }
      return;
    }

    const relayReason = this.relay?.reason?.() ?? reason;
    const oldRelay = this.relay;
    this.clearRelayMeta();
    this.relayRtt.reset();
    this.relayHopRtt.reset();
    this.pendingRelayProbes.clear();
    void oldRelay?.close().catch(() => {});
    this.emitEvent({ event: "path_lost", path: "relay", reason: relayReason });
    if (!failedOverTo) {
      this.suspendReason = relayReason;
      this.suspendedSince ??= this.now();
    }
    this.emitState();
    this.emitLatency();
    if (!this.manualSuspended) {
      void this.ensureRelayLoop();
    }
  }

  private handleResumed(info: {
    replayedTx: number;
    mailboxRx: number;
    ms: number;
    standby: boolean;
  }) {
    const recoveryMs =
      this.suspendedSince !== undefined ? Math.max(0, this.now() - this.suspendedSince) : info.ms;
    this.suspendedSince = undefined;
    this.peerAbsent = false;
    this.relayHeard = this.now();
    if (!info.standby) {
      this.emitEvent({
        event: "resumed",
        path: "relay",
        reason: this.suspendReason,
        ms: recoveryMs,
        replayedTx: info.replayedTx,
        ...(info.mailboxRx ? { mailboxRx: info.mailboxRx } : {}),
      });
    }
    this.emitState();
    this.emitLatency();
    if (this.options.role === "initiator" && !this.direct && !this.upgradeAttempt) {
      this.scheduleUpgrade(1000);
    }
  }

  private wakeRelayLoop() {
    this.relayWake.abort();
    this.relayWake = new AbortController();
  }

  private async ensureRelayLoop() {
    if (this.relayReconnecting || this.closed.aborted || this.manualSuspended) return;
    this.relayReconnecting = true;
    let delay = 0;
    let absent = 0;
    try {
      while (!this.closed.aborted && !this.manualSuspended && !this.session.hasWire("relay")) {
        if (!this.session.isResumable()) {
          this.session.dispose("resume_expired");
          break;
        }
        if (delay > 0) {
          this.relayRetryAt = this.now() + delay;
          await pathDelay(AbortSignal.any([this.closed, this.relayWake.signal]), delay);
          this.relayRetryAt = undefined;
          if (this.closed.aborted || this.manualSuspended || this.session.hasWire("relay")) break;
        }
        const attempt = new AbortController();
        const signal = AbortSignal.any([this.closed, attempt.signal]);
        let nextRelay: ResumableRelayWire | undefined;
        try {
          nextRelay = await this.options.openRelay(signal);
          if (this.closed.aborted || this.manualSuspended) {
            await nextRelay.close().catch(() => {});
            break;
          }
          if (this.options.role === "initiator") {
            const standbyOnly =
              this.session.activeWire() === "direct" && this.session.hasWire("direct");
            await this.session.resumeAsInitiator(nextRelay.transport, signal, { standbyOnly });
            this.bindRelayMeta(nextRelay);
            delay = 0;
            break;
          }
          const outcome = await this.waitResponderResume(nextRelay, signal);
          if (outcome === "resumed") {
            delay = 0;
            break;
          }
          if (outcome === "fresh_handed_off") {
            // Fresh Noise IK handshake claimed the transport; retire this old resumable session.
            this.session.dispose("peer_restarted");
            break;
          }
          await nextRelay.close().catch(() => {});
          delay = 1000;
        } catch (error) {
          await nextRelay?.close().catch(() => {});
          if (error instanceof ResumeRejectedError) {
            // Peer restarted, credential expired, replay, or buffer overflow -> fall back to full reconnect.
            this.session.dispose(error.code);
            break;
          }
          // The relay answered and the computer was not in the room. Swallowed here, it kept a
          // phone saying "reconnecting" until the 10 min resume TTL after the computer quit
          // (phone test 2026-12-11, 200+ s). Twice in a row with no live path is definite (a
          // computer changing networks rejoins within one presence wait); a live direct/LAN
          // path only lacks its standby relay and is left alone.
          absent = error instanceof Error && error.message === ROOM_EMPTY_ERROR ? absent + 1 : 0;
          if (
            this.options.role === "initiator" &&
            absent >= ROOM_EMPTY_LIMIT &&
            this.session.isSuspended()
          ) {
            this.session.dispose("room_empty");
            break;
          }
          delay = delay === 0 ? 1000 : Math.min(15_000, delay * 2);
        }
      }
    } finally {
      this.relayRetryAt = undefined;
      this.relayReconnecting = false;
    }
  }

  private waitResponderResume(
    candidate: ResumableRelayWire,
    signal: AbortSignal,
  ): Promise<"resumed" | "fresh_handed_off" | "closed"> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: "resumed" | "fresh_handed_off" | "closed") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        signal.removeEventListener("abort", onAbort);
        candidate.transport.closed.removeEventListener("abort", onAbort);
        resolve(result);
      };
      const onAbort = () => finish("closed");
      const off = candidate.transport.subscribe((frame) => {
        if (settled || isSessionDataFrame(frame)) return;
        if (isResumeReq(frame)) {
          const parsed = parseResumeReq(frame);
          const result = this.acceptExternalResume(frame, candidate);
          if (result.ok) {
            finish("resumed");
            return;
          }
          if (parsed) {
            try {
              candidate.transport.send(buildResumeRej(parsed.sessionId, result.reason));
            } catch {
              finish("closed");
            }
          }
          return;
        }
        // Non-resume binary frame from peer means it started a fresh Noise IK handshake.
        if (this.options.onPeerFreshHandshake?.(frame, candidate.transport)) {
          finish("fresh_handed_off");
        } else {
          finish("closed");
        }
      });
      const timer = setTimeout(() => finish("closed"), 60_000);
      signal.addEventListener("abort", onAbort, { once: true });
      candidate.transport.closed.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted || candidate.transport.closed.aborted) onAbort();
    });
  }

  private startKeepalive() {
    this.keepalive = setInterval(() => {
      if (!this.externalClock) this.tick();
    }, KEEPALIVE_MS);
    this.emitEvent({ event: "keepalive_on" });
    this.sendProbe(this.options.initialDirect ? "direct" : "relay");
  }

  private sendProbe(slot: WireSlot): number | undefined {
    if (!this.session.hasWire(slot)) return undefined;
    const map = slot === "direct" ? this.pendingDirectProbes : this.pendingRelayProbes;
    const now = monotonicNow();
    for (const [seq, sentAt] of map) if (now - sentAt > MAX_RTT_SAMPLE_MS) map.delete(seq);
    while (map.size >= 4) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    const seq = ++this.probeSeq;
    map.set(seq, now);
    if (
      !this.session.sendControl(slot, {
        jsonrpc: "2.0",
        method: "link.keepalive",
        params: { probe: true, seq, rotate: 1 },
      })
    ) {
      map.delete(seq);
      return undefined;
    }
    this.unansweredSince[slot] ??= this.now();
    return seq;
  }

  /** Probes sent while the peer was away had nobody to answer them, so they prove nothing now. */
  private peerReturned() {
    if (!this.peerAbsent) return;
    this.peerAbsent = false;
    this.relayHeard = this.now();
    this.unansweredSince.relay = undefined;
    this.emitState();
  }

  /** Nothing heard, or the peer is heard but has not answered: sending no longer gets through. */
  private wireDead(slot: WireSlot, now: number): string | undefined {
    if (now - (slot === "direct" ? this.directHeard : this.relayHeard) > KEEPALIVE_DEAD_MS)
      return "heartbeat_timeout";
    const since = this.unansweredSince[slot];
    return since !== undefined && now - since > KEEPALIVE_DEAD_MS ? "probe_timeout" : undefined;
  }

  private tick() {
    if (this.closed.aborted || this.manualSuspended) return;
    const now = this.now();
    const probe = this.ticks++ % 3 === 0;
    if (this.session.hasWire("direct")) {
      const dead = this.wireDead("direct", now);
      if (dead) this.retireDirect(dead);
      else if (probe) this.sendProbe("direct");
      else
        this.session.sendControl("direct", {
          jsonrpc: "2.0",
          method: "link.keepalive",
          params: { rotate: 1 },
        });
    }
    if (this.session.hasWire("relay")) {
      // Only enforce keepalive dead timer on relay while peer is present (not waiting in mailbox mode).
      const dead =
        this.session.isSuspended() || this.peerAbsent ? undefined : this.wireDead("relay", now);
      if (dead) {
        if (this.session.activeWire() === "relay") this.session.detachWire("relay", dead);
      } else if (probe) {
        this.sendProbe("relay");
      } else {
        this.session.sendControl("relay", {
          jsonrpc: "2.0",
          method: "link.keepalive",
          params: { rotate: 1 },
        });
      }
    }
  }

  private handleControl(slot: WireSlot, message: Record<string, unknown>) {
    const now = this.now();
    if (slot === "direct") this.directHeard = now;
    else {
      this.relayHeard = now;
      if (this.peerAbsent && message.method !== "link.keepalive") {
        this.session.notePeerPresent();
        this.peerReturned();
      }
    }

    if (message.method === "link.keepalive") {
      const parsed = KeepaliveSchema.safeParse(message);
      if (!parsed.success) return;
      const params = parsed.data.params;
      if (params?.probe) {
        this.session.sendControl(slot, {
          jsonrpc: "2.0",
          method: "link.keepalive",
          params: { ...(params.seq !== undefined ? { ack: params.seq } : {}), rotate: 1 },
        });
      } else if (params?.ack !== undefined) {
        this.answeredProbe[slot] = Math.max(this.answeredProbe[slot], params.ack);
        this.unansweredSince[slot] = undefined;
        const map = slot === "direct" ? this.pendingDirectProbes : this.pendingRelayProbes;
        const sentAt = map.get(params.ack);
        if (sentAt !== undefined) {
          map.delete(params.ack);
          const sample = monotonicNow() - sentAt;
          if (slot === "direct") this.directRtt.record(sample);
          else this.relayRtt.record(sample);
          this.emitLatency();
        }
      }
      if (params?.retryDirect) this.retryDirectNow();
      const rawParams = (message.params ?? {}) as { suspend?: unknown };
      if (params?.bye) {
        if (rawParams.suspend === 1 && params.bye === "background") {
          // Peer suspended for background: keep resumable session alive for 10 min TTL.
          this.suspendReason = "peer_background";
          this.suspendedSince ??= this.now();
          this.session.notePeerAbsent();
          if (!this.peerAbsent) {
            this.peerAbsent = true;
            this.emitState();
          }
          return;
        }
        const safe = (PATH_BYE_REASONS as readonly string[]).includes(params.bye)
          ? params.bye
          : "closed";
        this.session.dispose(`peer_${safe}`);
      }
      return;
    }

    if (slot === "direct") {
      if (
        this.probes.receive(message, (reply) => {
          this.session.sendControl("direct", reply);
        })
      )
        return;
      if (message.method === "link.path.use") {
        const target = (message.params as { path?: unknown } | undefined)?.path;
        if (target === "direct" && this.session.hasWire("direct")) {
          const prev = this.session.activeWire();
          this.session.switchActive("direct", false);
          if (prev && prev !== "direct") {
            this.emitEvent({
              event: "path_switch",
              from: prev,
              to: "direct",
              reason: "peer_direct_ready",
              ms: 0,
              ...(this.direct?.pathKind ? { kind: this.direct.pathKind } : {}),
            });
          }
          this.emitState();
          this.emitLatency();
        }
        return;
      }
    }

    if (slot === "relay") {
      if (message.method === "link.relay.open" && this.options.role === "responder") {
        const nextPeriod = (message.params as { period?: unknown } | undefined)?.period;
        if (
          typeof nextPeriod === "number" &&
          Number.isSafeInteger(nextPeriod) &&
          nextPeriod <= roomPeriod(this.now()) + 2
        )
          void this.acceptRelayRotation(nextPeriod);
        return;
      }
      if (message.method === "link.path.use") {
        const target = (message.params as { path?: unknown } | undefined)?.path;
        if (target === "relay" && this.session.hasWire("relay")) {
          const prev = this.session.activeWire();
          this.session.switchActive("relay", true);
          if (prev && prev !== "relay") {
            this.emitEvent({
              event: "path_switch",
              from: prev,
              to: "relay",
              reason: "peer_fallback",
              ms: 0,
            });
          }
          this.emitState();
          this.emitLatency();
        }
        return;
      }
      const restart = parseRestartSignal(message);
      if (restart) {
        void this.handleRestartSignal(restart);
        return;
      }
      this.signaling.receive(message);
    }
  }

  private scheduleUpgrade(ms?: number) {
    if (ms === undefined && this.upgradeTimer !== undefined) return;
    clearTimeout(this.upgradeTimer);
    if (
      this.closed.aborted ||
      this.manualSuspended ||
      !this.options.direct ||
      this.options.role !== "initiator" ||
      this.direct
    )
      return;
    const delay =
      ms ?? (UPGRADE_RETRY_MS[Math.min(this.retries++, UPGRADE_RETRY_MS.length - 1)] as number);
    this.upgradeTimer = setTimeout(() => {
      this.upgradeTimer = undefined;
      void this.upgradeDirect();
    }, delay);
  }

  private async upgradeDirect() {
    if (
      this.closed.aborted ||
      this.manualSuspended ||
      this.upgradeAttempt ||
      this.direct ||
      !this.options.direct ||
      !this.session.hasWire("relay")
    )
      return;
    const attempt = new AbortController();
    this.upgradeAttempt = attempt;
    const signal = AbortSignal.any([this.closed, attempt.signal]);
    const started = this.now();
    let wire: ResumableDirectWire | undefined;
    try {
      wire = await this.options.direct(this.signaling.port(), signal);
      this.emitEvent({
        event: "direct_ready",
        ms: this.now() - started,
        ...(wire.pathKind ? { kind: wire.pathKind } : {}),
      });
      if (signal.aborted) {
        await wire.close().catch(() => {});
        return;
      }
      this.direct = wire;
      this.directHeard = this.now();
      this.unansweredSince.direct = undefined;
      this.directRtt.reset();
      this.session.attachDirectWire(wire.transport, wire.channel);
      if (this.options.role === "initiator") {
        await this.probes.run(
          (msg) => this.session.sendControl("direct", msg),
          wire.transport.closed,
          signal,
        );
        signal.throwIfAborted();
        const prev = this.session.activeWire() ?? "relay";
        this.session.switchActive("direct", false);
        this.session.sendControl("direct", {
          jsonrpc: "2.0",
          method: "link.path.use",
          params: { path: "direct" },
        });
        this.emitEvent({
          event: "path_switch",
          from: prev,
          to: "direct",
          reason: "direct_upgrade",
          ms: Math.max(0, this.now() - started),
          ...(wire.pathKind ? { kind: wire.pathKind } : {}),
        });
        this.sendProbe("direct");
        this.emitState();
        this.emitLatency();
      }
      this.retries = 0;
      this.quickRetries = 0;
      this.setFailure(undefined);
    } catch (error) {
      if (wire && this.direct === wire) {
        this.retireDirect("probe_failed");
      } else {
        await wire?.close().catch(() => {});
      }
      if (error instanceof DirectSkipped) {
        this.setFailure(error.reason);
        return;
      }
      if (!signal.aborted) {
        const reason =
          error instanceof DirectConnectionError
            ? error.reason
            : error instanceof NoiseHandshakeError
              ? "noise_failed"
              : "switch_failed";
        this.setFailure(reason);
        if (!(error instanceof DirectConnectionError))
          emitDirectDiagnostic(this.options.onDiagnostic, {
            event: "failure",
            stage: error instanceof NoiseHandshakeError ? "noise" : "switch",
            reason,
          });
        if (
          error instanceof DirectConnectionError &&
          error.retrySoon &&
          this.quickRetries < QUICK_RETRY_LIMIT
        ) {
          this.quickRetries++;
          this.scheduleUpgrade(UPGRADE_RETRY_MS[0]);
        }
      }
    } finally {
      if (this.upgradeAttempt === attempt) this.upgradeAttempt = undefined;
      this.signaling.reset();
      if (!this.direct && this.options.role === "initiator") this.scheduleUpgrade();
    }
  }

  private retireDirect(reason: string) {
    if (!this.direct) return;
    if (this.session.hasWire("relay")) {
      this.session.sendControl("relay", {
        jsonrpc: "2.0",
        method: "link.path.use",
        params: { path: "relay" },
      });
    }
    this.session.detachWire("direct", reason);
  }

  private async attemptIceRestart() {
    this.iceRestarting?.abort();
    const attempt = new AbortController();
    this.iceRestarting = attempt;
    const signal = AbortSignal.any([
      this.closed,
      attempt.signal,
      AbortSignal.timeout(ICE_RESTART_TIMEOUT_MS),
    ]);
    const started = this.now();
    const id = ++this.iceRestartId;
    try {
      // Wait briefly for relay to resume on the new network so ICE restart signaling can cross it.
      while (!signal.aborted && !this.session.hasWire("relay")) {
        await pathDelay(signal, 100);
      }
      signal.throwIfAborted();
      const direct = this.direct;
      if (!direct?.ice?.restartOffer || direct.transport.closed.aborted) return;
      this.offRestartCandidates?.();
      this.offRestartCandidates = direct.ice.onCandidate((candidate) => {
        if (!signal.aborted)
          this.session.sendControl("relay", {
            jsonrpc: "2.0",
            method: "link.direct.restart_candidate",
            params: { id, value: candidate },
          });
      });
      const answerPromise = new Promise<string>((resolve, reject) => {
        const abort = () => {
          if (this.iceRestartResolve === resolve) this.iceRestartResolve = undefined;
          reject(new LinkError("ice_restart_aborted"));
        };
        this.iceRestartResolve = resolve;
        signal.addEventListener("abort", abort, { once: true });
      });
      const offer = await direct.ice.restartOffer();
      signal.throwIfAborted();
      if (
        !this.session.sendControl("relay", {
          jsonrpc: "2.0",
          method: "link.direct.restart_offer",
          params: { id, value: offer },
        })
      )
        throw new LinkError("relay_unavailable");
      const answer = await answerPromise;
      signal.throwIfAborted();
      await direct.ice.acceptRestartAnswer(answer);
      // Verify the restarted ICE path carries traffic before switching back onto direct.
      await this.probes.run(
        (msg) => this.session.sendControl("direct", msg),
        direct.transport.closed,
        signal,
        true,
      );
      signal.throwIfAborted();
      if (this.direct !== direct || direct.transport.closed.aborted) return;
      const stats = await direct.stats?.().catch(() => undefined);
      if (stats?.kind) direct.pathKind = stats.kind;
      const prev = this.session.activeWire() ?? "relay";
      this.session.switchActive("direct", false);
      this.session.sendControl("direct", {
        jsonrpc: "2.0",
        method: "link.path.use",
        params: { path: "direct" },
      });
      this.emitEvent({
        event: "path_switch",
        from: prev,
        to: "direct",
        reason: "ice_restart",
        ms: Math.max(0, this.now() - started),
        ...(direct.pathKind ? { kind: direct.pathKind } : {}),
      });
      this.sendProbe("direct");
      this.emitState();
      this.emitLatency();
    } catch {
      // ICE restart could not recover on this network: retire old direct peer and fall back to normal retry.
      if (!this.closed.aborted && this.direct) this.retireDirect("ice_restart_failed");
    } finally {
      this.offRestartCandidates?.();
      this.offRestartCandidates = undefined;
      if (this.iceRestarting === attempt) this.iceRestarting = undefined;
    }
  }

  private async handleRestartSignal(signal: NonNullable<ReturnType<typeof parseRestartSignal>>) {
    const direct = this.direct;
    if (!direct?.ice || direct.transport.closed.aborted) return;
    try {
      if (signal.method === "link.direct.restart_offer" && this.options.role === "responder") {
        this.offRestartCandidates?.();
        const id = signal.params.id;
        this.offRestartCandidates = direct.ice.onCandidate((candidate) => {
          this.session.sendControl("relay", {
            jsonrpc: "2.0",
            method: "link.direct.restart_candidate",
            params: { id, value: candidate },
          });
        });
        const answer = await direct.ice.acceptRestartOffer(signal.params.value);
        this.session.sendControl("relay", {
          jsonrpc: "2.0",
          method: "link.direct.restart_answer",
          params: { id, value: answer },
        });
      } else if (
        signal.method === "link.direct.restart_answer" &&
        this.options.role === "initiator" &&
        signal.params.id === this.iceRestartId
      ) {
        const resolve = this.iceRestartResolve;
        this.iceRestartResolve = undefined;
        resolve?.(signal.params.value);
      } else if (signal.method === "link.direct.restart_candidate") {
        await direct.ice.addCandidate(signal.params.value);
      }
    } catch {
      /* Failed ICE restart leaves the warm-standby relay intact. */
    }
  }

  private scheduleRotation() {
    clearTimeout(this.rotateTimer);
    this.rotateTimer = undefined;
    if (this.closed.aborted || this.options.role !== "initiator") return;
    const period = this.relay?.period;
    if (period === undefined) return;
    const midnight = (period + 1) * ROOM_PERIOD_MS;
    const rotateAt = midnight - ROOM_PREJOIN_MS;
    const wait = Math.max(0, rotateAt - this.now());
    this.rotateTimer = setTimeout(
      () => {
        if (this.closed.aborted || !this.relay) return;
        const now = this.now();
        if (now < rotateAt) {
          this.scheduleRotation();
          return;
        }
        void this.rotateRelay(Math.max(period + 1, roomPeriod(now)));
      },
      Math.min(wait, 60_000),
    );
  }

  private async rotateRelay(nextPeriod: number) {
    if (this.rotating || this.closed.aborted || !this.relay) return;
    this.rotating = true;
    const started = this.now();
    const oldRelay = this.relay;
    let nextRelay: ResumableRelayWire | undefined;
    const attempt = AbortSignal.any([this.closed, AbortSignal.timeout(25_000)]);
    try {
      this.session.sendControl("relay", {
        jsonrpc: "2.0",
        method: "link.relay.open",
        params: { period: nextPeriod },
      });
      nextRelay = await this.options.openRelay(attempt, nextPeriod);
      const standbyOnly = this.session.activeWire() === "direct" && this.session.hasWire("direct");
      await this.session.resumeAsInitiator(nextRelay.transport, attempt, { standbyOnly });
      this.bindRelayMeta(nextRelay);
      this.emitEvent({
        event: "relay_rotated",
        ms: Math.max(0, this.now() - started),
        mode: standbyOnly ? "standby" : "active",
      });
      await oldRelay.close().catch(() => {});
    } catch {
      await nextRelay?.close().catch(() => {});
      // Backstop: if we pass the grace window without rotating, detach so resume loop joins the new day.
      const expireAt =
        ((oldRelay.period ?? roomPeriod(this.now())) + 1) * ROOM_PERIOD_MS +
        ROOM_ROTATION_WINDOW_MS -
        10_000;
      if (this.now() >= expireAt && this.relay === oldRelay) {
        this.session.detachWire("relay", "room_rotated");
      } else {
        this.rotateTimer = setTimeout(() => void this.rotateRelay(nextPeriod), 15_000);
      }
    } finally {
      this.rotating = false;
    }
  }

  private async acceptRelayRotation(nextPeriod: number) {
    if (this.rotating || this.closed.aborted) return;
    this.rotating = true;
    const started = this.now();
    const oldRelay = this.relay;
    const attempt = AbortSignal.any([this.closed, AbortSignal.timeout(25_000)]);
    let nextRelay: ResumableRelayWire | undefined;
    try {
      nextRelay = await this.options.openRelay(attempt, nextPeriod);
      const candidate = nextRelay;
      const accepted = await new Promise<{ ok: boolean; standby: boolean }>((resolve) => {
        let done = false;
        const finish = (value: { ok: boolean; standby: boolean }) => {
          if (done) return;
          done = true;
          off();
          attempt.removeEventListener("abort", onAbort);
          candidate.transport.closed.removeEventListener("abort", onAbort);
          resolve(value);
        };
        const onAbort = () => finish({ ok: false, standby: false });
        const off = candidate.transport.subscribe((frame) => {
          const result = this.acceptExternalResume(frame, candidate);
          if (result.ok) finish({ ok: true, standby: result.standby });
        });
        attempt.addEventListener("abort", onAbort, { once: true });
        candidate.transport.closed.addEventListener("abort", onAbort, { once: true });
        if (attempt.aborted || candidate.transport.closed.aborted) onAbort();
      });
      if (accepted.ok) {
        this.emitEvent({
          event: "relay_rotated",
          ms: Math.max(0, this.now() - started),
          mode: accepted.standby ? "standby" : "active",
        });
        await oldRelay?.close().catch(() => {});
      } else {
        await candidate.close().catch(() => {});
      }
    } catch {
      await nextRelay?.close().catch(() => {});
    } finally {
      this.rotating = false;
    }
  }

  private setFailure(reason: DirectFailure | undefined) {
    if (reason === this.directFailure || this.closed.aborted) return;
    this.directFailure = reason;
    for (const listener of [...this.failureListeners]) this.safeCall(() => listener(reason));
  }

  private emitState() {
    if (this.closed.aborted) return;
    const state = this.pathState();
    for (const listener of [...this.stateListeners]) this.safeCall(() => listener(state));
  }

  private emitLatency() {
    if (this.closed.aborted) return;
    const next = this.latency();
    if (pathLatencyEqual(this.lastLatency, next)) return;
    this.lastLatency = next;
    for (const listener of [...this.latencyListeners]) this.safeCall(() => listener(next));
  }

  private emitEvent(event: PathEvent) {
    this.safeCall(() => this.options.onEvent?.(event));
  }

  private safeCall(fn: () => void) {
    try {
      fn();
    } catch {
      /* Observer errors never interrupt switching or cleanup. */
    }
  }
}
