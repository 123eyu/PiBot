export interface RttSnapshot {
  /** Outlier-resistant median RTT in integer milliseconds. */
  readonly ms: number;
  /** Number of valid samples currently retained in the rolling sample buffer. */
  readonly samples: number;
}

export interface PathLatency {
  /** Filtered RTT for the currently active path, if at least one valid sample exists. */
  readonly active?: RttSnapshot;
  /** Filtered RTT for the relay path (end-to-end keepalive or relay socket ping/pong). */
  readonly relay?: RttSnapshot;
  /** Filtered RTT for the direct path (end-to-end keepalive, LAN socket, or ICE consent RTT). */
  readonly direct?: RttSnapshot;
  /** Filtered client-to-relay-server RTT from WebSocket ping/pong (local diagnostics). */
  readonly relayServer?: RttSnapshot;
}

export const DEFAULT_RTT_WINDOW = 9;
/** Any RTT above 15 s indicates OS suspension, process freeze, or a stalled link. */
export const MAX_RTT_SAMPLE_MS = 15_000;

export function monotonicNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function medianSorted(sorted: readonly number[]): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/**
 * Bounded, outlier-resistant RTT estimator using monotonic timestamps.
 * Stores the last N valid samples in a sliding window and applies MAD-based outlier rejection on
 * read so transient spikes (sleep/resume, GC pauses, brief congestion) do not distort the reported
 * latency while genuine network shifts propagate cleanly.
 */
export class RttTracker {
  private readonly samples: number[] = [];
  private readonly windowSize: number;
  private readonly maxSampleMs: number;

  constructor(options: { windowSize?: number; maxSampleMs?: number } = {}) {
    this.windowSize = Math.max(1, Math.trunc(options.windowSize ?? DEFAULT_RTT_WINDOW));
    this.maxSampleMs = Math.max(1, options.maxSampleMs ?? MAX_RTT_SAMPLE_MS);
  }

  record(sampleMs: number): RttSnapshot | undefined {
    if (!Number.isFinite(sampleMs) || sampleMs < 0 || sampleMs > this.maxSampleMs)
      return this.snapshot();
    if (this.samples.length >= this.windowSize) this.samples.shift();
    this.samples.push(sampleMs);
    return this.snapshot();
  }

  snapshot(): RttSnapshot | undefined {
    const n = this.samples.length;
    if (n === 0) return undefined;
    const sorted = [...this.samples].sort((a, b) => a - b);
    let estimate: number;
    if (n === 1) {
      estimate = sorted[0] as number;
    } else if (n === 2) {
      const low = sorted[0] as number;
      const high = sorted[1] as number;
      // Network spikes are strongly asymmetric (positive); ignore an isolated 4x / +500 ms spike.
      estimate = high > Math.max(low * 4, low + 500) ? low : (low + high) / 2;
    } else if (n === 3) {
      estimate = sorted[1] as number;
    } else {
      const med = medianSorted(sorted);
      const deviations = sorted.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
      const mad = medianSorted(deviations);
      // 1.4826 scales MAD to normal sigma; 25 ms / 0.5*med floors avoid over-filtering steady LANs.
      const threshold = Math.max(3 * 1.4826 * mad, 25, med * 0.5);
      const inliers = sorted.filter((v) => Math.abs(v - med) <= threshold);
      estimate = medianSorted(inliers.length ? inliers : sorted);
    }
    return { ms: Math.max(0, Math.round(estimate)), samples: n };
  }

  reset() {
    this.samples.length = 0;
  }

  get size() {
    return this.samples.length;
  }
}

export function rttSnapshotEqual(a: RttSnapshot | undefined, b: RttSnapshot | undefined): boolean {
  return a?.ms === b?.ms && a?.samples === b?.samples;
}

export function pathLatencyEqual(a: PathLatency | undefined, b: PathLatency | undefined): boolean {
  return (
    rttSnapshotEqual(a?.active, b?.active) &&
    rttSnapshotEqual(a?.relay, b?.relay) &&
    rttSnapshotEqual(a?.direct, b?.direct) &&
    rttSnapshotEqual(a?.relayServer, b?.relayServer)
  );
}

/** True when any user-visible rounded ms value (or its presence) changed. */
export function pathLatencyDisplayChanged(
  a: PathLatency | undefined,
  b: PathLatency | undefined,
): boolean {
  return (
    a?.active?.ms !== b?.active?.ms ||
    a?.relay?.ms !== b?.relay?.ms ||
    a?.direct?.ms !== b?.direct?.ms
  );
}
