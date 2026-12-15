/*
 * Main ↔ tray-popover window contract. The popover page has no script of its own (CSP
 * default-src 'none'); its sandboxed preload draws the Design 12 menu-bar / tray popover with
 * DOM APIs only and reports actions and laid-out size back to main.
 */
import { z } from "zod";
import { IslandAvatarSchema } from "./live-island.ts";

export const TRAY_POPOVER_STATE = "pibot-tray:state";
export const TRAY_POPOVER_READY = "pibot-tray:ready";
export const TRAY_POPOVER_ACTION = "pibot-tray:action";

const line = z.string().min(1).max(400);

export const TrayPopoverInboxItemSchema = z.strictObject({
  cursor: z.string().min(1).max(1024),
  title: line,
  subtitle: line.optional(),
  avatar: IslandAvatarSchema.optional(),
});
export type TrayPopoverInboxItem = z.infer<typeof TrayPopoverInboxItemSchema>;

export const TrayPopoverRunningItemSchema = z.strictObject({
  key: z.string().min(1).max(200),
  runId: z.string().min(1).max(200).optional(),
  title: line,
  step: line.optional(),
  startedAt: z.number().int().nonnegative(),
  canStop: z.boolean(),
});
export type TrayPopoverRunningItem = z.infer<typeof TrayPopoverRunningItemSchema>;

export const TrayPopoverRoutinesSchema = z.strictObject({
  title: line,
  subtitle: line.optional(),
  next: z
    .strictObject({
      routineId: z.string().min(1).max(200),
      label: line,
    })
    .optional(),
  openAllLabel: line,
  paused: z.boolean(),
  pausedLabel: line.optional(),
  resumeLabel: line.optional(),
  pauseHeader: line,
  pauseHourLabel: line,
  pauseMorningLabel: line,
  pauseIndefiniteLabel: line,
  canPause: z.boolean(),
  busy: z.boolean(),
  ready: z.boolean(),
});
export type TrayPopoverRoutines = z.infer<typeof TrayPopoverRoutinesSchema>;

export const TrayPopoverViewSchema = z.strictObject({
  platform: z.enum(["darwin", "win32", "linux"]),
  /** Only shown when the background is starting, stopping, or in an error state. */
  statusBanner: z
    .strictObject({
      text: line,
      tone: z.enum(["neutral", "warn", "danger"]),
    })
    .optional(),
  computerStopLabel: line.optional(),
  keyringLabel: line.optional(),
  inbox: z
    .strictObject({
      header: line,
      openHint: line,
      viewAllLabel: line.optional(),
      items: z.array(TrayPopoverInboxItemSchema).max(10),
    })
    .optional(),
  running: z
    .strictObject({
      header: line,
      stopLabel: line,
      items: z.array(TrayPopoverRunningItemSchema).max(10),
    })
    .optional(),
  routines: TrayPopoverRoutinesSchema.optional(),
  labels: z.strictObject({
    newChat: line,
    openApp: line,
    closeWindowTitle: line.optional(),
    closeWindowHint: line.optional(),
    quitAllTitle: line,
    quitAllHint: line,
    /** Shown on macOS only (`⌘Q`); omitted on Windows and Linux. */
    quitShortcut: line.optional(),
    seconds: line,
    minutes: line,
    hours: line,
  }),
});
export type TrayPopoverView = z.infer<typeof TrayPopoverViewSchema>;

export const TrayPopoverStateSchema = TrayPopoverViewSchema.extend({
  theme: z.enum(["light", "dark"]),
  /** True while the popover window is visible; pauses elapsed tickers when hidden. */
  visible: z.boolean(),
  /** Monotonic open counter so the preload resets transient state (e.g. expanded routines). */
  openId: z.number().int().nonnegative(),
});
export type TrayPopoverState = z.infer<typeof TrayPopoverStateSchema>;

export const TrayPopoverActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("size"),
    width: z.number().int().min(1).max(600),
    height: z.number().int().min(1).max(900),
  }),
  z.strictObject({ kind: z.literal("close") }),
  z.strictObject({ kind: z.literal("open") }),
  z.strictObject({ kind: z.literal("newChat") }),
  z.strictObject({ kind: z.literal("openInbox"), cursor: z.string().min(1).max(1024).optional() }),
  z.strictObject({ kind: z.literal("openRunning"), key: z.string().min(1).max(200) }),
  z.strictObject({ kind: z.literal("stopRun"), runId: z.string().min(1).max(200) }),
  z.strictObject({ kind: z.literal("stopComputerAll") }),
  z.strictObject({ kind: z.literal("keyringRecovery") }),
  z.strictObject({
    kind: z.literal("openRoutines"),
    routineId: z.string().min(1).max(200).optional(),
  }),
  z.strictObject({
    kind: z.literal("pauseRoutines"),
    mode: z.enum(["hour", "morning", "indefinite"]),
  }),
  z.strictObject({ kind: z.literal("resumeRoutines") }),
  z.strictObject({ kind: z.literal("closeWindow") }),
  z.strictObject({ kind: z.literal("quitAll") }),
]);
export type TrayPopoverAction = z.infer<typeof TrayPopoverActionSchema>;
