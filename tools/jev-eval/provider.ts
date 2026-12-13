import { type BoxLabel, isBoxLabel, type Label, type Question, type Sample } from "./types.ts";

export const model = "jev-1.14.0";
export const inputCostPerToken = 0.042 / 1_000_000;
/** Production runtime latency target; eval records exact <=800ms rate while using a wider transport budget so slow responses still yield accuracy data. */
export const timeoutMs = 800;
export const transportTimeoutMs = 4000;
export interface Prediction {
  answer: Label;
  probability: number;
  confidence?: number;
  yesProbability?: number;
}
export interface Response {
  outcome: "ok" | "timeout" | "network" | "invalid" | "auth" | "rate_limit" | "http";
  durationMs: number;
  withinSla?: boolean;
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
  if (question.type === "box") {
    const rawBox = value.box;
    if (!isBoxLabel(rawBox)) return undefined;
    const conf =
      value.confidence === null ? 0 : probability(value.confidence) ? value.confidence : -1;
    if (conf < 0) return undefined;
    return {
      answer: rawBox as BoxLabel,
      probability: conf,
      confidence: conf,
    };
  }
  if (!probability(value.confidence)) return undefined;
  if (question.type === "choice") {
    const keys = Object.keys(question.criteria);
    const probabilities = distribution(value.probabilities, keys);
    if (!probabilities || typeof value.choice !== "string" || !keys.includes(value.choice))
      return undefined;
    return {
      answer: value.choice,
      probability: probabilities[value.choice] ?? 0,
      confidence: value.confidence,
    };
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
  return {
    answer,
    probability: probabilities[String(answer)] ?? 0,
    confidence: value.confidence,
  };
}

export async function evaluate(
  key: string,
  sample: Sample,
  strictTimeout = false,
): Promise<Response> {
  const start = performance.now();
  const signal = AbortSignal.timeout(strictTimeout ? timeoutMs : transportTimeoutMs);
  const duration = () => performance.now() - start;
  const hasImages = !!sample.assets && Object.keys(sample.assets).length > 0;
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    };
    if (hasImages) headers["TypeSafe-Danger-Zone-Images"] = "true";
    const response = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST",
      redirect: "error",
      signal,
      headers,
      // Every question sees the very same synthetic state. Expected labels and sample IDs never leave the machine.
      body: JSON.stringify({
        model,
        state: sample.state,
        questions: sample.questions,
        ...(hasImages ? { assets: sample.assets } : {}),
      }),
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
    const ms = duration();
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
      return { outcome: "invalid", durationMs: ms };
    const predictions: Record<string, Prediction> = {};
    for (const [id, question] of Object.entries(sample.questions)) {
      const answer = decode(question, answers[id]);
      if (!answer) return { outcome: "invalid", durationMs: ms, inputTokens: tokens };
      predictions[id] = answer;
    }
    return {
      outcome: "ok",
      durationMs: ms,
      withinSla: ms <= timeoutMs,
      inputTokens: tokens,
      predictions,
    };
  } catch {
    // Errors can carry authorization headers or state in diagnostics. Emit only a fixed category.
    return { outcome: signal.aborted ? "timeout" : "network", durationMs: duration() };
  }
}
