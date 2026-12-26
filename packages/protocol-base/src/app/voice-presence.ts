import { z } from "zod";
import { IdSchema } from "../core/ids.ts";

/** What conversation mode is doing, as its band and the live island show it. */
export const VoiceConversationStateSchema = z.enum([
  "off",
  "starting",
  "listening",
  "hearing",
  "thinking",
  "speaking",
  "paused",
  "muted",
]);
export type VoiceConversationState = z.infer<typeof VoiceConversationStateSchema>;

/** Why listening stopped, or why something said had no effect. */
export const VoiceConversationNoticeSchema = z.enum([
  "denied",
  "no_device",
  "no_model",
  "failed",
  "mic_lost",
  "no_sound",
  "not_sent",
  "maybe_sent",
  "cannot_pause",
  "not_paused",
  "not_called",
  "not_sure",
  "computer_muted",
  "ended",
  "card_allowed",
  "card_denied",
  "other_chat",
]);
export type VoiceConversationNotice = z.infer<typeof VoiceConversationNoticeSchema>;

/**
 * Conversation mode is on: reported by the window to whichever process draws the live island, so
 * an open microphone is always visible somewhere. Only the undo and trial caption carry heard words.
 * Both are transient and must never be logged.
 */
export const VoicePresenceSchema = z.strictObject({
  caption: z.strictObject({ text: z.string().min(1).max(120), final: z.boolean() }).optional(),
  botName: z.string().min(1).max(200),
  state: VoiceConversationStateSchema,
  notice: VoiceConversationNoticeSchema.optional(),
  /** Heard while not in conversation; the island shows it with the undo. Never logged. */
  unsent: z.string().min(1).max(120).optional(),
  /** Its own band is on the page in front; with the window focused the island stays out. */
  onPage: z.boolean(),
  /**
   * The approval of this conversation, shown on the island wherever the person is. `text`: what a
   * yes would do, in full; without it the card can only be allowed in the window. `confirmLabel`:
   * allowing it there takes a second click.
   */
  card: z
    .strictObject({
      approvalId: IdSchema,
      note: z.string().min(1).max(400),
      text: z.string().min(1).max(400).optional(),
      confirmLabel: z.string().min(1).max(100).optional(),
    })
    .optional(),
});
export type VoicePresence = z.infer<typeof VoicePresenceSchema>;

/** The live island's buttons for it. */
export const VoiceActionSchema = z.union([
  z.enum(["mute", "unmute", "off", "undo"]),
  z.strictObject({ approvalId: IdSchema, decision: z.enum(["allow", "deny"]) }),
]);
export type VoiceAction = z.infer<typeof VoiceActionSchema>;
