import { z } from "zod";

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
  "not_sent",
  "maybe_sent",
  "cannot_pause",
  "not_called",
  "computer_muted",
  "ended",
]);
export type VoiceConversationNotice = z.infer<typeof VoiceConversationNoticeSchema>;

/**
 * Conversation mode is on: reported by the window to whichever process draws the live island, so
 * an open microphone is always visible somewhere. What was said is not in it, with one
 * exception: an utterance waiting for its undo, for as long as it waits.
 */
export const VoicePresenceSchema = z.strictObject({
  botName: z.string().min(1).max(200),
  state: VoiceConversationStateSchema,
  notice: VoiceConversationNoticeSchema.optional(),
  /** Heard while not in conversation; the island shows it with the undo. Never logged. */
  unsent: z.string().min(1).max(120).optional(),
  /** Its own band is on the page in front; with the window focused the island stays out. */
  onPage: z.boolean(),
});
export type VoicePresence = z.infer<typeof VoicePresenceSchema>;

/** The live island's buttons for it. */
export const VoiceActionSchema = z.enum(["mute", "unmute", "off", "undo"]);
export type VoiceAction = z.infer<typeof VoiceActionSchema>;
