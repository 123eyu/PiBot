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
  // Read-only model lists, so a phone setting up a host picks models instead of typing ids.
  "customProviders.fetchModels",
  "customProviders.fetchSavedModels",
  "settings.set",
] as const;
