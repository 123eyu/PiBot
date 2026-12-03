import type { WorkspaceFileAccess } from "@pibot/brain/orchestration-kit";
import {
  type ImageGenerationOptions,
  ImagePromptSchema,
  type WorkflowStep,
} from "@pibot/protocol-base";
import { z } from "zod";
import { handoffPaths } from "./group-handoff-check.ts";
import type { StoredWorkflow } from "./group-workflow-snapshot.ts";

const PROMPTS_MAX_BYTES = 256 * 1024;
const PromptListSchema = z.union([
  z.array(ImagePromptSchema).min(1).max(10),
  z
    .strictObject({ prompts: z.array(ImagePromptSchema).min(1).max(10) })
    .transform((v) => v.prompts),
]);

/**
 * What an image member's plan step generates. Prompts written by an earlier step are read here,
 * when the step starts, so the pictures follow the file that step actually delivered. A string is
 * the reason the step cannot start.
 */
export async function imageStepGeneration(
  workflow: StoredWorkflow,
  definition: WorkflowStep,
  access: WorkspaceFileAccess,
  signal: AbortSignal,
): Promise<ImageGenerationOptions | string> {
  const images = definition.images;
  if (!images) return "image_step_prompts_missing";
  let prompts = images.prompts;
  if (!prompts) {
    const [input] = definition.inputs ?? [];
    const path = input
      ? workflow.contract.steps
          ?.find((step) => step.id === input.stepId)
          ?.deliverables.find((item) => item.id === input.deliverableId)?.path
      : undefined;
    if (!path) return "image_step_prompts_missing";
    let data: Buffer | undefined;
    for (const candidate of handoffPaths(workflow.folder, path, access.paths)) {
      data = (await access.read(workflow.folder, candidate, signal, PROMPTS_MAX_BYTES))?.data;
      if (data) break;
    }
    if (!data) return "image_step_prompts_missing";
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.toString("utf8"));
    } catch {
      return "image_step_prompts_invalid";
    }
    const list = PromptListSchema.safeParse(parsed);
    if (!list.success) return "image_step_prompts_invalid";
    prompts = list.data;
  }
  if (prompts.length !== definition.deliverables.length) return "image_step_prompts_count";
  return {
    kind: "batch",
    prompts,
    ...(images.ratio ? { ratio: images.ratio } : {}),
    ...(images.size ? { size: images.size } : {}),
  };
}
