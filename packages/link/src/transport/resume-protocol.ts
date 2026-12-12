import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  concat,
  equal,
  LinkError,
  MAX_FRAME,
  readSequence,
  requireBytes,
  SESSION_DATA_MAGIC,
  sequence,
  startsWith,
  utf8,
} from "../core/bytes.ts";
import { NoiseChannel } from "../noise/channel.ts";

export const RESUME_REQ_MAGIC = Uint8Array.of(0x50, 0x42, 0x52, 0x45, 0x53, 0x31, 0x00, 0x01);
export const RESUME_ACK_MAGIC = Uint8Array.of(0x50, 0x42, 0x52, 0x45, 0x53, 0x31, 0x00, 0x02);
export const RESUME_REJ_MAGIC = Uint8Array.of(0x50, 0x42, 0x52, 0x45, 0x53, 0x31, 0x00, 0x03);

export const RESUME_REQ_BYTES = 108;
export const RESUME_ACK_BYTES = 104;
export const RESUME_REJ_BYTES = 25;

/** 8 magic + 4 epoch (u32le) + 8 wireNonce (u64le). Authenticated as AEAD AD. */
export const SESSION_FRAME_HEADER_BYTES = 20;
/** 1 frameType + 8 seq (u64le) + 8 ackSeq (u64le), inside AEAD plaintext. */
export const SESSION_INNER_HEADER_BYTES = 17;
export const MAX_SESSION_PLAINTEXT =
  MAX_FRAME - SESSION_FRAME_HEADER_BYTES - SESSION_INNER_HEADER_BYTES - 16;

export const FRAME_TYPE_DATA = 1;
export const FRAME_TYPE_ACK = 2;
export const FRAME_TYPE_CONTROL = 3;
export type SessionFrameType =
  | typeof FRAME_TYPE_DATA
  | typeof FRAME_TYPE_ACK
  | typeof FRAME_TYPE_CONTROL;

export type ResumeRejectReason =
  | "unknown_session"
  | "expired"
  | "replay"
  | "buffer_overflow"
  | "auth_failed"
  | "revoked";

const REJECT_CODE: Record<ResumeRejectReason, number> = {
  unknown_session: 1,
  expired: 2,
  replay: 3,
  buffer_overflow: 4,
  auth_failed: 5,
  revoked: 6,
};
const CODE_TO_REJECT = new Map<number, ResumeRejectReason>(
  Object.entries(REJECT_CODE).map(([reason, code]) => [code, reason as ResumeRejectReason]),
);

const REQ_DOMAIN = utf8("pibot-resume-req-v1");
const ACK_DOMAIN = utf8("pibot-resume-ack-v1");
const KEYS_DOMAIN = utf8("pibot-resume-keys-v1");

export class ResumeRejectedError extends LinkError {
  constructor(readonly reason: ResumeRejectReason) {
    super(`resume_rejected_${reason}`);
  }
}

export const isSessionDataFrame = (frame: Uint8Array) =>
  frame.length >= SESSION_FRAME_HEADER_BYTES + 16 && startsWith(frame, SESSION_DATA_MAGIC);
export const isResumeReq = (frame: Uint8Array) =>
  frame.length === RESUME_REQ_BYTES && startsWith(frame, RESUME_REQ_MAGIC);
export const isResumeAck = (frame: Uint8Array) =>
  frame.length === RESUME_ACK_BYTES && startsWith(frame, RESUME_ACK_MAGIC);
export const isResumeRej = (frame: Uint8Array) =>
  frame.length === RESUME_REJ_BYTES && startsWith(frame, RESUME_REJ_MAGIC);

function u32le(value: number) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, true);
  return out;
}

function readU32le(bytes: Uint8Array, offset: number) {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
}

