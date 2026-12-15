import { z } from "zod";

export const SYSTEM_RESUME_CHANNEL = "pibot:system-resume";

export const SystemResumeEventSchema = z.strictObject({
  resumedAt: z.number().finite().positive(),
});

export type SystemResumeEvent = z.infer<typeof SystemResumeEventSchema>;
