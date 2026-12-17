// "Allow in this conversation" for operating a phone: what is allowed now, and taking it back.
import { z } from "zod";
import { IdSchema } from "../core/ids.ts";

/** Explanation step of a card that offers "allow operating this phone in this conversation". */
export const CONVERSATION_PHONE = "conversation_phone";

/**
 * Phones one Bot may operate in a conversation without asking for each ordinary step. Kept in
 * memory only: a restart, Stop on the phone, the phone's switch or taking it back here ends it.
 */
export const ConversationPhonesSchema = z.strictObject({
  conversationId: IdSchema,
  phones: z
    .array(
      z.strictObject({
        botId: IdSchema,
        phoneId: z.string().min(1).max(200),
        phoneName: z.string().max(200),
      }),
    )
    .max(100),
});
const conversationId = z.strictObject({ conversationId: IdSchema });
export const PhoneConsentMethods = {
  "conversations.phones.get": { params: conversationId, result: ConversationPhonesSchema },
  /** Takes every phone consent of the conversation back; its next phone step asks again. */
  "conversations.phones.revoke": { params: conversationId, result: ConversationPhonesSchema },
} as const;
export const PhoneConsentEvents = {
  "conversations.phones.changed": ConversationPhonesSchema,
} as const;
export type ConversationPhones = z.infer<typeof ConversationPhonesSchema>;
