import { z } from "zod";
import { IdSchema } from "../core/ids.ts";

const optionId = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-zA-Z0-9_-]+$/);
export const UserQuestionSchema = z
  .strictObject({
    prompt: z.string().trim().min(1).max(500),
    options: z
      .array(
        z.strictObject({
          id: optionId,
          label: z.string().trim().min(1).max(100),
          description: z.string().trim().min(1).max(500),
        }),
      )
      .min(2)
      .max(4),
    recommendedId: optionId,
  })
  .refine(
    (question) =>
      new Set(question.options.map((option) => option.id)).size === question.options.length &&
      question.options.every((option) => option.id !== "custom") &&
      question.options.some((option) => option.id === question.recommendedId),
  );
export const GroupDecisionCategorySchema = z.enum([
  "scope",
  "security",
  "permission",
  "irreversible",
]);
export type GroupDecisionCategory = z.infer<typeof GroupDecisionCategorySchema>;
/** Decision metadata belongs to the tool and is separate from the stored question/card. */
export const AskUserToolSchema = UserQuestionSchema.safeExtend({
  groupDecision: GroupDecisionCategorySchema.optional(),
});

export const UserQuestionReplySchema = z.union([
  z.strictObject({ optionId }),
  z.strictObject({ custom: z.string().trim().min(1).max(2000) }),
]);
export const UserQuestionPauseSchema = z.strictObject({
  reason: z.literal("needs_user"),
  summary: z.string().max(500),
  question: UserQuestionSchema,
  sourceMessageId: z.uuid().optional(),
  /** Program-owned decisions cannot be replaced by free-form answers. */
  fixedOptions: z.boolean().optional(),
  answer: z
    .strictObject({
      text: z.string().max(4000),
      optionId: optionId.optional(),
      answeredAt: z.iso.datetime(),
    })
    .optional(),
});
/**
 * An app was not found by its name and the person chooses among similar ones, in the desktop window
 * only. The names are not stored: whoever else reads this message learns how many there are.
 * It has no `question`, so nothing that shows or answers questions elsewhere takes it for one.
 */
export const AppChoiceSchema = z.strictObject({
  count: z.number().int().min(1).max(5),
  wanted: z.string().trim().min(1).max(80),
});
export const AppChoicePauseSchema = z.strictObject({
  reason: z.literal("needs_user"),
  summary: z.string().max(500),
  appChoice: AppChoiceSchema,
  /** The picked app's name, or one of the texts below. */
  answer: z.strictObject({ text: z.string().max(4000), answeredAt: z.iso.datetime() }).optional(),
});
export type AppChoice = z.infer<typeof AppChoiceSchema>;
/** ACP readers receive only source-card display data, never the surrounding message. */
export const AcpQuestionCardSchema = z.strictObject({
  messageId: IdSchema,
  runId: IdSchema,
  botId: IdSchema,
  botName: z.string().max(200),
  taskId: IdSchema.optional(),
  stepId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,40}$/)
    .optional(),
  createdAt: z.iso.datetime(),
  question: UserQuestionSchema,
  fixedOptions: z.boolean().optional(),
});
export const AcpQuestionCardsSchema = z.array(AcpQuestionCardSchema).max(16);
export type AcpQuestionCard = z.infer<typeof AcpQuestionCardSchema>;
/** What a card says once it was closed without a choice, and once the person spoke past it. */
export const QUESTION_DISMISSED = "不用继续了";
export const QUESTION_PASSED_OVER = "没有选，接着说了别的";
export type UserQuestion = z.infer<typeof UserQuestionSchema>;

const QuestionAnswerTextSchema = UserQuestionPauseSchema.shape.answer.unwrap().shape.text;

export function messageQuestionAnswerText(message: { usage: unknown }): string | undefined {
  const usage = message.usage;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return;
  const answer = QuestionAnswerTextSchema.safeParse(
    (usage as Record<string, unknown>).questionAnswerText,
  );
  return answer.success ? answer.data : undefined;
}
