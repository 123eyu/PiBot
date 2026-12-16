import { startsWith } from "../core/bytes.ts";

/** Capability bitmask negotiated inside the authenticated Noise IK handshake payloads. */
export const CAP_SESSION_RESUME = 1 << 0;
export const CAP_RELAY_MAILBOX = 1 << 1;
export const CAP_ICE_RESTART = 1 << 2;
/**
 * Frames after a resume are numbered by the agreed resume counter. Up to 0.2.2 each side counted
 * its own resumes, so both sides must know this rule before either uses it.
 */
export const CAP_COUNTER_EPOCH = 1 << 3;

export const PHONE_LINK_CAPABILITIES =
  CAP_SESSION_RESUME | CAP_RELAY_MAILBOX | CAP_ICE_RESTART | CAP_COUNTER_EPOCH;
/** Runners negotiate the capability format cleanly; full runner session resume will follow later. */
export const RUNNER_LINK_CAPABILITIES = 0;

/** 4-byte magic ("PBC1") followed by a 4-byte little-endian capability bitmask. */
const CAP_MAGIC = Uint8Array.of(0x50, 0x42, 0x43, 0x31);

export function encodeCapabilities(capabilities: number): Uint8Array {
  const out = new Uint8Array(8);
  out.set(CAP_MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, capabilities >>> 0, true);
  return out;
}

export function decodeCapabilities(payload: Uint8Array): { recognized: boolean; caps: number } {
  if (payload.length < 8 || !startsWith(payload, CAP_MAGIC)) return { recognized: false, caps: 0 };
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  return { recognized: true, caps: view.getUint32(4, true) >>> 0 };
}
