import { expect, it } from "vitest";
import { boundedReview, parseVoiceReview } from "./voice-review.ts";

it("accepts only bounded inert wording, never decisions, markup or links", () => {
  const draft = "交给松鼠统计人数。",
    question = "要统计哪一天？";
  expect(parseVoiceReview(JSON.stringify({ draft, question }))).toEqual({ draft, question });
  for (const raw of [
    "ok",
    JSON.stringify({ draft, question, send: true }),
    JSON.stringify({ draft: "https://example.org", question }),
    JSON.stringify({ draft, question: "x".repeat(161) }),
    JSON.stringify({ draft: "<think>hidden", question }),
  ])
    expect(parseVoiceReview(raw)).toBeNull();
});

it("retries malformed local output once, dropping only fully closed reasoning wrappers", async () => {
  const draft = "把调研交给海星。",
    question = "";
  const good = JSON.stringify({ draft, question });
  const attempts: boolean[] = [];
  expect(
    await boundedReview(
      async (retry) => {
        attempts.push(retry);
        return retry ? `<think>internal</think>\n${good}` : "unstructured";
      },
      () => true,
      new AbortController().signal,
    ),
  ).toEqual({ draft, question });
  expect(attempts).toEqual([false, true]);
  expect(parseVoiceReview(good + good)).toBeNull();
  expect(parseVoiceReview(`<think>${good}`)).toBeNull();
});
it("drops an obsolete review and never retries it after a topic switch", async () => {
  let calls = 0;
  expect(
    await boundedReview(
      async () => {
        calls++;
        return "invalid";
      },
      () => !calls,
      new AbortController().signal,
    ),
  ).toBeNull();
  expect(calls).toBe(1);
});
