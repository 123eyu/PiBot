import {
  type Answer,
  AnswerSchema,
  type JudgmentAnswer,
  type Question,
} from "@pibot/judgment-contract";

function distribution(keys: readonly string[], probabilities: Record<string, number>) {
  return (
    keys.length === Object.keys(probabilities).length &&
    keys.every((key) => Object.hasOwn(probabilities, key)) &&
    Math.abs(Object.values(probabilities).reduce((a, b) => a + b, 0) - 1) < 0.02
  );
}
export function normalize(
  question: Question,
  raw: Answer | undefined,
  threshold: number,
): JudgmentAnswer {
  const parsed = AnswerSchema.safeParse(raw);
  if (!parsed.success || parsed.data.type !== question.type) return "unknown";
  const result = parsed.data;
  // TypeSafe's confidence is normalized entropy (often 0.65-0.85 even when p >= 0.90),
  // so keep p >= threshold as the primary gate with a bounded confidence floor.
  const minConfidence = Math.min(0.65, threshold);
  if (result.type === "choice" && question.type === "choice") {
    const p = result.probabilities[result.choice];
    if (
      !Object.hasOwn(question.criteria, result.choice) ||
      !distribution(Object.keys(question.criteria), result.probabilities) ||
      p === undefined ||
      p < threshold ||
      p < Math.max(...Object.values(result.probabilities)) ||
      result.confidence < minConfidence
    )
      return "unknown";
    return {
      type: "choice",
      answer: result.choice,
      probabilities: result.probabilities,
      confidence: result.confidence,
    };
  }
  if (result.type === "noul") {
    const p = result.noul;
    return Math.max(p, 1 - p) < threshold
      ? "unknown"
      : { type: "noul", answer: p, probabilities: { true: p, false: 1 - p }, confidence: null };
  }
  if (result.type === "score" && question.type === "score") {
    const keys = question.criteria.map((_, i) => String(i));
    if (
      result.score > keys.length - 1 ||
      Math.abs(
        result.score - keys.reduce((sum, k) => sum + Number(k) * (result.probabilities[k] ?? 0), 0),
      ) > 0.15 ||
      !distribution(keys, result.probabilities) ||
      result.confidence < minConfidence
    )
      return "unknown";
    return {
      type: "score",
      answer: result.score,
      probabilities: result.probabilities,
      confidence: result.confidence,
    };
  }
  if (result.type === "box" && result.confidence !== null && result.confidence >= threshold)
    return { type: "box", answer: result.box, probabilities: null, confidence: result.confidence };
  return "unknown";
}
