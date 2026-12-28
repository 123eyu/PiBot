import { expect, it } from "vitest";
import { parseVoiceReview } from "./voice-review.ts";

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
