/*
 * Main ↔ live-island window contract. The island page has no script of its own; its sandboxed
 * preload draws what main sends and reports clicks and its measured size. Both directions are
 * parsed with these schemas where they arrive.
 */
import {
  MAX_LIVE_ISLAND_OPACITY,
  MIN_COMPUTER_USE_ISLAND_OPACITY,
  MIN_LIVE_ISLAND_OPACITY,
  VoiceActionSchema,
  VoiceConversationStateSchema,
} from "@pibot/protocol";
import { z } from "zod";

export const LIVE_ISLAND_STATE = "pibot-island:state";
export const LIVE_ISLAND_READY = "pibot-island:ready";
export const LIVE_ISLAND_ACTION = "pibot-island:action";
/** The largest window the page may ask for. */
export const ISLAND_MAX_SIZE = { width: 1200, height: 520 };

const line = z.string().min(1).max(400);
export const IslandAvatarSchema = z.strictObject({
  shape: z.string().max(64),
  color: z.string().max(64),
  eyes: z.string().max(64),
  image: z
    .string()
    .max(200_000)
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/u)
    .nullable(),
});
export const IslandCardSchema = z.discriminatedUnion("cardType", [
  z.strictObject({
    cardType: z.literal("approval"),
    approvalId: z.string().min(1).max(200),
    kind: z.enum(["calendar", "draft", "approval", "review"]),
    highRisk: z.boolean().optional(),
    /** Nothing in it is cut short: its text says what a yes means. */
    full: z.literal(true).optional(),
    title: line,
    summary: line.optional(),
    reviewNote: line.optional(),
    /** A card of the conversation: its answers go through conversation mode. */
    voice: z.literal(true).optional(),
    /** High risk: Allow first asks for this second click. */
    confirmLabel: line.optional(),
    reviewedDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    expiresAt: z.number().int().nonnegative(),
    durationMs: z.number().int().positive(),
    openLabel: line,
    denyLabel: line,
    allowLabel: line.optional(),
    reviewLabel: line.optional(),
  }),
  z.strictObject({
    cardType: z.literal("handoff"),
    id: z.string().min(1).max(200),
    title: line,
    body: line,
    /** A "needs you" card's third line: what the Bot does once the person is done. */
    after: line.optional(),
    /**
     * The blocking dialog in global points (main only, never drawn): the island moves off it so
     * the person can see and answer it.
     */
    avoid: z
      .strictObject({
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().finite().positive(),
        height: z.number().finite().positive(),
      })
      .optional(),
    expiresAt: z.number().int().nonnegative(),
    durationMs: z.number().int().positive(),
    openLabel: line,
    declineLabel: line,
    primaryLabel: line,
    settingsPane: z.enum(["accessibility", "screen"]).optional(),
    settingsLabel: line.optional(),
  }),
]);
export const IslandItemSchema = z.strictObject({
  key: z.string().min(1).max(200),
  name: line,
  text: line,
  /** Localized location of a run on a paired device. */
  runner: line.optional(),
  /** Accessible name of the row's open button. */
  open: line,
  avatar: IslandAvatarSchema,
  startedAt: z.number().int().nonnegative(),
  /** Waiting for the user (an approval or handoff): the avatars-only island shows who and what. */
  waiting: z.boolean().optional(),
  /** Expanded card shown directly underneath the pill for simple confirmations and handoffs. */
  card: IslandCardSchema.optional(),
});
export const IslandGuardRowSchema = z.strictObject({
  botId: z.string().min(1).max(200),
  /** One Bot can have a row for each of its tasks. */
  runId: z.string().min(1).max(200),
  botName: line,
  avatar: IslandAvatarSchema,
  color: z
    .string()
    .regex(/^[a-z]{1,20}$/)
    .optional(),
  mode: z.enum(["background", "foreground", "paused", "waiting", "done"]),
  stopped: z.literal(true).optional(),
  text: line,
  resumeLabel: line.optional(),
  pausedAt: z.number().int().nonnegative().optional(),
  hasTarget: z.boolean().optional(),
  canPause: z.boolean(),
  canResume: z.boolean(),
  showEscHint: z.boolean(),
  showBackgroundHint: z.boolean().optional(),
  confirm: z
    .strictObject({
      requestId: z.string().min(1).max(200),
      text: line,
      detail: line.optional(),
      allowLabel: line.optional(),
      expiresAt: z.number().int().nonnegative().optional(),
      durationMs: z.number().int().positive().optional(),
      skipAppLabel: line.optional(),
    })
    .nullable(),
});
export const IslandGuardStateSchema = z.strictObject({
  labels: z.strictObject({
    pause: line,
    resume: line,
    stop: line,
    allow: line,
    skip: line,
    escHint: line,
    backgroundHint: line,
    hint: line,
    pausedFor: line,
    viewLog: line,
    openChat: line,
    stopShortcut: line,
  }),
  rows: z.array(IslandGuardRowSchema).min(1).max(20),
});
const IslandViewObjectSchema = z.strictObject({
  mode: z.enum(["full", "avatars"]),
  opacity: z.number().int().min(MIN_LIVE_ISLAND_OPACITY).max(MAX_LIVE_ISLAND_OPACITY),
  labels: z.strictObject({
    previous: line,
    next: line,
    /** Templates with `{count}`. */
    working: line,
    /** Template with `{count}` and `{summary}` for concurrent Bots tucked under computer-use. */
    othersWorking: line,
    expand: line,
    cycle: line,
    seconds: line,
    minutes: line,
    hours: line,
  }),
  items: z.array(IslandItemSchema).max(20),
  guard: IslandGuardStateSchema.optional(),
  /** One-time shortcut tip shown underneath the computer-use control bar. */
  computerTip: z
    .strictObject({
      before: line,
      shortcut: line,
      after: z.string().max(400),
      gotIt: line,
    })
    .optional(),
  /** Conversation mode is on and its own band is out of sight. */
  voice: z
    .strictObject({
      state: VoiceConversationStateSchema,
      caption: z.literal(true).optional(),
      text: line,
      problem: z.boolean(),
      mute: z.strictObject({ on: z.boolean(), label: line }).optional(),
      /** Something was heard and waits to be sent: the button that takes it back. */
      undoLabel: line.optional(),
      offLabel: line,
    })
    .optional(),
  /** Brief outcome feedback shown right after answering a confirmation directly on the island. */
  feedback: z
    .strictObject({
      text: line,
      tone: z.enum(["ok", "neutral", "error"]),
    })
    .optional(),
});
export const IslandStateSchema = IslandViewObjectSchema.extend({
  theme: z.enum(["light", "dark"]),
})
  .refine(
    (view) =>
      view.items.length > 0 ||
      view.guard !== undefined ||
      view.feedback !== undefined ||
      view.voice !== undefined,
  )
  .refine((view) => !view.guard || view.opacity >= MIN_COMPUTER_USE_ISLAND_OPACITY);
