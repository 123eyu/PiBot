import {
  LINK_SUMMARY_WINDOW_MS,
  LinkSummaryLog,
  type LinkSummarySnapshot,
  plannedLinkEnd,
} from "@pibot/link";
import { z } from "zod";
import type { LocalData } from "../storage/types.ts";

/** Separate key from transport's `diagnostics:link-summary` so there is no storage conflict. */
export const OPEN_METRICS_KEY = "diagnostics:open-metrics";
const LINK_SUMMARY_KEY = "diagnostics:link-summary";
const MAX_SAMPLES = 30;
/** Ignore timings when the computer was genuinely away; those are offline periods, not startup lag. */
const MAX_MEASURE_MS = 120_000;

const OpenSampleSchema = z.object({
  at: z.number().int().nonnegative(),
  kind: z.enum(["cold", "resume"]),
  cached: z.boolean(),
  readableMs: z.number().int().nonnegative().max(MAX_MEASURE_MS).optional(),
  usableMs: z.number().int().nonnegative().max(MAX_MEASURE_MS).optional(),
});

const StoredOpenMetricsSchema = z.object({
  v: z.literal(1),
  samples: z.array(OpenSampleSchema).max(MAX_SAMPLES),
});

export type OpenSample = z.infer<typeof OpenSampleSchema>;

export interface OpenMetricsSummary {
  samples: number;
  lastReadableMs: number | null;
  avgReadableMs: number | null;
  lastUsableMs: number | null;
  avgUsableMs: number | null;
}

export interface MobileDiagnosticsSummary {
  open: OpenMetricsSummary;
  link: LinkSummarySnapshot;
  /** Unplanned disconnects in the last 24 hours (excludes app backgrounding / user stop / midnight rotation). */
  disconnects: number;
}

function avg(values: number[]): number | null {
  if (!values.length) return null;
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
}

/**
 * Local-only recorder for app open → readable (cache painted) and open → usable (online/ready)
 * timings. Stores timestamps and durations only: no content, addresses, device names or keys.
 */
export class OpenMetricsTracker {
  private samples: OpenSample[] = [];
  private active?: OpenSample;
  private storage?: LocalData;
  private loaded = false;

  constructor(private readonly now: () => number = Date.now) {
    this.startOpen("cold", now());
  }

  async load(data: LocalData) {
    this.storage = data;
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = StoredOpenMetricsSchema.safeParse(await data.get(OPEN_METRICS_KEY));
      if (!parsed.success) return;
      const merged = [...parsed.data.samples, ...this.samples];
      // Deduplicate by timestamp + kind while preserving newer in-memory updates.
      const byKey = new Map<string, OpenSample>();
      for (const item of merged) byKey.set(`${item.at}:${item.kind}`, item);
      this.samples = [...byKey.values()].sort((a, b) => a.at - b.at);
      this.prune();
    } catch {
      // Diagnostics only: an unreadable record starts empty.
    }
  }

  startOpen(kind: "cold" | "resume", at = this.now()) {
    const sample: OpenSample = { at: Math.max(0, Math.round(at)), kind, cached: false };
    this.active = sample;
    this.samples.push(sample);
    this.prune();
  }

  markReadable(cached: boolean, at = this.now()) {
    const sample = this.active;
    if (!sample || sample.readableMs !== undefined) return;
    const elapsed = Math.round(at - sample.at);
    if (elapsed < 0 || elapsed > MAX_MEASURE_MS) return;
    sample.cached = cached;
    sample.readableMs = elapsed;
    this.persist();
  }

  markUsable(at = this.now()) {
    const sample = this.active;
    if (!sample || sample.usableMs !== undefined) return;
    const elapsed = Math.round(at - sample.at);
    if (elapsed < 0 || elapsed > MAX_MEASURE_MS) {
      this.active = undefined;
      return;
    }
    sample.usableMs = elapsed;
    this.active = undefined;
    this.persist();
  }

  summary(): OpenMetricsSummary {
    this.prune();
    const readable = this.samples
      .map((s) => s.readableMs)
      .filter((v): v is number => v !== undefined);
    const usable = this.samples.map((s) => s.usableMs).filter((v): v is number => v !== undefined);
    return {
      samples: this.samples.filter((s) => s.readableMs !== undefined || s.usableMs !== undefined)
        .length,
      lastReadableMs: readable.at(-1) ?? null,
      avgReadableMs: avg(readable),
      lastUsableMs: usable.at(-1) ?? null,
      avgUsableMs: avg(usable),
    };
  }

  private prune() {
    const cutoff = this.now() - LINK_SUMMARY_WINDOW_MS;
    this.samples = this.samples.filter((s) => s.at >= cutoff).slice(-MAX_SAMPLES);
  }

  private persist() {
    if (!this.storage) return;
    this.prune();
    void this.storage.put(OPEN_METRICS_KEY, { v: 1, samples: this.samples }).catch(() => {
      /* Diagnostics only; the next open writes again. */
    });
  }
}

export async function readDiagnosticsSummary(
  data: LocalData,
  openMetrics: OpenMetricsSummary,
): Promise<MobileDiagnosticsSummary> {
  const saved = await data.get(LINK_SUMMARY_KEY).catch(() => undefined);
  const link = new LinkSummaryLog(Date.now, saved).snapshot();
  const disconnects = link.reasons
    .filter((item) => item.outcome === "ended" && !plannedLinkEnd(item.reason))
    .reduce((sum, item) => sum + item.count, 0);
  return { open: openMetrics, link, disconnects };
}
