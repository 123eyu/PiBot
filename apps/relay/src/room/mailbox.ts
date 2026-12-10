/**
 * Short-lived ciphertext-only mailbox per room target ("phone" | "desktop").
 * Buffers opaque resumable session frames while one peer is briefly offline, with hard caps
 * (60 s TTL and 512 KiB total bytes) and automatic deletion on delivery, overflow, or DO alarm.
 */
export const MAILBOX_TTL_MS = 60_000;
export const MAILBOX_MAX_BYTES = 512 * 1024;
export const MAILBOX_MAX_FRAMES = 512;
/** Safely under Cloudflare Durable Object storage's 128 KiB per-key value limit. */
const STORAGE_CHUNK_BYTES = 96 * 1024;

export type MailboxTarget = "phone" | "desktop";

interface MailboxMeta {
  count: number;
  bytes: number;
  /** Number of storage chunks per frame index (length === count). */
  chunks: number[];
  createdAt: number;
  expiresAt: number;
  dropped: boolean;
}

const metaKey = (target: MailboxTarget) => `mb:meta:${target}`;
const chunkKey = (target: MailboxTarget, index: number, chunk: number) =>
  `mb:f:${target}:${index}:${chunk}`;

function frameKeys(target: MailboxTarget, chunks: readonly number[]) {
  const keys: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const count = chunks[i] ?? 0;
    for (let c = 0; c < count; c++) keys.push(chunkKey(target, i, c));
  }
  return keys;
}

function asBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return undefined;
}

export class RoomMailbox {
  constructor(private readonly storage: DurableObjectStorage) {}

  async enqueue(
    target: MailboxTarget,
    frame: Uint8Array,
    now = Date.now(),
  ): Promise<"stored" | "dropped" | "already_dropped"> {
    const key = metaKey(target);
    const meta = await this.storage.get<MailboxMeta>(key);
    if (meta && now >= meta.expiresAt) {
      await this.purge(target, meta);
      const notify = !meta.dropped && meta.count > 0;
      const tombstone: MailboxMeta = {
        count: 0,
        bytes: 0,
        chunks: [],
        createdAt: now,
        expiresAt: now + MAILBOX_TTL_MS,
        dropped: true,
      };
      await this.storage.put(key, tombstone);
      await this.syncAlarm();
      return notify ? "dropped" : "already_dropped";
    }
    if (meta?.dropped) return "already_dropped";

    const currentCount = meta?.count ?? 0;
    const currentBytes = meta?.bytes ?? 0;
    if (
      frame.byteLength === 0 ||
      currentCount >= MAILBOX_MAX_FRAMES ||
      currentBytes + frame.byteLength > MAILBOX_MAX_BYTES
    ) {
      if (meta?.chunks.length) await this.storage.delete(frameKeys(target, meta.chunks));
      const tombstone: MailboxMeta = {
        count: 0,
        bytes: 0,
        chunks: [],
        createdAt: meta?.createdAt ?? now,
        expiresAt: meta?.expiresAt ?? now + MAILBOX_TTL_MS,
        dropped: true,
      };
      await this.storage.put(key, tombstone);
      await this.syncAlarm();
      return "dropped";
    }

    const index = currentCount;
    const chunkCount = Math.max(1, Math.ceil(frame.byteLength / STORAGE_CHUNK_BYTES));
    const entries: Record<string, unknown> = {};
    for (let c = 0; c < chunkCount; c++) {
      const start = c * STORAGE_CHUNK_BYTES;
      const end = Math.min(frame.byteLength, start + STORAGE_CHUNK_BYTES);
      entries[chunkKey(target, index, c)] = frame.slice(start, end);
    }
    const nextMeta: MailboxMeta = {
      count: currentCount + 1,
      bytes: currentBytes + frame.byteLength,
      chunks: [...(meta?.chunks ?? []), chunkCount],
      createdAt: meta?.createdAt ?? now,
      expiresAt: meta?.expiresAt ?? now + MAILBOX_TTL_MS,
      dropped: false,
    };
    entries[key] = nextMeta;
    await this.storage.put(entries);
    await this.syncAlarm();
    return "stored";
  }

  async take(
    target: MailboxTarget,
    now = Date.now(),
  ): Promise<{ frames: Uint8Array[]; expired: boolean }> {
    const key = metaKey(target);
    const meta = await this.storage.get<MailboxMeta>(key);
    if (!meta) return { frames: [], expired: false };
    if (meta.dropped) {
      await this.purge(target, meta);
      await this.syncAlarm();
      return { frames: [], expired: false };
    }
    if (now >= meta.expiresAt) {
      await this.purge(target, meta);
      await this.syncAlarm();
      return { frames: [], expired: meta.count > 0 };
    }

    const keys = frameKeys(target, meta.chunks);
    const stored = keys.length ? await this.storage.get(keys) : new Map<string, unknown>();
    await this.purge(target, meta);
    await this.syncAlarm();

    const frames: Uint8Array[] = [];
    for (let i = 0; i < meta.chunks.length; i++) {
      const count = meta.chunks[i] ?? 0;
      const parts: Uint8Array[] = [];
      let total = 0;
      let missing = false;
      for (let c = 0; c < count; c++) {
        const part = asBytes(stored.get(chunkKey(target, i, c)));
        if (!part) {
          missing = true;
          break;
        }
        parts.push(part);
        total += part.byteLength;
      }
      if (missing) continue;
      if (parts.length === 1 && parts[0]) {
        frames.push(parts[0]);
      } else {
        const combined = new Uint8Array(total);
        let offset = 0;
        for (const part of parts) {
          combined.set(part, offset);
          offset += part.byteLength;
        }
        frames.push(combined);
      }
    }
    return { frames, expired: false };
  }

  /** Deletes any expired mailboxes; returns targets whose buffered frames expired un-delivered. */
  async expire(now = Date.now()): Promise<MailboxTarget[]> {
    const expired: MailboxTarget[] = [];
    for (const target of ["phone", "desktop"] as const) {
      const meta = await this.storage.get<MailboxMeta>(metaKey(target));
      if (!meta || now < meta.expiresAt) continue;
      if (!meta.dropped && meta.count > 0) expired.push(target);
      await this.purge(target, meta);
    }
    await this.syncAlarm();
    return expired;
  }

  private async purge(target: MailboxTarget, meta: MailboxMeta) {
    const keys = [metaKey(target), ...frameKeys(target, meta.chunks)];
    await this.storage.delete(keys);
  }

  private async syncAlarm() {
    let earliest: number | undefined;
    for (const target of ["phone", "desktop"] as const) {
      const meta = await this.storage.get<MailboxMeta>(metaKey(target));
      if (!meta) continue;
      earliest = earliest === undefined ? meta.expiresAt : Math.min(earliest, meta.expiresAt);
    }
    if (earliest !== undefined) await this.storage.setAlarm(earliest);
  }
}
