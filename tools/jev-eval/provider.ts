import type { Label, Question, Sample } from "./types.ts";

export const model = "jev-1.14.0";
export const inputCostPerToken = 0.042 / 1_000_000;
export const timeoutMs = 800;
export interface Prediction {
  answer: Label;
  probability: number;
  yesProbability?: number;
}
export interface Response {
  outcome: "ok" | "timeout" | "network" | "invalid" | "auth" | "rate_limit" | "http";
  durationMs: number;
  inputTokens?: number;
  predictions?: Record<string, Prediction>;
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function probability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
function distribution(value: unknown, keys: string[]): Record<string, number> | undefined {
  const probabilities = record(value);
  if (
    !probabilities ||
    Object.keys(probabilities).length !== keys.length ||
    !keys.every((key) => probability(probabilities[key]))
  )
    return undefined;
  const typed = probabilities as Record<string, number>;
  // API rounds probabilities; tolerate a small rounding error, not a malformed distribution.
  if (Math.abs(keys.reduce((sum, key) => sum + (typed[key] ?? 0), 0) - 1) > 0.025) return undefined;
  return typed;
}
function decode(question: Question, input: unknown): Prediction | undefined {
  const value = record(input);
  if (!value || value.type !== question.type) return undefined;
  if (question.type === "noul") {
    if (!probability(value.noul)) return undefined;
    return {
      answer: value.noul >= 0.5,
      probability: Math.max(value.noul, 1 - value.noul),
      yesProbability: value.noul,
    };
  }
  if (!probability(value.confidence)) return undefined;
  if (question.type === "choice") {
    const keys = Object.keys(question.criteria);
    const probabilities = distribution(value.probabilities, keys);
    if (!probabilities || typeof value.choice !== "string" || !keys.includes(value.choice))
      return undefined;
    return { answer: value.choice, probability: probabilities[value.choice] ?? 0 };
  }
  const keys = question.criteria.map((_, index) => String(index));
  const probabilities = distribution(value.probabilities, keys);
  if (
    !probabilities ||
    typeof value.score !== "number" ||
    !Number.isFinite(value.score) ||
    value.score < 0 ||
    value.score > keys.length - 1
  )
    return undefined;
  // Continuous expected score maps to the nearest configured discrete thinking level.
  const answer = Math.round(value.score);
  return { answer, probability: probabilities[String(answer)] ?? 0 };
}

export async function evaluate(key: string, sample: Sample): Promise<Response> {
  const start = performance.now();
  const signal = AbortSignal.timeout(timeoutMs);
  const duration = () => performance.now() - start;
  try {
    const response = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST",
      redirect: "error",
      signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      // Every question sees the very same synthetic state. Expected labels and sample IDs never leave the machine.
      body: JSON.stringify({ model, state: sample.state, questions: sample.questions }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return {
        outcome:
          response.status === 401 || response.status === 403
            ? "auth"
            : response.status === 429
              ? "rate_limit"
              : "http",
        durationMs: duration(),
      };
    }
    let input: unknown;
    try {
      input = await response.json();
    } catch {
      return { outcome: signal.aborted ? "timeout" : "invalid", durationMs: duration() };
    }
    const body = record(input),
      answers = record(body?.answers),
      usage = record(body?.usage),
      tokens = usage?.input_tokens;
    if (
      body?.model !== model ||
      !answers ||
      typeof tokens !== "number" ||
      !Number.isInteger(tokens) ||
      tokens < 0
    )
      return { outcome: "invalid", durationMs: duration() };
    const predictions: Record<string, Prediction> = {};
    for (const [id, question] of Object.entries(sample.questions)) {
      const answer = decode(question, answers[id]);
      if (!answer) return { outcome: "invalid", durationMs: duration(), inputTokens: tokens };
      predictions[id] = answer;
    }
    return { outcome: "ok", durationMs: duration(), inputTokens: tokens, predictions };
  } catch {
    // Errors can carry authorization headers or state in diagnostics. Emit only a fixed category.
    return { outcome: signal.aborted ? "timeout" : "network", durationMs: duration() };
  }
}
