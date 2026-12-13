import { z } from "zod";

export const ResidentHostKindSchema = z.enum(["desktop", "resident"]);
/** Why the Bot browser cannot run on this host; each has its own plain-language line. */
export const ResidentBrowserUnavailableSchema = z.enum([
  "chromium_unsupported_platform",
  "chromium_snap_only",
  "chromium_operator_path_invalid",
  "chromium_sandbox_unavailable",
  "chromium_root_needs_no_sandbox",
  "chromium_libraries_missing",
  "chromium_exited",
]);
/**
 * The headless Bot browser of a resident host: ready on an installed or downloaded Chromium,
 * waiting for the person to agree to the pinned download, downloading, or unavailable.
 */
export const ResidentBrowserStatusSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("ready"),
    source: z.enum(["operator", "system", "downloaded"]),
    version: z.string().max(40).optional(),
    /** False only when the operator turned Chromium's sandbox off for a container. */
    sandbox: z.boolean(),
  }),
  z.strictObject({
    state: z.literal("needs_download"),
    version: z.string().max(40),
    bytes: z.number().int().positive(),
    /** The last attempt failed (network or checksum); the card offers it again. */
    failed: z.literal(true).optional(),
  }),
  z.strictObject({ state: z.literal("downloading") }),
  z.strictObject({ state: z.literal("unavailable"), reason: ResidentBrowserUnavailableSchema }),
]);
export type ResidentBrowserStatus = z.infer<typeof ResidentBrowserStatusSchema>;
export const ResidentHostInfoSchema = z.strictObject({
  hostKind: ResidentHostKindSchema,
  setupNeeded: z.boolean(),
  isolationAvailable: z.boolean().optional(),
  /** Only for a phone that asked (`residentBrowser`); older phones reject unknown keys. */
  browser: ResidentBrowserStatusSchema.optional(),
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
