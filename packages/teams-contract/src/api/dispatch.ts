import { DispatchModelSwitchSchema, IdSchema, OpenTopicActionSchema } from "@pibot/protocol-base";
import { z } from "zod";

/**
 * One piece of work the default Pi handed to a Bot or a group, as the receipt card in Pi's chat
 * shows it. Built from the app's own records: the receiver's run status, a short redacted excerpt
 * of its last reply and the names of files it produced; never full replies or file contents.
 */
export const PiDispatchStatusSchema = z.enum(["working", "done", "failed", "stopped", "waiting"]);
export const PiDispatchSchema = z.strictObject({
  paused: z.boolean().optional(),
  id: IdSchema,
  /** Pi's tool call, so the card sits under the step that sent the work. */
  toolCallId: z.string().min(1).max(200),
  messageId: IdSchema,
  targetKind: z.enum(["bot", "group"]),
  targetId: IdSchema,
  targetName: z.string().min(1).max(200),
  /** The receiver's new topic ("open topic"); a group's is its group topic. */
  targetConversationId: IdSchema.nullable(),
  title: z.string().min(1).max(80),
  open_topic: OpenTopicActionSchema.optional(),
  status: PiDispatchStatusSchema,
  summary: z.string().max(600),
  modelSwitches: z
    .array(DispatchModelSwitchSchema.extend({ id: IdSchema }))
    .max(20)
    .optional(),
  outputs: z.array(z.string().min(1).max(255)).max(10),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export type PiDispatch = z.infer<typeof PiDispatchSchema>;
export type PiDispatchStatus = z.infer<typeof PiDispatchStatusSchema>;

// The run is resolved by the host from the receipt. Its absence must never select a whole Bot.
export const PiDispatchTargetSchema = PiDispatchSchema.extend({
  runId: IdSchema.nullable(),
  paused: z.boolean(),
  backgroundCount: z.int().nonnegative(),
});
export type PiDispatchTarget = z.infer<typeof PiDispatchTargetSchema>;
const dispatchTopic = { botId: IdSchema, conversationId: IdSchema };

export const PiDispatchMethods = {
  "teams.reviewVoice": {
    params: z.strictObject({
      botId: IdSchema,
      conversationId: IdSchema.optional(),
      transcript: z.string().trim().min(1).max(800),
      amendment: z.string().trim().min(1).max(300).optional(),
    }),
    result: z
      .strictObject({ draft: z.string().min(1).max(1000), question: z.string().max(160) })
      .nullable(),
  },
  "teams.dispatchBatch": {
    params: z.strictObject(dispatchTopic),
    result: z.array(PiDispatchTargetSchema).max(20),
  },
  "teams.controlDispatch": {
    params: z
      .strictObject({
        ...dispatchTopic,
        dispatchId: IdSchema,
        runId: IdSchema,
        action: z.enum(["pause", "resume", "stop"]),
        revision: z.string().trim().min(1).max(4000).optional(),
      })
      .refine((p) => !p.revision || p.action === "resume"),
    result: z.strictObject({
      state: z.enum(["paused", "resumed", "stopping", "stopped", "stale", "unsupported"]),
      autoApprovalOff: z.literal(true).optional(),
      backgroundCount: z.int().nonnegative(),
    }),
  },
  "teams.dispatches": {
    params: z.strictObject({ messageId: IdSchema }),
    result: z.array(PiDispatchSchema).max(20),
  },
} as const;

export const PiDispatchEvents = {
  "teams.dispatch.changed": z.strictObject({ messageId: IdSchema }),
} as const;
