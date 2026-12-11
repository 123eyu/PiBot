import { IdSchema, OpenTopicActionSchema } from "@pibot/protocol-base";
import { z } from "zod";

/**
 * One message a Bot sent another Bot with `message_bot`, as the folded record under the caller's
 * step shows it. Names, status, a short redacted excerpt of the reply and its known cost only;
 * never the full message or reply (those live in the recipient's topic).
 */
export const BotMessageStatusSchema = z.enum(["working", "done", "failed", "stopped"]);
export const BotMessageRecordSchema = z.strictObject({
  id: IdSchema,
  toolCallId: z.string().min(1).max(200),
  messageId: IdSchema,
  toBotId: IdSchema,
  toName: z.string().min(1).max(200),
  title: z.string().min(1).max(80),
  status: BotMessageStatusSchema,
  summary: z.string().max(600),
  /** Known model cost of the recipient's turn; null while unknown or unpriced. */
  costUsd: z.number().nonnegative().finite().nullable(),
  unknownCostRequests: z.number().int().nonnegative().safe(),
  open_topic: OpenTopicActionSchema.optional(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type BotMessageRecord = z.infer<typeof BotMessageRecordSchema>;
export type BotMessageStatus = z.infer<typeof BotMessageStatusSchema>;

/** Who read a direct-chat topic with `read_bot_chats`: one entry per reading Bot. */
export const BotChatReadSchema = z.strictObject({
  readerBotId: IdSchema,
  reader: z.string().min(1).max(200),
  /** Pages read and messages returned in total. */
  reads: z.number().int().nonnegative().safe(),
  messageCount: z.number().int().nonnegative().safe(),
  lastAt: z.iso.datetime(),
});
export type BotChatRead = z.infer<typeof BotChatReadSchema>;

export const BotContactMethods = {
  "teams.botMessages": {
    params: z.strictObject({ messageId: IdSchema }),
    result: z.array(BotMessageRecordSchema).max(20),
  },
  "teams.botChatReads": {
    params: z.strictObject({ conversationId: IdSchema }),
    result: z.array(BotChatReadSchema).max(20),
  },
} as const;

export const BotContactEvents = {
  "teams.botMessage.changed": z.strictObject({ messageId: IdSchema }),
  "teams.botChatRead.changed": z.strictObject({ conversationId: IdSchema }),
} as const;
