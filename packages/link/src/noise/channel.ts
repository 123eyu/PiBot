import {
  concat,
  equal,
  LinkError,
  MAX_FRAME,
  MAX_PLAINTEXT,
  readSequence,
  sequence,
} from "../core/bytes.ts";
import { Cipher } from "./symmetric.ts";
export interface ResumeMaterial {
  sessionId: Uint8Array;
  resumeKey: Uint8Array;
}
export class NoiseChannel {
  private tx: Cipher;
  private rx: Cipher;
  private sent = 0n;
  private received = 0n;
  private closed = false;
  private resume?: ResumeMaterial;
  readonly binding: Uint8Array;
  readonly remoteStatic: Uint8Array;
  readonly capabilities: number;
  constructor(
    send: Uint8Array,
    receive: Uint8Array,
    binding: Uint8Array,
    remote: Uint8Array,
    capabilities = 0,
    resume?: ResumeMaterial,
  ) {
    this.tx = new Cipher(send);
    this.rx = new Cipher(receive);
    this.binding = binding.slice();
    this.remoteStatic = remote.slice();
    this.capabilities = capabilities >>> 0;
    this.resume = resume
      ? { sessionId: resume.sessionId.slice(), resumeKey: resume.resumeKey.slice() }
      : undefined;
  }
  /** Transfers resume secret ownership once; zeroes the channel's copy immediately. */
  takeResumeMaterial(): ResumeMaterial | undefined {
    if (this.closed || !this.resume) return undefined;
    const out = {
      sessionId: this.resume.sessionId.slice(),
      resumeKey: this.resume.resumeKey.slice(),
    };
    this.resume.resumeKey.fill(0);
    this.resume = undefined;
    return out;
  }
  seal(plaintext: Uint8Array) {
    if (this.closed) throw new LinkError("channel_closed");
    if (plaintext.length > MAX_PLAINTEXT) throw new LinkError("frame_too_large");
    try {
      const header = sequence(this.sent);
      const result = concat(header, this.tx.run(true, plaintext, header));
      this.sent++;
      return result;
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  /** Encrypts with caller-supplied authenticated header; returns the monotonic wire nonce used. */
  sealWithAd(plaintext: Uint8Array, buildAd: (nonce: bigint) => Uint8Array) {
    if (this.closed) throw new LinkError("channel_closed");
    if (plaintext.length > MAX_PLAINTEXT) throw new LinkError("frame_too_large");
    try {
      const nonce = this.sent;
      const ad = buildAd(nonce);
      const ciphertext = this.tx.run(true, plaintext, ad);
      this.sent++;
      return { nonce, ad, ciphertext };
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  open(frame: Uint8Array) {
    if (this.closed) throw new LinkError("channel_closed");
    try {
      if (frame.length < 24 || frame.length > MAX_FRAME) throw new LinkError("invalid_frame");
      const header = frame.subarray(0, 8);
      if (readSequence(header) !== this.received || !equal(header, sequence(this.received)))
        throw new LinkError("sequence_mismatch");
      const result = this.rx.run(false, frame.subarray(8), header);
      this.received++;
      return result;
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  /** Decrypts a frame sealed with `sealWithAd`, enforcing strictly increasing wire nonces. */
  openWithAd(ciphertext: Uint8Array, wireNonce: bigint, ad: Uint8Array, disposeOnError = true) {
    if (this.closed) throw new LinkError("channel_closed");
    try {
      if (ciphertext.length < 16 || wireNonce < this.received)
        throw new LinkError("sequence_mismatch");
      const result = this.rx.decryptAt(ciphertext, wireNonce, ad);
      this.received = wireNonce + 1n;
      return result;
    } catch (error) {
      if (disposeOnError) this.dispose();
      throw error;
    }
  }
  dispose() {
    this.closed = true;
    this.resume?.resumeKey.fill(0);
    this.resume = undefined;
    this.tx.dispose();
    this.rx.dispose();
  }
}
