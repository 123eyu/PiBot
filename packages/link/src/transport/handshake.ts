import { EMPTY, LinkError } from "../core/bytes.ts";
import type { NoiseChannel } from "../noise/channel.ts";
import { type HandshakeOptions, NoiseHandshake } from "../noise/handshake.ts";
import { decodeCapabilities, encodeCapabilities } from "./capabilities.ts";
import type { BinaryTransport } from "./port.ts";
import {
  buildResumeRej,
  isResumeReq,
  isSessionDataFrame,
  parseResumeReq,
  type ResumeRejectReason,
} from "./resume-protocol.ts";

export type HandshakeFailurePhase =
  | "setup"
  | "read"
  | "write"
  | "finish"
  | "timeout"
  | "cancelled"
  | "transport_closed";

/** Fixed local diagnostics only; never retains the underlying crypto/native error or frames. */
export class NoiseHandshakeError extends LinkError {
  constructor(readonly phase: HandshakeFailurePhase) {
    super("handshake_failed");
  }
}

export interface EstablishNoiseOptions extends HandshakeOptions {
  signal: AbortSignal;
  timeoutMs?: number;
  /** Optional capability bitmask negotiated inside the authenticated Noise handshake payloads. */
  capabilities?: number;
  /** Responder only: first Noise IK message already read from the transport before handoff. */
  initialFrame?: Uint8Array;
}

// No business payload is released until both handshake messages have authenticated.
export function establishNoise(transport: BinaryTransport, options: EstablishNoiseOptions) {
  return new Promise<NoiseChannel>((resolve, reject) => {
    let handshake: NoiseHandshake;
    try {
      if (!options.psk && !options.remoteStatic) throw new LinkError("unknown_peer");
      handshake = new NoiseHandshake(options);
    } catch {
      transport.close();
      reject(new NoiseHandshakeError("setup"));
      return;
    }
    let finished = false;
    const cleanup = () => {
      clearTimeout(timer);
      off();
      options.signal.removeEventListener("abort", abort);
      transport.closed.removeEventListener("abort", abort);
    };
    const fail = (phase: HandshakeFailurePhase) => {
      if (finished) return;
      finished = true;
      cleanup();
      handshake.dispose();
      transport.close();
      reject(new NoiseHandshakeError(phase));
    };
    const abort = () => fail(options.signal.aborted ? "cancelled" : "transport_closed");
    const handleFrame = (frame: Uint8Array) => {
      if (finished) return;
      // Stray mailbox frames from a previous crashed session must not abort a fresh handshake.
      if (isSessionDataFrame(frame)) return;
      let phase: HandshakeFailurePhase = "read";
      try {
        const remotePayload = handshake.read(frame);
        const remote = decodeCapabilities(remotePayload);
        const negotiated =
          options.capabilities !== undefined ? (options.capabilities & remote.caps) >>> 0 : 0;
        phase = "write";
        if (options.role === "responder") {
          const responsePayload =
            options.capabilities !== undefined && remote.recognized
              ? encodeCapabilities(options.capabilities)
              : EMPTY;
          transport.send(handshake.write(responsePayload));
        }
        phase = "finish";
        const channel = handshake.finish(negotiated);
        finished = true;
        cleanup();
        transport.confirm?.();
        resolve(channel);
      } catch {
        fail(phase);
      }
    };
    const off = transport.subscribe(handleFrame);
    const timer = setTimeout(() => fail("timeout"), options.timeoutMs ?? 10_000);
    options.signal.addEventListener("abort", abort, { once: true });
    transport.closed.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted || transport.closed.aborted) {
      abort();
      return;
    }
    if (options.role === "initiator") {
      try {
        const initPayload =
          options.capabilities !== undefined ? encodeCapabilities(options.capabilities) : EMPTY;
        transport.send(handshake.write(initPayload));
      } catch {
        fail("write");
      }
    } else if (options.initialFrame) {
      handleFrame(options.initialFrame);
    }
  });
}

export type AcceptOrResumeResult<T> =
  | { kind: "fresh"; channel: NoiseChannel }
  | { kind: "resumed"; session: T; replayedTx: number };

/**
 * Responder entry point on a newly opened transport: accepts either a 1-RTT session resume request
 * or a fresh Noise IK handshake on the same socket. A rejected resume sends RESUME_REJ and stays
 * open for the peer's immediate fallback to a fresh Noise IK handshake on the same transport.
 */
export function acceptConnectionOrResume<T>(
  transport: BinaryTransport,
  options: Omit<EstablishNoiseOptions, "role"> & {
    onResume(
      reqFrame: Uint8Array,
      transport: BinaryTransport,
    ): { ok: true; session: T; replayedTx: number } | { ok: false; reason: ResumeRejectReason };
  },
): Promise<AcceptOrResumeResult<T>> {
  return new Promise<AcceptOrResumeResult<T>>((resolve, reject) => {
    let handshake: NoiseHandshake;
    try {
      if (!options.psk && !options.remoteStatic) throw new LinkError("unknown_peer");
      handshake = new NoiseHandshake({ ...options, role: "responder" });
    } catch {
      transport.close();
      reject(new NoiseHandshakeError("setup"));
      return;
    }
    let finished = false;
    const cleanup = () => {
      clearTimeout(timer);
      off();
      options.signal.removeEventListener("abort", abort);
      transport.closed.removeEventListener("abort", abort);
    };
    const fail = (phase: HandshakeFailurePhase) => {
      if (finished) return;
      finished = true;
      cleanup();
      handshake.dispose();
      transport.close();
      reject(new NoiseHandshakeError(phase));
    };
    const abort = () => fail(options.signal.aborted ? "cancelled" : "transport_closed");
    const handleFrame = (frame: Uint8Array) => {
      if (finished) return;
      if (isSessionDataFrame(frame)) return;
      if (isResumeReq(frame)) {
        const parsed = parseResumeReq(frame);
        if (!parsed) return fail("read");
        const result = options.onResume(frame, transport);
        if (result.ok) {
          finished = true;
          cleanup();
          handshake.dispose();
          transport.confirm?.();
          resolve({ kind: "resumed", session: result.session, replayedTx: result.replayedTx });
          return;
        }
        try {
          transport.send(buildResumeRej(parsed.sessionId, result.reason));
        } catch {
          fail("write");
        }
        return;
      }
      let phase: HandshakeFailurePhase = "read";
      try {
        const remotePayload = handshake.read(frame);
        const remote = decodeCapabilities(remotePayload);
        const negotiated =
          options.capabilities !== undefined ? (options.capabilities & remote.caps) >>> 0 : 0;
        phase = "write";
        const responsePayload =
          options.capabilities !== undefined && remote.recognized
            ? encodeCapabilities(options.capabilities)
            : EMPTY;
        transport.send(handshake.write(responsePayload));
        phase = "finish";
        const channel = handshake.finish(negotiated);
        finished = true;
        cleanup();
        transport.confirm?.();
        resolve({ kind: "fresh", channel });
      } catch {
        fail(phase);
      }
    };
    const off = transport.subscribe(handleFrame);
    const timer = setTimeout(() => fail("timeout"), options.timeoutMs ?? 10_000);
    options.signal.addEventListener("abort", abort, { once: true });
    transport.closed.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted || transport.closed.aborted) {
      abort();
      return;
    }
    if (options.initialFrame) handleFrame(options.initialFrame);
  });
}
