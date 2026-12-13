import { z } from "zod";
import { IdSchema } from "../core/ids.ts";
import { DispatchModelNeedsSchema } from "../providers/dispatch-model.ts";

/**
 * A user message the default Pi sent into another Bot's or group's new topic on the person's
 * request. Display only: the chat labels the bubble "from Pi". Set by the brain when it creates the
 * message, never accepted from an RPC, and it grants nothing.
 */
export const MessageDispatchSchema = z.strictObject({
  /** The sending Pi's display name at the time (already redacted). */
  from: z.string().min(1).max(200),
  dispatchId: IdSchema,
  modelNeeds: DispatchModelNeedsSchema.optional(),
});
export type MessageDispatch = z.infer<typeof MessageDispatchSchema>;

export function messageDispatch(message: { usage: unknown }): MessageDispatch | undefined {
  const usage = message.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return;
  const result = MessageDispatchSchema.safeParse((usage as Record<string, unknown>).dispatch);
  return result.success ? result.data : undefined;
}

/**
 * A message another Bot sent with `message_bot`: the receiving topic labels it "from Bot <name>"
 * instead of showing it as something the person typed. Display only; never authorization.
 */
export const MessageBotContactSchema = z.strictObject({
  /** The sending Bot's display name at the time (already redacted). */
  from: z.string().min(1).max(200),
  fromBotId: IdSchema,
  contactId: IdSchema,
});
export type MessageBotContact = z.infer<typeof MessageBotContactSchema>;

export function messageBotContact(message: { usage: unknown }): MessageBotContact | undefined {
  const usage = message.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return;
  const result = MessageBotContactSchema.safeParse((usage as Record<string, unknown>).botContact);
  return result.success ? result.data : undefined;
}
