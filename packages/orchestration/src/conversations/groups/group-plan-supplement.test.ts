import { expect, it } from "vitest";
import { planSupplement } from "./group-plan-supplement.ts";
import type { GroupService } from "./group-service.ts";

it("carries revision feedback into the original cycle and budget only after Modify", () => {
  const card = { status: "pending", budgetRootRunId: "original-budget" };
  const service = {
    cycles: { get: () => ({ cycleId: "original-cycle", limited: false }) },
    plans: { repo: { attemptState: () => undefined, forCycle: () => ({ card }) } },
    workflows: { repo: { activePlan: () => undefined } },
  } as unknown as GroupService;
  const group = { id: "group", conversationId: "topic" };
  expect(planSupplement(service, group)?.note).toContain("do not resubmit");
  card.status = "modify";
  expect(planSupplement(service, group)).toMatchObject({
    cycleId: "original-cycle",
    budgetRootRunId: "original-budget",
    note: expect.stringContaining("wait for the new card"),
  });
});
