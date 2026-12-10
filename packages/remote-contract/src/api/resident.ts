import { z } from "zod";

export const ResidentHostKindSchema = z.enum(["desktop", "resident"]);
export const ResidentHostInfoSchema = z.strictObject({
  hostKind: ResidentHostKindSchema,
  setupNeeded: z.boolean(),
  isolationAvailable: z.boolean().optional(),
});
/** Explicitly reviewed model setup methods, never the whole desktop settings surface. */
export const residentModelMethods = [
  "providers.list",
  "providers.setApiKey",
  "providers.test",
  "models.refresh",
  "customProviders.upsert",
  "settings.set",
] as const;
