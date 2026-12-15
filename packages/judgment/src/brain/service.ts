import { createHash } from "node:crypto";
import {
  JEV_AUTO_ALLOW_CATEGORIES,
  type JudgmentAnswer,
  type JudgmentPort,
  type JudgmentState,
  type Outcome,
  type Questions,
  QuestionsSchema,
  type ScenarioId,
  StateSchema,
  scenarioById,
} from "@pibot/judgment-contract";
import type { JudgmentStore } from "../store/index.ts";
import { normalize } from "./normalize.ts";
import type { JudgmentProvider, ProviderResult } from "./provider.ts";

type Answers = Record<string, JudgmentAnswer>;
const unknowns = (questions: Questions): Answers =>
  Object.fromEntries(Object.keys(questions).map((key) => [key, "unknown"]));
const cacheTtl = 120_000;
const maxCache = 256;
const maxActive = 4;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 60_000;
const TRANSIENT_FAILURES = new Set<Outcome>(["timeout", "network", "provider_error", "rate_limit"]);
export type JudgmentAudit = {
  scenario: ScenarioId | "connection_test";
  questionCount: number;
  characters: number;
  durationMs: number;
  outcome: Outcome;
};
type Resolved = { outcome: Outcome; answers: Answers };

export class JudgmentService implements JudgmentPort {
  private readonly cache = new Map<string, { expires: number; answers: Answers }>();
  private readonly inFlight = new Map<string, Promise<Resolved>>();
  private readonly transports = new Set<Promise<ProviderResult>>();
  private active = 0;
  private stopped = false;
  private lastActivityAt = 0;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;
  private generation = new AbortController();
  constructor(
    private readonly store: JudgmentStore,
    private readonly provider: JudgmentProvider,
    private readonly audit: (event: JudgmentAudit) => void,
    private readonly canSend: (serialized: string) => boolean = () => true,
    private readonly onFailure: (outcome: Outcome) => void = () => {},
    private readonly hasKey: () => boolean = () => true,
  ) {}

  invalidate() {
    this.cache.clear();
    this.inFlight.clear();
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
    this.generation.abort();
    this.generation = new AbortController();
  }

  async stop() {
    this.stopped = true;
    const pending = [...this.inFlight.values(), ...this.transports];
    this.invalidate();
    this.provider.dispose?.();
    await Promise.allSettled(pending);
  }

  async ask(
    scenario: ScenarioId,
    state: JudgmentState,
    questions: Questions,
    { signal }: { signal: AbortSignal },
  ): Promise<Answers> {
    const fallback = unknowns(questions);
    let settings: ReturnType<JudgmentStore["settings"]>;
    try {
      settings = this.store.settings();
    } catch {
      this.onFailure("storage_error");
      return fallback;
    }
    const row = scenarioById.get(scenario);
    if (
      !row?.product ||
      !settings.enabled ||
      !settings.scenarios[scenario] ||
      signal.aborted ||
      row.evalStatus === "blocked" ||
      (row.evalStatus !== "passed" && this.provider.id !== "fake")
    )
      return fallback;
    const images = !!Object.keys(state.assets ?? {}).length;
    if (
      (images || row.screenshot || Object.values(questions).some((q) => q.type === "box")) &&
      (!row.screenshot || !settings.screenshots)
    )
      return fallback;
    const threshold = Math.max(row.threshold, settings.thresholds[scenario] ?? row.threshold);
    const key = createHash("sha256")
      .update(JSON.stringify([scenario, state, questions, threshold]))
      .digest("hex");
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return structuredClone(cached.answers);
    if (cached) this.cache.delete(key);
    // Avoid stalling every tool step when the remote endpoint is repeatedly timing out or offline.
    if (Date.now() < this.circuitOpenUntil) return fallback;
    const generation = this.generation.signal;
    let pending = this.inFlight.get(key);
    if (!pending) {
      pending = this.request(scenario, state, questions, threshold, signal);
      const own = pending;
      this.inFlight.set(key, pending);
      void pending.then(() => {
        if (this.inFlight.get(key) === own) this.inFlight.delete(key);
      });
    }
    const result = await this.wait(pending, AbortSignal.any([signal, generation]));
    if (!result || signal.aborted || generation.aborted) return fallback;
    if (result.outcome === "ok" || result.outcome === "unknown") {
      if (this.cache.size >= maxCache) {
        const first = this.cache.keys().next().value;
        if (first !== undefined) this.cache.delete(first);
      }
      this.cache.set(key, {
        expires: Date.now() + cacheTtl,
        answers: structuredClone(result.answers),
      });
    }
    return structuredClone(result.answers);
  }

  private async wait(
    pending: Promise<Resolved>,
    signal: AbortSignal,
  ): Promise<Resolved | undefined> {
    if (signal.aborted) return undefined;
    let remove = () => {};
    try {
      return await Promise.race([
        pending,
        new Promise<undefined>((resolve) => {
          const cancel = () => resolve(undefined);
          remove = () => signal.removeEventListener("abort", cancel);
          signal.addEventListener("abort", cancel, { once: true });
        }),
      ]);
    } finally {
      remove();
    }
  }

  isScenarioEnabled(scenario: ScenarioId): boolean {
    let settings: ReturnType<JudgmentStore["settings"]>;
    try {
      settings = this.store.settings();
    } catch {
      this.onFailure("storage_error");
      return false;
    }
    const row = scenarioById.get(scenario);
    return Boolean(
      row?.product &&
        settings.enabled &&
        settings.scenarios[scenario] === true &&
        row.evalStatus !== "blocked" &&
        (row.evalStatus === "passed" || this.provider.id === "fake"),
    );
  }

