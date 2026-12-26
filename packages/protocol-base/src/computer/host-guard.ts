import { z } from "zod";
import { AvatarImageSchema } from "../bots/app-profile.ts";
import { UiNavigationSchema } from "../bots/navigation.ts";
import { IdSchema } from "../core/ids.ts";
import { ComputerAppIdSchema, MAX_COMPUTER_APPS, plainText } from "./apps.ts";

// brain → background process (host) calls for the protections around operating the computer
//The always-on-top indicator, the global stop shortcut, Apple Events
// consent warm-up and the user-editable blocklist mirror. The host never decides anything
// here: it shows what brain says and reports the user's clicks back through `actions`.

import { ComputerStopKeySchema } from "./computer.ts";
import { ComputerWindowVisibilitySchema } from "./host.ts";

const label = (max: number) => z.string().trim().min(1).max(max).refine(plainText);

export const ComputerGuardModeSchema = z.enum([
  "background",
  "foreground",
  "paused",
  "waiting",
  "done",
]);
/** One row of the indicator: one Bot's run that currently holds an operation grant. */
export const ComputerGuardEntrySchema = z.strictObject({
  botId: IdSchema,
  runId: IdSchema,
  botName: label(80),
  /** The Bot's avatar colour name (e.g. "blue"); the bar's blinking dot uses the same colour. */
  botColor: z
    .string()
    .regex(/^[a-z]{1,20}$/)
    .optional(),
  /** Bot avatar rendered on the left of the live-island computer-use bar. */
  avatar: z
    .strictObject({
      shape: z.string().min(1).max(64),
      color: z.string().min(1).max(64),
      eyes: z.string().min(1).max(64),
      image: AvatarImageSchema.nullable(),
    })
    .optional(),
  /** None for a task that waits with a step outside the computer (`unread`). */
  apps: z.array(label(200)).max(MAX_COMPUTER_APPS),
  mode: ComputerGuardModeSchema,
  /** With `done`: the person stopped the task, it did not finish. */
  stopped: z.literal(true).optional(),
  pausedBy: z.enum(["user", "voice", "activity", "locked"]).nullable(),
  /** A step that may submit or send waits for something the person said that was not read yet. */
  unread: z.literal(true).optional(),
  /** Epoch timestamp when the current pause started, for the "paused 0:42" timer. */
  pausedAt: z.number().int().nonnegative().optional(),
  /** Short description of the current or pending foreground step; never typed text. */
  step: label(200).nullable(),
  /** Completed step count shown on the brief green "done" pill. */
  stepCount: z.number().int().nonnegative().optional(),
  /** The step a running plan is at, of how many, so the person sees how much is left. */
  plan: z.strictObject({ step: z.number().int().min(1), of: z.number().int().min(1) }).optional(),
  /** Conversation to open when the user clicks the control bar. */
  target: UiNavigationSchema.optional(),
  /** A foreground step waiting for "Allow / Skip" (foregroundAsk). */
  confirm: z
    .strictObject({
      requestId: IdSchema,
      action: label(200),
      appName: label(200).optional(),
      windowApp: label(200).optional(),
      visibilityReason: ComputerWindowVisibilitySchema.optional(),
      expiresAt: z.iso.datetime().optional(),
      canSkipFutureAsk: z.boolean().optional(),
    })
    .nullable(),
});
export const ComputerGuardActionSchema = z.discriminatedUnion("kind", [
  // `runId`: the row it was clicked on, so that no other task of the same Bot is touched.
  z.strictObject({
    kind: z.enum(["pause", "resume", "stop"]),
    botId: IdSchema,
    runId: IdSchema.optional(),
  }),
  // The global shortcut ends every task that is operating the computer. With `computerOnly` (the
  // tray menu's "Stop all computer control") those tasks go on without it.
  z.strictObject({ kind: z.literal("stopAll"), computerOnly: z.literal(true).optional() }),
  z.strictObject({
    kind: z.literal("foreground"),
    requestId: IdSchema,
    allow: z.boolean(),
    skipFutureAsk: z.boolean().optional(),
  }),
]);

export const HostComputerGuardMethods = {
  /** Full snapshot; an empty list hides the indicator and unregisters the stop shortcut. */
  "host.computerGuard.update": {
    params: z.strictObject({
      language: z.enum(["zh", "en"]),
      entries: z.array(ComputerGuardEntrySchema).max(20),
      stopKey: ComputerStopKeySchema.optional(),
    }),
    result: z.null(),
  },
  "host.computerGuard.testStopKey": {
    params: z.strictObject({ key: ComputerStopKeySchema }),
    result: z.boolean(),
  },
  /** Long poll for indicator clicks and the stop shortcut; returns early when anything arrives. */
  "host.computerGuard.actions": {
    params: z.strictObject({ waitMs: z.number().int().min(0).max(25_000) }),
    result: z.strictObject({ actions: z.array(ComputerGuardActionSchema).max(50) }),
  },
  /**
   * Sends one harmless Apple Event to each running app so macOS shows its Automation consent
   * while the user is present. Fire-and-forget; other platforms report unsupported.
   */
  "host.computerGuard.prepareAutomation": {
    params: z.strictObject({ apps: z.array(ComputerAppIdSchema).min(1).max(MAX_COMPUTER_APPS) }),
    result: z.strictObject({ supported: z.boolean(), triggered: z.number().int().nonnegative() }),
  },
  /** The user-editable part of the blocklist, mirrored into the driver's app check. */
  "host.computerGuard.blocklist": {
    params: z.strictObject({ appIds: z.array(ComputerAppIdSchema).max(500) }),
    result: z.null(),
  },
  /** The user's live-capture switch. The host keeps it off until brain says otherwise. */
  "host.computerGuard.liveCapture": {
    params: z.strictObject({ enabled: z.boolean() }),
    result: z.null(),
  },
} as const;

export type ComputerGuardEntry = z.infer<typeof ComputerGuardEntrySchema>;
export type ComputerGuardAction = z.infer<typeof ComputerGuardActionSchema>;
export type ComputerGuardMode = z.infer<typeof ComputerGuardModeSchema>;
export type HostComputerGuardMethod = keyof typeof HostComputerGuardMethods;
export type HostComputerGuardParams = {
  [K in HostComputerGuardMethod]: z.input<(typeof HostComputerGuardMethods)[K]["params"]>;
};
export type HostComputerGuardResults = {
  [K in HostComputerGuardMethod]: z.output<(typeof HostComputerGuardMethods)[K]["result"]>;
};
