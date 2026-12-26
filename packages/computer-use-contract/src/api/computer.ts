import {
  ComputerAlwaysSchema,
  ComputerAlwaysScopeSchema,
  ComputerAppIdSchema,
  ComputerAppSchema,
  ComputerBlocklistEntrySchema,
  ComputerGrantResolveSchema,
  ComputerGrantSchema,
  ComputerInstalledAppsSchema,
  ComputerPermissionKindSchema,
  ComputerPermissionsSchema,
  ComputerResetPermissionsResultSchema,
  ComputerSettingsSchema,
  ComputerStateSchema,
  ComputerStepIdParamsSchema,
  ComputerStepSchema,
  ComputerStopKeySchema,
  IdSchema,
  ImageContentSchema,
  PageSchema,
  ScopedComputerAlwaysSchema,
  ThumbnailContentSchema,
} from "@pibot/protocol-base";
import { z } from "zod";

const ok = z.strictObject({ ok: z.literal(true) });
const noParams = z.union([z.undefined(), z.strictObject({})]);
const botId = z.strictObject({ botId: IdSchema });
export const ComputerMethods = {
  "computer.grant.resolve": {
    params: ComputerGrantResolveSchema,
    result: z.strictObject({ ok: z.literal(true), grant: ComputerGrantSchema.nullable() }),
  },
  "computer.grants": {
    params: PageSchema.extend({
      botId: IdSchema.optional(),
      runId: IdSchema.optional(),
      groupId: IdSchema.optional(),
    }),
    result: z.array(ComputerGrantSchema).max(200),
  },
  // Stops the Bot's current run and revokes the run's grant; the always-list is untouched.
  "computer.stop": { params: botId, result: ok },
  // `by: "voice"`: conversation mode heard the person start talking; the Bot waits at its next
  // step and the window resumes it once what they said has been passed on. `runId`: only the task
  // of that run; without it, only a task that waits alone goes on.
  "computer.pause": {
    params: z.strictObject({
      botId: IdSchema,
      runId: IdSchema.optional(),
      by: z.literal("voice").optional(),
      holdId: IdSchema.optional(),
      // Asked for by word: also commands, pages and whatever else changes something wait.
      everything: z.literal(true).optional(),
    }),
    result: ok,
  },
  // `by: "voice"` ends only a voice hold; a pause the person asked for stays until they resume.
  // `said`: there were words for the Bot, so the task must have been given them; "unsure": only a
  // sound like "um", which people also make to agree.
  "computer.resume": {
    params: z.strictObject({
      botId: IdSchema,
      runId: IdSchema.optional(),
      by: z.literal("voice").optional(),
      holdId: IdSchema.optional(),
      lost: z.literal(true).optional(),
      said: z.union([z.literal(true), z.literal("unsure")]).optional(),
    }),
    result: ok,
  },
  // The user's answer on a "come help for a moment" card (chat or inbox).
  "computer.handoff.resolve": {
    params: z.strictObject({ id: IdSchema, action: z.enum(["continue", "decline"]) }),
    result: ok,
  },
  "computer.foreground.resolve": {
    params: z.strictObject({
      requestId: IdSchema,
      allow: z.boolean(),
      skipFutureAsk: z.boolean().optional(),
    }),
    result: ok,
  },
  // Snapshot for reconnecting windows; later changes arrive as `computer.state` events.
  /** For the desktop window alone; no apps means the choice is over. */
  "computer.appChoice.get": {
    params: z.strictObject({ messageId: IdSchema }),
    result: z.strictObject({
      apps: z
        .array(z.strictObject({ name: z.string().max(200), hint: z.string().max(300).optional() }))
        .max(5),
    }),
  },
  /** `pick` is the place in that list; null closes it without a choice. */
  "computer.appChoice.pick": {
    timeoutMs: 95_000,
    params: z.strictObject({
      messageId: IdSchema,
      pick: z.number().int().min(0).max(4).nullable(),
      /** Closed in conversation mode. */
      spoken: z.literal(true).optional(),
    }),
    result: ok,
  },
  "computer.status": { params: noParams, result: z.array(ComputerStateSchema).max(200) },
  "computer.permissions": { params: noParams, result: ComputerPermissionsSchema },
  "computer.openSystemSettings": {
    params: z.strictObject({ pane: ComputerPermissionKindSchema }),
    result: ok,
  },
  "computer.resetPermissions": {
    params: z.strictObject({ pane: z.enum(["accessibility", "screen"]).optional() }),
    result: ComputerResetPermissionsResultSchema,
  },
  "computer.always.get": {
    params: ComputerAlwaysScopeSchema,
    result: ScopedComputerAlwaysSchema.nullable(),
  },
  "computer.always.set": {
    params: z.union([
      botId.extend({ groupId: z.never().optional(), apps: ComputerAlwaysSchema.shape.apps }),
      z.strictObject({
        groupId: IdSchema,
        botId: z.never().optional(),
        apps: ComputerAlwaysSchema.shape.apps,
      }),
    ]),
    result: ScopedComputerAlwaysSchema,
  },
  "computer.always.clear": { params: ComputerAlwaysScopeSchema, result: ok },
  "computer.blocklist.list": {
    params: noParams,
    result: z.array(ComputerBlocklistEntrySchema).max(500),
  },
  "computer.blocklist.add": {
    params: z.strictObject({ app: ComputerAppSchema }),
    result: ComputerBlocklistEntrySchema,
  },
  "computer.blocklist.remove": {
    params: z.strictObject({ appId: ComputerAppIdSchema }),
    result: ok,
  },
  "computer.settings.get": { params: noParams, result: ComputerSettingsSchema },
  "computer.settings.set": {
    params: ComputerSettingsSchema.pick({ screenshotRetentionDays: true }),
    result: ComputerSettingsSchema,
  },
  "computer.settings.liveCapture": {
    params: z.strictObject({ enabled: z.boolean() }),
    result: ComputerSettingsSchema,
  },
  "computer.settings.stopKey": {
    params: z.strictObject({ key: ComputerStopKeySchema }),
    result: z.strictObject({ saved: z.boolean() }),
  },
  "computer.steps": {
    params: PageSchema.extend({
      from: z.iso.datetime().optional(),
      botId: IdSchema.optional(),
      runId: IdSchema.optional(),
      groupId: IdSchema.optional(),
    }),
    result: z.array(ComputerStepSchema).max(200),
  },
  "computer.screenshot.thumbnail": {
    params: ComputerStepIdParamsSchema,
    result: ThumbnailContentSchema,
  },
  // "Click to see larger": bounded by the attachment image limit, fetched one at a time.
  "computer.screenshot.view": {
    params: ComputerStepIdParamsSchema.extend({ format: z.literal("png").optional() }),
    result: ImageContentSchema,
  },
  // Apps installed on this computer for the blocklist, always-list and routine pickers.
  // brain forwards `host.computer.installedApps` without icon paths (the renderer cannot read files).
  "computer.installedApps": { params: noParams, result: ComputerInstalledAppsSchema },
} as const;
export const ComputerEvents = {
  "computer.step": z.strictObject({ step: ComputerStepSchema }),
  "computer.state": ComputerStateSchema,
} as const;
