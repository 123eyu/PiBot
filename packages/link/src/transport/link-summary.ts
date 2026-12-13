/**
 * Counts of how remote sessions ended and connect attempts failed over the last 24 hours, plus the
 * time from a drop to the next usable session. Fixed reason codes and numbers only: no address,
 * key, device name or content ever enters it, so it can go into an exported log as is.
 *
 * Kept in hour buckets so it stays small (at most 24 × reasons) and can be persisted by a phone
 * whose process the OS ends in the background.
 */
export const LINK_SUMMARY_WINDOW_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const MAX_REASONS = 64;
/**
 * Longer gaps mean the other side was away (phone closed, runner host off), not a slow reconnect;
 * they would swamp the average, so they are counted as connects only.
 */
const RECONNECT_CAP_MS = 15 * 60_000;
const REASON = /^[a-z][a-z0-9_]{1,79}$/;

export type LinkSummaryOutcome = "ended" | "failed";
export type LinkTransitionOutcome = "resumed" | "path_switch";
interface Bucket {
  hour: number;
  connects: number;
  reconnects: number;
  reconnectMsSum: number;
  reconnectMsMax: number;
  /** `<kind>:<outcome>:<reason>` → count. */
  reasons: Record<string, number>;
  /** Seamless session resumes and path switches kept separate from `reasons` for schema compat. */
  resumes?: number;
  pathSwitches?: number;
  transitions?: Record<string, number>;
}
export interface LinkSummary {
  windowMs: number;
  connects: number;
  reasons: { kind: string; outcome: LinkSummaryOutcome; reason: string; count: number }[];
  reconnects: number;
  avgReconnectMs: number | null;
  maxReconnectMs: number | null;
}
export interface LinkSummarySnapshot extends LinkSummary {
  resumes: number;
  pathSwitches: number;
  transitions: { kind: string; outcome: LinkTransitionOutcome; reason: string; count: number }[];
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

export class LinkSummaryLog {
  private buckets: Bucket[] = [];
  private readonly startedAt: number;
  constructor(
    private readonly now: () => number = Date.now,
    saved?: unknown,
  ) {
    this.startedAt = now();
    this.restore(saved);
  }
  private bucket(): Bucket {
    const hour = Math.floor(this.now() / HOUR_MS);
    const last = this.buckets.at(-1);
    if (last?.hour === hour) return last;
    const next: Bucket = {
      hour,
      connects: 0,
      reconnects: 0,
      reconnectMsSum: 0,
      reconnectMsMax: 0,
      reasons: {},
    };
    this.buckets.push(next);
    this.prune();
    return next;
  }
  private prune() {
    const oldest = Math.floor((this.now() - LINK_SUMMARY_WINDOW_MS) / HOUR_MS);
    this.buckets = this.buckets.filter((bucket) => bucket.hour > oldest).slice(-25);
  }
  /** A session became usable; `reconnectMs` when it follows an unplanned drop. */
  connected(reconnectMs?: number) {
    const bucket = this.bucket();
    bucket.connects++;
    if (
      reconnectMs === undefined ||
      !Number.isFinite(reconnectMs) ||
      reconnectMs < 0 ||
      reconnectMs > RECONNECT_CAP_MS
    )
      return;
    const ms = Math.round(reconnectMs);
    bucket.reconnects++;
    bucket.reconnectMsSum += ms;
    bucket.reconnectMsMax = Math.max(bucket.reconnectMsMax, ms);
  }
  /** A session ended or an attempt failed, with its fixed reason code. */
  record(kind: "phone" | "runner" | "computer", outcome: LinkSummaryOutcome, reason: string) {
    const code = REASON.test(reason) ? reason : "other";
    const bucket = this.bucket();
    const key = `${kind}:${outcome}:${code}`;
    if (!(key in bucket.reasons) && Object.keys(bucket.reasons).length >= MAX_REASONS) {
      const other = `${kind}:${outcome}:other`;
      bucket.reasons[other] = (bucket.reasons[other] ?? 0) + 1;
      return;
    }
    bucket.reasons[key] = (bucket.reasons[key] ?? 0) + 1;
  }
  /** A resumable session recovered in 1 RTT without tearing down the business peer. */
  resumed(kind: "phone" | "runner" | "computer", reason: string, recoveryMs?: number) {
    this.connected(recoveryMs);
    const code = REASON.test(reason) ? reason : "other";
    const bucket = this.bucket();
    bucket.resumes = (bucket.resumes ?? 0) + 1;
    bucket.transitions ??= {};
    const key = `${kind}:resumed:${code}`;
    if (!(key in bucket.transitions) && Object.keys(bucket.transitions).length >= MAX_REASONS) {
      const other = `${kind}:resumed:other`;
      bucket.transitions[other] = (bucket.transitions[other] ?? 0) + 1;
      return;
    }
    bucket.transitions[key] = (bucket.transitions[key] ?? 0) + 1;
  }
  /** Active traffic switched seamlessly between paths (e.g. relay <-> direct). */
  pathSwitch(kind: "phone" | "runner" | "computer", reason: string) {
    const code = REASON.test(reason) ? reason : "other";
    const bucket = this.bucket();
    bucket.pathSwitches = (bucket.pathSwitches ?? 0) + 1;
    bucket.transitions ??= {};
    const key = `${kind}:path_switch:${code}`;
    if (!(key in bucket.transitions) && Object.keys(bucket.transitions).length >= MAX_REASONS) {
      const other = `${kind}:path_switch:other`;
      bucket.transitions[other] = (bucket.transitions[other] ?? 0) + 1;
      return;
    }
    bucket.transitions[key] = (bucket.transitions[key] ?? 0) + 1;
  }
  summary(): LinkSummary {
    const full = this.snapshot();
    return {
      windowMs: full.windowMs,
      connects: full.connects,
      reasons: full.reasons,
      reconnects: full.reconnects,
      avgReconnectMs: full.avgReconnectMs,
      maxReconnectMs: full.maxReconnectMs,
    };
  }
  /** Full 24-hour snapshot including seamless resume and path-switch counts. */
  snapshot(): LinkSummarySnapshot {
    this.prune();
    const totals = new Map<string, number>();
    const transitionTotals = new Map<string, number>();
    let connects = 0;
    let reconnects = 0;
    let resumes = 0;
    let pathSwitches = 0;
    let sum = 0;
    let max = 0;
    for (const bucket of this.buckets) {
      connects += bucket.connects;
      reconnects += bucket.reconnects;
      resumes += bucket.resumes ?? 0;
      pathSwitches += bucket.pathSwitches ?? 0;
      sum += bucket.reconnectMsSum;
      max = Math.max(max, bucket.reconnectMsMax);
      for (const [key, value] of Object.entries(bucket.reasons))
        totals.set(key, (totals.get(key) ?? 0) + value);
      if (bucket.transitions)
        for (const [key, value] of Object.entries(bucket.transitions))
          transitionTotals.set(key, (transitionTotals.get(key) ?? 0) + value);
    }
    const reasons = [...totals]
      .map(([key, value]) => {
        const [kind = "phone", outcome = "ended", reason = "other"] = key.split(":");
        return { kind, outcome: outcome as LinkSummaryOutcome, reason, count: value };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 100);
    const transitions = [...transitionTotals]
      .map(([key, value]) => {
        const [kind = "phone", outcome = "resumed", reason = "other"] = key.split(":");
        return { kind, outcome: outcome as LinkTransitionOutcome, reason, count: value };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 100);
    const oldest = this.buckets[0]?.hour;
    const covered = Math.min(
      LINK_SUMMARY_WINDOW_MS,
      this.now() - Math.min(this.startedAt, oldest === undefined ? this.now() : oldest * HOUR_MS),
    );
    return {
      windowMs: Math.max(0, Math.round(covered)),
      connects,
      reasons,
      reconnects,
      avgReconnectMs: reconnects ? Math.round(sum / reconnects) : null,
      maxReconnectMs: reconnects ? max : null,
      resumes,
      pathSwitches,
      transitions,
    };
  }
  /** Plain data for persistence; `restore` accepts it back and ignores anything malformed. */
  toJSON() {
    this.prune();
    return { v: 1, buckets: this.buckets };
  }
  private restore(saved: unknown) {
    if (!saved || typeof saved !== "object") return;
    const list = (saved as { buckets?: unknown }).buckets;
    if (!Array.isArray(list)) return;
    for (const item of list.slice(-25)) {
      if (!item || typeof item !== "object") continue;
      const value = item as Record<string, unknown>;
      const reasons: Record<string, number> = {};
      if (value.reasons && typeof value.reasons === "object")
        for (const [key, n] of Object.entries(value.reasons as Record<string, unknown>).slice(
          0,
          MAX_REASONS,
        ))
          if (/^[a-z]+:(ended|failed):[a-z][a-z0-9_]{1,79}$/.test(key) && count(n))
            reasons[key] = count(n);
      const transitions: Record<string, number> = {};
      if (value.transitions && typeof value.transitions === "object")
        for (const [key, n] of Object.entries(value.transitions as Record<string, unknown>).slice(
          0,
          MAX_REASONS,
        ))
          if (/^[a-z]+:(resumed|path_switch):[a-z][a-z0-9_]{1,79}$/.test(key) && count(n))
            transitions[key] = count(n);
      const resumes = count(value.resumes);
      const pathSwitches = count(value.pathSwitches);
      this.buckets.push({
        hour: count(value.hour),
        connects: count(value.connects),
        reconnects: count(value.reconnects),
        reconnectMsSum: count(value.reconnectMsSum),
        reconnectMsMax: count(value.reconnectMsMax),
        reasons,
        ...(resumes ? { resumes } : {}),
        ...(pathSwitches ? { pathSwitches } : {}),
        ...(Object.keys(transitions).length ? { transitions } : {}),
      });
    }
    this.buckets.sort((a, b) => a.hour - b.hour);
    this.prune();
  }
}

export interface LinkReason {
  /** The cause in the shared vocabulary (peer_gone, relay_retired, ping_timeout, …). */
  reason: string;
  /** The finer fixed code underneath, when it adds something (close code, handshake step). */
  detail?: string | number;
  /** The transport's own code when `reason` names a higher cause. */
  transport?: string;
}
const FIXED_CODE = /^[a-z][a-z0-9_]{2,60}$/;
/**
 * Ends that say nothing about link quality: one side stopped or drained, the phone went to the
 * background or was closed, or an idle room rolled over at UTC midnight. They start no reconnect
 * clock and are not errors.
 */
const PLANNED = new Set([
  "desktop_stop",
  "desktop_drain",
  "peer_background",
  "peer_user",
  "peer_drain",
  "room_rotation",
  "app_backgrounded",
  "user_stop",
  "stopped",
]);
export const plannedLinkEnd = (reason: string) => PLANNED.has(reason);

/**
 * Maps a transport end code (relay socket, PathSession) to the vocabulary shared by desktop,
 * phone and runner logs. Unknown fixed codes pass through; anything else becomes `closed`.
 */
export function linkReason(code: string | undefined): LinkReason {
  if (!code) return { reason: "closed" };
  if (code === "peer_left") return { reason: "peer_gone" };
  // The relay closes a socket with 4001 when a newer one of the same side joins the room.
  if (code === "relay_close_4001") return { reason: "relay_retired" };
  const close = /^relay_close_(\d{4})$/.exec(code);
  if (close) return { reason: "relay_closed", detail: Number(close[1]) };
  if (
    code === "probe_timeout" ||
    code === "heartbeat_timeout" ||
    code === "relay_silent" ||
    code === "relay_probe_timeout"
  )
    return { reason: "ping_timeout", detail: code };
  if (code === "room_rotated") return { reason: "room_rotation" };
  return { reason: FIXED_CODE.test(code) ? code : "closed" };
}

/** Summary key: the reason with its detail when the detail tells causes apart. */
export function linkSummaryKey(value: LinkReason) {
  return (value.reason === "relay_closed" || value.reason === "handshake_failed") &&
    value.detail !== undefined
    ? `${value.reason}_${value.detail}`
    : value.reason;
}
