import { z } from "zod";

/** Apart from what carries it out: the tool list needs the schema and nothing behind it. */
export const DeviceLevelsToolSchema = z
  .strictObject({
    action: z.enum(["get", "set"]),
    level: z.number().int().min(0).max(100).optional(),
    step: z.number().int().min(-100).max(100).optional(),
    muted: z.boolean().optional(),
  })
  .refine(
    ({ action, level, step, muted }) =>
      [level, step, muted].filter((value) => value !== undefined).length ===
      (action === "set" ? 1 : 0),
    'action "set" takes exactly one of level, step or muted; "get" takes none',
  );
export type DeviceLevelsArgs = z.infer<typeof DeviceLevelsToolSchema>;