export type IslandState = z.infer<typeof IslandStateSchema>;
export type IslandPresentation = { title: string; view: z.infer<typeof IslandViewObjectSchema> };
export const IslandGuardActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.enum(["pause", "resume", "stop"]),
    botId: z.string().min(1).max(200),
    runId: z.string().min(1).max(200),
  }),
  z.strictObject({ kind: z.literal("stopAll") }),
  z.strictObject({
    kind: z.literal("foreground"),
    requestId: z.string().min(1).max(200),
    allow: z.boolean(),
    skipFutureAsk: z.boolean().optional(),
  }),
]);
export const IslandActionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("open"), key: z.string().min(1).max(200) }),
  // The pill's laid-out size, so the window covers only the pill and not the screen around it.
  z.strictObject({
    kind: z.literal("size"),
    width: z.number().int().min(1).max(ISLAND_MAX_SIZE.width),
    height: z.number().int().min(1).max(ISLAND_MAX_SIZE.height),
  }),
  z.strictObject({
    kind: z.literal("drag"),
    phase: z.enum(["start", "move", "end"]),
  }),
  z.strictObject({
    kind: z.literal("guard"),
    action: IslandGuardActionSchema,
  }),
  z.strictObject({
    kind: z.literal("guardOpen"),
    botId: z.string().min(1).max(200),
    runId: z.string().min(1).max(200),
    destination: z.enum(["chat", "log"]),
  }),
  z.strictObject({
    kind: z.literal("approval"),
    approvalId: z.string().min(1).max(200),
    approvalKind: z.enum(["calendar", "draft", "approval", "review"]),
    decision: z.enum(["allow", "deny"]),
    reviewedDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("handoff"),
    id: z.string().min(1).max(200),
    action: z.enum(["continue", "decline", "settings"]),
    pane: z.enum(["accessibility", "screen"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("dismissTip"),
    tip: z.literal("computer"),
  }),
  z.strictObject({ kind: z.literal("voice"), action: VoiceActionSchema }),
  z.strictObject({
    kind: z.literal("focus"),
  }),
]);
export type IslandAction = z.infer<typeof IslandActionSchema>;
export type IslandSupport = "supported" | "wayland" | "no_display";
/**
 * Whether this session can keep a small non-focusable window on top at a chosen position.
 * Electron runs natively on Wayland there, and Wayland lets neither place nor raise windows.
 */
export function liveIslandSupport(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): IslandSupport {
  if (platform !== "linux") return "supported";
  if (env.XDG_SESSION_TYPE === "wayland" || env.WAYLAND_DISPLAY) return "wayland";
  return env.DISPLAY ? "supported" : "no_display";
}
