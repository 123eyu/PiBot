import { z } from "zod";

/**
 * The signed connector library: portable application packages Pi Bot publishes, each pinned by
 * size and SHA-256 in a catalog signed with a key compiled into the app. An entry also states what
 * the package may do (its permissions, checked against the package at install time) and a policy
 * that can only narrow what the app would otherwise allow.
 *
 * Every released app reads newer catalogs too, so what it does not know follows one rule. Texts and
 * the display parts (`guide`, `family`) drop unknown fields. Everywhere else in an entry (what it
 * may do, its policy, its files and digests) an unknown field refuses that one package, and the
 * others stay usable. A package that needs a newer app says so with the `minApp` of its entry.
 *
 * The catalog's own `minApp` and `format` stay as they are: an app they shut out gets no new
 * packages at all. Withdrawals still reach it, because they are read on their own first.
 */
const Localized = z.object({ zh: z.string().max(2000), en: z.string().max(2000) });
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const ToolName = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const Digest = z.string().regex(/^[a-f0-9]{64}$/);
/** A host, or host:port. Without a port it means 80 and 443, as in the package's own list. */
const Domain = z
  .string()
  .max(260)
  .regex(
    /^(?=[^:]{1,253}(?::|$))(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+(?::[1-9][0-9]{0,4})?$/,
  )
  .refine((site) => Number(site.split(":")[1] ?? 443) <= 65535);

export const ConnectorCatalogCategorySchema = z.enum([
  "development",
  "documents",
  "local",
  "communication",
  "productivity",
  "lifestyle",
]);
export type ConnectorCatalogCategory = z.infer<typeof ConnectorCatalogCategorySchema>;

/** What a package may do. Install compares it with the package; an update compares the two. */
export const ConnectorPermissionsSchema = z.strictObject({
  /** Exactly the package's server.networkDomains, as a set. */
  networkDomains: z.array(Domain).max(32),
  /** The settings the person fills in; `secret` ones are kept in the keychain. */
  credentials: z
    .array(
      z.strictObject({
        key: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
        secret: z.boolean(),
        title: Localized,
        /** Works without it: the install does not ask, the app's page takes it later. */
        optional: z.literal(true).optional(),
      }),
    )
    .max(16),
  readTools: z.array(ToolName).max(200),
  writeTools: z.array(ToolName).max(200),
  /** Write tools that publish to other people as the connected account. */
  outwardTools: z.array(ToolName).max(200),
  /** The package runs its own code on this computer (inside the plugin sandbox). */
  localCode: z.boolean(),
  dataLeavesDevice: Localized,
});
export type ConnectorPermissions = z.infer<typeof ConnectorPermissionsSchema>;

/**
 * Applied only to packages installed from the signed catalog, and only to narrow: a tool is
 * read-only only when both the server and this list say so; a matching tool always counts as
 * outward publishing. Unsigned and ZIP imports never get one.
 */
export const ConnectorCatalogPolicySchema = z.strictObject({
  readOnlyTools: z.array(ToolName).max(200),
  outwardPublishToolPatterns: z.array(z.string().min(1).max(512)).max(32),
  toolDescriptions: z.record(ToolName, Localized).optional(),
  // Only a heading: one this version does not know falls back to the default.
  category: ConnectorCatalogCategorySchema.optional().catch(undefined),
});
export type ConnectorCatalogPolicy = z.infer<typeof ConnectorCatalogPolicySchema>;

/**
 * The package in the person's own words. Presentation only: what a tool may do, and which tools
 * ask first, always comes from the permissions and the policy. Entries without one stay valid.
 */
export const ConnectorCatalogGuideSchema = z.object({
  icon: z
    .enum(["code", "mail", "document", "weather", "map", "package", "chat", "web"])
    .optional()
    .catch(undefined),
  /** What it can see, as a phrase that completes "It can see …". */
  sees: Localized,
  /** One thing to ask a Bot first. */
  example: Localized,
  /** Where the key comes from. */
  keyHelp: Localized.optional(),
  /** A short action for each write tool ("create issues"). */
  toolTitles: z.record(ToolName, Localized),
});
export type ConnectorCatalogGuide = z.infer<typeof ConnectorCatalogGuideSchema>;

/** One thing a package can do, switched on or off as a whole. */
export const ConnectorAbilitySchema = z.object({
  id: Id,
  name: Localized,
  tools: z.array(ToolName).min(1).max(100),
  /** The permission this ability needs, where the person sets those at the platform. */
  needs: Localized.optional(),
});
export type ConnectorAbility = z.infer<typeof ConnectorAbilitySchema>;

/**
 * The platform a package belongs to, as people name it (Feishu, Mail). Packages with the same
 * family id are different ways to connect that one platform, so the library shows them as one app.
 * Presentation, except that every write tool outside `connectTools` starts turned off.
 */
export const ConnectorFamilySchema = z.object({
  id: Id,
  name: Localized,
  way: z.object({
    name: Localized,
    /** One plain line each: what connecting this way gives, and what it does not. */
    can: Localized,
    cannot: Localized.optional(),
    /** Asks the person to register an app of their own; never offered first. */
    advanced: z.boolean(),
    order: z.number().int().min(0).max(100),
  }),
  abilities: z.array(ConnectorAbilitySchema).min(1).max(30),
  /** Signing in, signing out and checking the connection; part of no ability. */
  connectTools: z.array(ToolName).max(20),
});
export type ConnectorFamily = z.infer<typeof ConnectorFamilySchema>;

export const ConnectorCatalogItemSchema = z.strictObject({
  id: Id,
  /** Every published package is a new pinned version; there is no "latest" pointer. */
  version: z.number().int().positive(),
  applicationId: Id,
  publisher: z.literal("pibot"),
  name: Localized,
  description: Localized,
  platforms: z
    .array(z.enum(["darwin", "linux", "win32"]))
    .min(1)
    .max(3),
  minApp: z.string().max(50).optional(),
  documentationUrl: z.url({ protocol: /^https$/ }).optional(),
  archive: z.string().regex(/^packages\/[a-z0-9][a-z0-9-]*\.v[1-9][0-9]*\.zip$/),
  sha256: Digest,
  bytes: z
    .number()
    .int()
    .positive()
    .max(32 * 1024 * 1024),
  sdk: z
    .strictObject({
      name: z.string().max(100),
      version: z.string().max(50),
      tarballSha256: Digest,
      mcpServer: z.string().max(50).nullable(),
    })
    .optional(),
  permissions: ConnectorPermissionsSchema,
  policy: ConnectorCatalogPolicySchema,
  guide: ConnectorCatalogGuideSchema.optional(),
  family: ConnectorFamilySchema.optional(),
});
export type ConnectorCatalogItem = z.infer<typeof ConnectorCatalogItemSchema>;

/**
 * A pinned package that must no longer run; checked on every catalog check. An unknown field must
 * never keep a withdrawal from being applied, so it is dropped here.
 */
export const ConnectorRevocationSchema = z.object({
  id: Id,
  version: z.number().int().positive(),
  sha256: Digest,
  reason: Localized,
});
export type ConnectorRevocation = z.infer<typeof ConnectorRevocationSchema>;

/**
 * The part of any signed catalog that every app applies, also from one it cannot use otherwise (a
 * later format, or made for newer apps). A withdrawal it cannot read must not hold up the others.
 */
export const ConnectorWithdrawalsSchema = z.object({
  generatedAt: z.iso.datetime(),
  // No limit of its own: refusing a long list would let every withdrawn package run on.
  revoked: z.array(z.unknown()).transform((items) =>
    items.flatMap((item) => {
      const read = ConnectorRevocationSchema.safeParse(item);
      return read.success ? [read.data] : [];
    }),
  ),
});
export type ConnectorWithdrawals = z.infer<typeof ConnectorWithdrawalsSchema>;

export const ConnectorCatalogSchema = z.object({
  format: z.literal(1),
  generatedAt: z.iso.datetime(),
  minApp: z.string().max(50),
  entries: z
    .array(z.unknown())
    .max(500)
    .transform((items) =>
      items.flatMap((item) => {
        const read = ConnectorCatalogItemSchema.safeParse(item);
        return read.success ? [read.data] : [];
      }),
    ),
  revoked: z.array(ConnectorRevocationSchema).max(1000),
});
export type ConnectorCatalog = z.infer<typeof ConnectorCatalogSchema>;

// Release trust list. PRODUCTION KEY GOES HERE: paste the release public key (PEM, Ed25519) made
// on the release machine; its private half never enters a repository. Until then a release build
// trusts nothing and the library shows "not available in this build".
export const CONNECTOR_CATALOG_RELEASE_KEYS: readonly string[] = [];

// Staging-only key for development builds. A release build never trusts it, so a catalog signed
// only with it is refused there.
export const CONNECTOR_CATALOG_TEST_KEYS: readonly string[] = [
  "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAH40DmwStK3UrdwBKuCQ9rOqHqh0LOfJo3vGjCOkJV7Y=\n-----END PUBLIC KEY-----\n",
];

/** Permission changes between an installed version and an update that need the person's consent. */
export const ConnectorPermissionChangesSchema = z.strictObject({
  addedDomains: z.array(z.string().max(260)).max(32),
  addedCredentials: z.array(z.string().max(64)).max(16),
  addedWriteTools: z.array(ToolName).max(200),
  addedOutwardTools: z.array(ToolName).max(200),
});
export type ConnectorPermissionChanges = z.infer<typeof ConnectorPermissionChangesSchema>;

export const ConnectorCatalogEntrySchema = z.strictObject({
  id: Id,
  version: z.number().int().positive(),
  name: Localized,
  description: Localized,
  category: ConnectorCatalogCategorySchema,
  platforms: ConnectorCatalogItemSchema.shape.platforms,
  documentationUrl: z.string().max(2000).nullable(),
  bytes: z.number().int().positive(),
  permissions: ConnectorPermissionsSchema,
  toolDescriptions: z.record(ToolName, Localized),
  guide: ConnectorCatalogGuideSchema.nullable(),
  /** Null for a package that is a platform of its own with nothing to choose. */
  family: ConnectorFamilySchema.nullable(),
  /** SHA-256 of the canonical permissions; install must echo it as consent. */
  consent: Digest,
  /**
   * available: can be installed; installed: this version is installed; update: an older version is
   * installed; revoked: the installed version was withdrawn (see `revokedReason`); app_too_old /
   * unsupported: cannot be installed here.
   */
  state: z.enum(["available", "installed", "update", "revoked", "app_too_old", "unsupported"]),
  installedVersion: z.number().int().positive().nullable(),
  installationId: z.string().max(100).nullable(),
  /** For `update`: what the new version adds that the installed one could not do. */
  changes: ConnectorPermissionChangesSchema.nullable(),
  revokedReason: Localized.nullable(),
  /**
   * For `revoked`: `version` above replaces the withdrawn one and can be installed here. `resume`:
   * the app was on when it was stopped, so the replacement turns it back on. `needsConsent`: what
   * it may do differs from what the person agreed to.
   */
  fix: z.strictObject({ resume: z.boolean(), needsConsent: z.boolean() }).nullable(),
});
export type ConnectorCatalogEntry = z.infer<typeof ConnectorCatalogEntrySchema>;

export const ConnectorCatalogStateSchema = z.strictObject({
  /**
   * never: not checked yet; ready: a verified catalog is cached; untrusted: this build has no key
   * it may trust; unavailable: the last check failed (see `error`).
   */
  status: z.enum(["never", "ready", "untrusted", "unavailable"]),
  checkedAt: z.iso.datetime().nullable(),
  error: z
    .enum(["offline", "server", "signature", "format", "too_large", "app_too_old", "older"])
    .nullable(),
  entries: z.array(ConnectorCatalogEntrySchema).max(500),
});
export type ConnectorCatalogState = z.infer<typeof ConnectorCatalogStateSchema>;

const empty = z.union([z.undefined(), z.strictObject({})]);
export const ConnectorCatalogMethods = {
  /** The cached, verified catalog with local install state; reads nothing from the network. */
  "connectorCatalog.get": { params: empty, result: ConnectorCatalogStateSchema },
  /** Downloads and verifies the catalog, then disables any installed package it revokes. */
  "connectorCatalog.check": {
    params: empty,
    timeoutMs: 75_000,
    result: ConnectorCatalogStateSchema,
  },
  /** Installs or updates one pinned entry; `consent` is the entry's permissions digest. */
  "connectorCatalog.install": {
    params: z.strictObject({
      id: Id,
      version: z.number().int().positive(),
      consent: Digest,
      /** Tools the person switched off while setting it up; off before the app first starts. */
      off: z.array(ToolName).max(200).optional(),
    }),
    timeoutMs: 330_000,
    result: z.strictObject({
      installationId: z.string().max(100),
      version: z.number().int().positive(),
      /** The package needs settings (an API key) before it can start. */
      needsSetup: z.boolean(),
    }),
  },
} as const;
