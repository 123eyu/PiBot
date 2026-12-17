// "Allow in this conversation" for commands outside the sandbox whose effect cannot be told.
import { z } from "zod";
import { IdSchema } from "../core/ids.ts";

/** Explanation step of a card that offers "allow in this conversation" for a command. */
export const CONVERSATION_COMMAND = "conversation_command";

/**
 * Programs one Bot may run outside the sandbox from one folder without asking again. Kept in
 * memory only: a restart or taking it back ends it.
 */
export const ConversationCommandsSchema = z.strictObject({
  conversationId: IdSchema,
  commands: z
    .array(
      z.strictObject({
        botId: IdSchema,
        programs: z.array(z.string().min(1).max(4096)).min(1).max(8),
      }),
    )
    .max(100),
});
const conversationId = z.strictObject({ conversationId: IdSchema });
export const CommandConsentMethods = {
  "conversations.commands.get": { params: conversationId, result: ConversationCommandsSchema },
  /** Takes every command consent of the conversation back; the next such command asks again. */
  "conversations.commands.revoke": { params: conversationId, result: ConversationCommandsSchema },
} as const;
export const CommandConsentEvents = {
  "conversations.commands.changed": ConversationCommandsSchema,
} as const;
export type ConversationCommands = z.infer<typeof ConversationCommandsSchema>;
