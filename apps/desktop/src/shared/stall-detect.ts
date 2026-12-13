import { z } from "zod";

export const STALL_DETECT_ARG = "--pibot-stall-detect";
export const STALL_DETECT_CHANNEL = "pibot:stall-detected";

const SAFE_TAG = /^[a-z][a-z0-9-]{0,31}$/;
const SAFE_ROLE = /^[a-z][a-z0-9_-]{0,31}$/;
const SAFE_ID = /^[a-zA-Z0-9._-]{1,64}$/;

/**
 * Structured renderer stall diagnostic sent over IPC in dev/test builds only.
 * Strict regex bounds guarantee freeform chat text, filenames or secrets can never cross IPC.
 */
export const RendererStallReportSchema = z.strictObject({
  kind: z.enum(["ui_spinner_stalled", "ui_card_no_enabled_action"]),
  tag: z.string().regex(SAFE_TAG),
  role: z.string().regex(SAFE_ROLE).optional(),
  testId: z.string().regex(SAFE_ID).optional(),
  componentHint: z.string().regex(SAFE_ID).optional(),
  route: z.string().regex(SAFE_ROLE).optional(),
  stalledMs: z.number().int().nonnegative().max(86_400_000),
  lastRpcAgoMs: z.number().int().nonnegative().max(86_400_000).optional(),
  buttonCount: z.number().int().nonnegative().max(500).optional(),
});

export type RendererStallReport = z.infer<typeof RendererStallReportSchema>;

export function resolveStallDetectEnabled(dev: boolean, env: Readonly<NodeJS.ProcessEnv>): boolean {
  if (env.PIBOT_STALL_DETECT === "0") return false;
  return dev || env.PIBOT_STALL_DETECT === "1" || env.PIBOT_TEST_PACKAGE === "1";
}