export function sessionIdHex(sessionId: Uint8Array) {
  return Array.from(requireBytes(sessionId, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ParsedResumeReq {
  sessionId: Uint8Array;
  flags: number;
  counter: bigint;
  lastRecvSeq: bigint;
  clientNonce: Uint8Array;
  mac: Uint8Array;
}

export function buildResumeReq(input: {
  sessionId: Uint8Array;
  resumeKey: Uint8Array;
  counter: bigint;
  lastRecvSeq: bigint;
  clientNonce: Uint8Array;
  flags?: number;
}): Uint8Array {
  const sessionId = requireBytes(input.sessionId, 16);
  const resumeKey = requireBytes(input.resumeKey, 32);
  const clientNonce = requireBytes(input.clientNonce, 32);
  const flags = u32le(input.flags ?? 0);
  const counter = sequence(input.counter);
  const lastRecvSeq = sequence(input.lastRecvSeq);
  const mac = hmac(
    sha256,
    resumeKey,
    concat(REQ_DOMAIN, sessionId, flags, counter, lastRecvSeq, clientNonce),
  );
  return concat(RESUME_REQ_MAGIC, sessionId, flags, counter, lastRecvSeq, clientNonce, mac);
}

export function parseResumeReq(frame: Uint8Array): ParsedResumeReq | undefined {
  if (!isResumeReq(frame)) return undefined;
  return {
    sessionId: frame.slice(8, 24),
    flags: readU32le(frame, 24),
    counter: readSequence(frame.subarray(28, 36)),
    lastRecvSeq: readSequence(frame.subarray(36, 44)),
    clientNonce: frame.slice(44, 76),
    mac: frame.slice(76, 108),
  };
}

export function verifyResumeReq(req: ParsedResumeReq, resumeKey: Uint8Array) {
  const expected = hmac(
    sha256,
    requireBytes(resumeKey, 32),
    concat(
      REQ_DOMAIN,
      req.sessionId,
      u32le(req.flags),
      sequence(req.counter),
      sequence(req.lastRecvSeq),
      req.clientNonce,
    ),
  );
  try {
    return equal(req.mac, expected);
  } finally {
    expected.fill(0);
  }
}

export interface ParsedResumeAck {
  sessionId: Uint8Array;
  counter: bigint;
  lastRecvSeq: bigint;
  serverNonce: Uint8Array;
  mac: Uint8Array;
}

export function buildResumeAck(input: {
  sessionId: Uint8Array;
  resumeKey: Uint8Array;
  counter: bigint;
  lastRecvSeq: bigint;
  clientNonce: Uint8Array;
  serverNonce: Uint8Array;
}): Uint8Array {
  const sessionId = requireBytes(input.sessionId, 16);
  const resumeKey = requireBytes(input.resumeKey, 32);
  const clientNonce = requireBytes(input.clientNonce, 32);
  const serverNonce = requireBytes(input.serverNonce, 32);
  const counter = sequence(input.counter);
  const lastRecvSeq = sequence(input.lastRecvSeq);
  const mac = hmac(
    sha256,
    resumeKey,
    concat(ACK_DOMAIN, sessionId, counter, lastRecvSeq, clientNonce, serverNonce),
  );
  return concat(RESUME_ACK_MAGIC, sessionId, counter, lastRecvSeq, serverNonce, mac);
}

export function parseResumeAck(frame: Uint8Array): ParsedResumeAck | undefined {
  if (!isResumeAck(frame)) return undefined;
  return {
    sessionId: frame.slice(8, 24),
    counter: readSequence(frame.subarray(24, 32)),
    lastRecvSeq: readSequence(frame.subarray(32, 40)),
    serverNonce: frame.slice(40, 72),
    mac: frame.slice(72, 104),
  };
}

export function verifyResumeAck(
  ack: ParsedResumeAck,
  resumeKey: Uint8Array,
  clientNonce: Uint8Array,
) {
  const expected = hmac(
    sha256,
    requireBytes(resumeKey, 32),
    concat(
      ACK_DOMAIN,
      ack.sessionId,
      sequence(ack.counter),
      sequence(ack.lastRecvSeq),
      requireBytes(clientNonce, 32),
      ack.serverNonce,
    ),
  );
  try {
    return equal(ack.mac, expected);
  } finally {
    expected.fill(0);
  }
}

export function buildResumeRej(sessionId: Uint8Array, reason: ResumeRejectReason): Uint8Array {
  return concat(RESUME_REJ_MAGIC, requireBytes(sessionId, 16), Uint8Array.of(REJECT_CODE[reason]));
}

export function parseResumeRej(
  frame: Uint8Array,
): { sessionId: Uint8Array; reason: ResumeRejectReason } | undefined {
  if (!isResumeRej(frame)) return undefined;
  const reason = CODE_TO_REJECT.get(frame[24] as number) ?? "unknown_session";
  return { sessionId: frame.slice(8, 24), reason };
}

/**
 * Rotates ChaCha20-Poly1305 transport keys on every resume epoch using both fresh nonces and the
 * monotonic resume counter, guaranteeing fresh AEAD keys with nonce=0 and zero risk of nonce reuse.
 */
export function deriveEpochChannel(input: {
  role: "initiator" | "responder";
  resumeKey: Uint8Array;
  sessionId: Uint8Array;
  counter: bigint;
  clientNonce: Uint8Array;
  serverNonce: Uint8Array;
  binding: Uint8Array;
  remoteStatic: Uint8Array;
  capabilities: number;
}): NoiseChannel {
  const okm = hkdf(
    sha256,
    requireBytes(input.resumeKey, 32),
    concat(requireBytes(input.clientNonce, 32), requireBytes(input.serverNonce, 32)),
    concat(KEYS_DOMAIN, requireBytes(input.sessionId, 16), sequence(input.counter)),
    64,
  );
  try {
    const initToResp = okm.subarray(0, 32);
    const respToInit = okm.subarray(32, 64);
    const initiator = input.role === "initiator";
    return new NoiseChannel(
      initiator ? initToResp : respToInit,
      initiator ? respToInit : initToResp,
      input.binding,
      input.remoteStatic,
      input.capabilities,
    );
  } finally {
    okm.fill(0);
  }
}

export function sealSessionFrame(
  channel: NoiseChannel,
  epoch: number,
  type: SessionFrameType,
  seq: bigint,
  ackSeq: bigint,
  payload: Uint8Array,
): Uint8Array {
  if (payload.length > MAX_SESSION_PLAINTEXT) throw new LinkError("frame_too_large");
  const plaintext = new Uint8Array(SESSION_INNER_HEADER_BYTES + payload.length);
  plaintext[0] = type;
  plaintext.set(sequence(seq), 1);
  plaintext.set(sequence(ackSeq), 9);
  if (payload.length) plaintext.set(payload, SESSION_INNER_HEADER_BYTES);
  const { ad, ciphertext } = channel.sealWithAd(plaintext, (nonce) => {
    const header = new Uint8Array(SESSION_FRAME_HEADER_BYTES);
    header.set(SESSION_DATA_MAGIC, 0);
    new DataView(header.buffer).setUint32(8, epoch >>> 0, true);
    header.set(sequence(nonce), 12);
    return header;
  });
  return concat(ad, ciphertext);
}

export function peekSessionFrameHeader(
  frame: Uint8Array,
): { epoch: number; wireNonce: bigint } | undefined {
  if (!isSessionDataFrame(frame)) return undefined;
  return {
    epoch: readU32le(frame, 8),
    wireNonce: readSequence(frame.subarray(12, 20)),
  };
}

export function openSessionFrame(
  channel: NoiseChannel,
  frame: Uint8Array,
  disposeOnError = true,
): { epoch: number; type: SessionFrameType; seq: bigint; ackSeq: bigint; payload: Uint8Array } {
  const header = peekSessionFrameHeader(frame);
  if (!header || frame.length > MAX_FRAME) throw new LinkError("invalid_frame");
  const ad = frame.subarray(0, SESSION_FRAME_HEADER_BYTES);
  const ciphertext = frame.subarray(SESSION_FRAME_HEADER_BYTES);
  const plaintext = channel.openWithAd(ciphertext, header.wireNonce, ad, disposeOnError);
  if (plaintext.length < SESSION_INNER_HEADER_BYTES) throw new LinkError("invalid_frame");
  const type = plaintext[0];
  if (type !== FRAME_TYPE_DATA && type !== FRAME_TYPE_ACK && type !== FRAME_TYPE_CONTROL)
    throw new LinkError("invalid_frame");
  const seq = readSequence(plaintext.subarray(1, 9));
  const ackSeq = readSequence(plaintext.subarray(9, 17));
  const payload = plaintext.subarray(SESSION_INNER_HEADER_BYTES);
  return { epoch: header.epoch, type, seq, ackSeq, payload };
}