  warm(options?: { minIdleMs?: number }): void {
    if (this.stopped || !this.provider.warm) return;
    let enabled = false;
    try {
      enabled = this.store.settings().enabled;
    } catch {
      return;
    }
    if (!enabled || !this.hasKey()) return;
    const now = Date.now();
    const minIdleMs = options?.minIdleMs ?? 0;
    if (minIdleMs > 0 && this.lastActivityAt > 0 && now - this.lastActivityAt < minIdleMs) return;
    this.lastActivityAt = now;
    try {
      this.provider.warm();
    } catch {
      // Warm-up is strictly non-blocking and best-effort.
    }
  }

  autoAllowCategory(category: string): boolean {
    let settings: ReturnType<JudgmentStore["settings"]>;
    try {
      settings = this.store.settings();
    } catch {
      this.onFailure("storage_error");
      return false;
    }
    return (
      settings.enabled &&
      settings.autoAllow &&
      settings.scenarios["approval.risk"] === true &&
      settings.scenarios["approval.labels"] === true &&
      (JEV_AUTO_ALLOW_CATEGORIES as readonly string[]).includes(category) &&
      !(settings.autoAllowMuted ?? []).includes(category)
    );
  }

  async test(signal: AbortSignal): Promise<Outcome> {
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
    try {
      if (!this.store.settings().enabled) return "disabled";
    } catch {
      this.onFailure("storage_error");
      return "storage_error";
    }
    // User-initiated connection tests allow extra time for cold TLS handshakes.
    const result = await this.request(
      "connection_test",
      { content: "A red circle." },
      {
        colour: {
          type: "choice",
          instructions: "Which colour is described?",
          criteria: { red: "Red", blue: "Blue" },
        },
      },
      0.5,
      signal,
      4000,
    );
    return result.outcome;
  }

  private async request(
    scenario: ScenarioId | "connection_test",
    state: JudgmentState,
    questions: Questions,
    threshold: number,
    signal: AbortSignal,
    timeoutMs = 800,
  ): Promise<Resolved> {
    const fallback = unknowns(questions);
    const invalid = (outcome: Outcome): Resolved => ({ outcome, answers: fallback });
    if (this.stopped || signal.aborted) return invalid("cancelled");
    if (!StateSchema.safeParse(state).success || !QuestionsSchema.safeParse(questions).success)
      return invalid("invalid");
    if (this.active >= maxActive) return invalid("busy");
    const serialized = JSON.stringify([state, questions]);
    try {
      if (!this.canSend(serialized)) return invalid("invalid");
    } catch {
      this.onFailure("storage_error");
      return invalid("storage_error");
    }
    const hasAssets = Object.keys(state.assets ?? {}).length > 0;
    const maxCharacters = hasAssets ? 2_000_000 : 128_000;
    // Fast upper-bound check before counting code points; base64 assets are ASCII anyway.
    if (serialized.length > maxCharacters * 2) return invalid("invalid");
    const characters = hasAssets ? serialized.length : Array.from(serialized).length;
    // State must be a bounded excerpt, not whole histories or files; image payloads allow base64.
    if (characters > maxCharacters) return invalid("invalid");
    const started = performance.now();
    const deadline = AbortSignal.timeout(timeoutMs);
    const generation = this.generation.signal;
    const combined = AbortSignal.any([signal, deadline, generation]);
    let outbound = false;
    this.active++;
    let result: Resolved = invalid("unknown");
    let removeAbort = () => {};
    try {
      const abort = new Promise<ProviderResult>((resolve) => {
        const cancel = () => resolve({ outcome: deadline.aborted ? "timeout" : "cancelled" });
        combined.addEventListener("abort", cancel, { once: true });
        removeAbort = () => combined.removeEventListener("abort", cancel);
        if (combined.aborted) cancel();
      });
      const providerCall = Promise.resolve().then(() =>
        this.provider.ask(state, questions, {
          signal: combined,
          onOutbound: () => {
            // Count before dispatch; if persistence fails, the provider does not send.
            if (combined.aborted) throw new Error("cancelled");
            this.store.count(characters);
            this.lastActivityAt = Date.now();
            outbound = true;
          },
        }),
      );
      // Hold the slot until the actual transport settles, even if the caller has timed out.
      this.transports.add(providerCall);
      const release = () => {
        this.transports.delete(providerCall);
        this.active--;
      };
      void providerCall.then(release, release);
      const reply = await Promise.race([providerCall, abort]);
      if (combined.aborted) result = invalid(deadline.aborted ? "timeout" : "cancelled");
      else if (reply.outcome !== "ok") result = invalid(reply.outcome);
      else {
        const answers = Object.fromEntries(
          Object.entries(questions).map(([id, q]) => [
            id,
            normalize(q, reply.answers[id], threshold),
          ]),
        );
        result = {
          outcome: Object.values(answers).some((a) => a !== "unknown") ? "ok" : "unknown",
          answers,
        };
      }
    } catch {
      // An adapter may fail with content-bearing exceptions; never expose them.
      result = invalid(
        combined.aborted ? (deadline.aborted ? "timeout" : "cancelled") : "provider_error",
      );
    } finally {
      removeAbort();
      if (result.outcome === "ok" || result.outcome === "unknown") {
        this.consecutiveFailures = 0;
        this.circuitOpenUntil = 0;
      } else if (TRANSIENT_FAILURES.has(result.outcome)) {
        this.consecutiveFailures++;
        if (this.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
          this.circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
        }
      }
      if (outbound)
        try {
          this.audit({
            scenario,
            questionCount: Object.keys(questions).length,
            characters,
            durationMs: Math.round(performance.now() - started),
            outcome: result.outcome,
          });
        } catch {
          this.onFailure("storage_error");
          result = invalid("storage_error");
        }
    }
    return result;
  }
}
