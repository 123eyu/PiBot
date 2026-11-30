import { randomUUID } from "node:crypto";
import { GroupExecutionPlanSchema } from "@pibot/protocol-base";
import { expect, it } from "vitest";
import { stepHandoff, stepInstructions } from "./group-workflow-brief.ts";

it.each([
  ["zh", "Pi Bot 当前界面语言为中文", "The Pi Bot interface language is English"],
  ["en", "The Pi Bot interface language is English", "Pi Bot 当前界面语言为中文"],
] as const)(
  "sets the document's default language to %s without changing its planned filename",
  (language, expected, other) => {
    const folder = "/fixture";
    const workflowRunId = randomUUID();
    const plan = GroupExecutionPlanSchema.parse({
      source: { kind: "dynamic", planId: randomUUID(), originRunId: randomUUID() },
      name: "Review",
      contract: {
        steps: [
          {
            id: "review",
            title: "Review changes",
            owner: { botId: randomUUID() },
            task: "Review the changes",
            deliverables: [{ id: "report", path: "交付说明.md", kind: "md" }],
            acceptance: [{ id: "verdict", check: "verdict", deliverable: "report" }],
          },
        ],
      },
    });
    const step = plan.contract.steps?.[0];
    if (!step) throw new Error("missing fixture step");
    const text = stepInstructions(
      { ...plan, folder },
      step,
      stepHandoff(step, workflowRunId),
      language,
      "",
      undefined,
      (value) => value,
    );
    expect(text).toContain(expected);
    expect(text).not.toContain(other);
    expect(text).toContain("交付说明.md");
  },
);
