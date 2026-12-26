import { z } from "zod";
import { AvatarImageSchema } from "../bots/app-profile.ts";
import { UiNavigationSchema } from "../bots/navigation.ts";
import { ComputerHandoffMessageSchema, ComputerHandoffNoticeSchema } from "../chat/notices.ts";
import { ComputerAppIdListSchema } from "../computer/apps.ts";
import { IdSchema } from "../core/ids.ts";

/** What a busy Bot is doing, as the live island groups it (and the user filters it). */
export const LiveIslandKindSchema = z.enum(["chat", "group", "routine", "waiting"]);
export type LiveIslandKind = z.infer<typeof LiveIslandKindSchema>;
export const LIVE_ISLAND_KINDS = LiveIslandKindSchema.options;
/** `full`: avatar, name and task; `avatars`: only the avatars and a count. */
export const LiveIslandContentSchema = z.enum(["full", "avatars"]);
export const DEFAULT_LIVE_ISLAND_OPACITY = 100;
export const MIN_LIVE_ISLAND_OPACITY = 30;
/** Computer-use safety floor: the control bar stays readable even when the island is dimmed. */
export const MIN_COMPUTER_USE_ISLAND_OPACITY = 60;
export const MAX_LIVE_ISLAND_OPACITY = 100;
export const LiveIslandOpacitySchema = z
  .number()
  .int()
  .min(MIN_LIVE_ISLAND_OPACITY)
  .max(MAX_LIVE_ISLAND_OPACITY);
export const LiveIslandPositionSchema = z.strictObject({
  x: z.number().int().min(-32768).max(32768),
  y: z.number().int().min(-32768).max(32768),
});
export type LiveIslandPosition = z.infer<typeof LiveIslandPositionSchema>;

const label = z.string().min(1).max(64);
/**
 * Approval card metadata shown on the Live Island.
 * - `calendar`, `draft`, `approval`: simple one-time confirmations answerable directly on the island.
 * - `review`: high-risk, outside-sandbox, or multi-choice approvals that alert visibly on the
 *   island with Deny + "Review in window" (never one-click Allow).
 */
export const LiveIslandApprovalSchema = z.strictObject({
  approvalId: IdSchema,
  kind: z.enum(["calendar", "draft", "approval", "review"]),
  highRisk: z.boolean().optional(),
  /** Access to these apps: answered through `computer.grant.resolve`, for this task only. */
  computerApps: ComputerAppIdListSchema.optional(),
  /** A computer card: its text says what a yes means and is never cut short. */
  full: z
    .strictObject({ zh: z.string().min(1).max(400), en: z.string().min(1).max(400) })
    .optional(),
  summary: z.string().min(1).max(240).optional(),
  localizedSummary: z
    .strictObject({ zh: z.string().min(1).max(240), en: z.string().min(1).max(240) })
    .optional(),
  reviewedDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  expiresAt: z.iso.datetime(),
});
export type LiveIslandApproval = z.infer<typeof LiveIslandApprovalSchema>;

/** Pending "need you for a moment" handoff shown directly on the Live Island. */
export const LiveIslandHandoffSchema = z.strictObject({
  id: IdSchema,
  message: ComputerHandoffMessageSchema,
  appName: z.string().min(1).max(200),
  platform: z.enum(["darwin", "win32", "linux"]),
  expiresAt: z.iso.datetime(),
  /** `user_step` cards: what to do, the Bot's short reason and next step, the dialog to avoid. */
  ask: ComputerHandoffNoticeSchema.shape.ask,
});
export type LiveIslandHandoff = z.infer<typeof LiveIslandHandoffSchema>;

/**
 * One busy Bot on the island. Metadata only: the Bot, its avatar, and a short title the
 * program already shows elsewhere (plan step, group task, routine name, approval card title).
 * Message bodies, file contents and secrets never travel here.
 */
export const LiveActivityItemSchema = z.strictObject({
  /** Stable while the same work goes on, so the island keeps its place across updates. */
  key: z.string().min(1).max(200),
  /** Active run identifier for direct stop actions (e.g. from the system tray menu). */
  runId: IdSchema.optional(),
  botId: IdSchema,
  botName: z.string().min(1).max(200),
  runnerName: z.string().min(1).max(200).optional(),
  avatar: z.strictObject({
    shape: label,
    color: label,
    eyes: label,
    image: AvatarImageSchema.nullable(),
  }),
  kind: LiveIslandKindSchema,
  /** Plain short text; null when the work has no title yet (the island names the kind). */
  title: z.string().min(1).max(200).nullable(),
  /** Chat tool summary format: the tool name and, when safe, a short target excerpt. */
  step: z
    .string()
    .max(106)
    .regex(/^[a-z][a-z0-9_]{0,63}(?:: [^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,40})?$/u)
    .optional(),
  replying: z.literal(true).optional(),
  /** The open model request has gone quiet (model) or was sent again (network, resent). */
  slow: z.enum(["model", "network", "resent"]).optional(),
  /** Approval cards carry their title in both UI languages. */
  localizedTitle: z
    .strictObject({ zh: z.string().min(1).max(200), en: z.string().min(1).max(200) })
    .optional(),
  /** Present only for simple confirmations that can be answered directly on the island. */
  islandApproval: LiveIslandApprovalSchema.optional(),
  /** Present for pending computer-use handoff notices. */
  islandHandoff: LiveIslandHandoffSchema.optional(),
  startedAt: z.iso.datetime(),
  target: UiNavigationSchema,
});
export type LiveActivityItem = z.infer<typeof LiveActivityItemSchema>;
export const LiveActivitySchema = z.strictObject({
  items: z.array(LiveActivityItemSchema).max(20),
});
export type LiveActivity = z.infer<typeof LiveActivitySchema>;
