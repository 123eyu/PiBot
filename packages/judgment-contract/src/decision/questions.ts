import { z } from "zod";

const text = z.string().min(1);
const probability = z.number().min(0).max(1);
const entry = z.union([z.string(), z.record(z.string(), z.json()), z.array(z.json()), z.null()]);
const instructions = { instructions: entry };
export const ChoiceSchema = z.strictObject({
  type: z.literal("choice"),
  ...instructions,
  criteria: z
    .record(text, entry)
    .refine((value) => Object.keys(value).length >= 1 && Object.keys(value).length <= 255),
});
export const NoulSchema = z.strictObject({
  type: z.literal("noul"),
  ...instructions,
  criteria: z.strictObject({ true: entry.optional(), false: entry.optional() }).optional(),
});
export const ScoreSchema = z.strictObject({
  type: z.literal("score"),
  ...instructions,
  criteria: z.array(entry).min(2).max(10),
});
export const BoxSchema = z.strictObject({ type: z.literal("box"), ...instructions });
export const QuestionSchema = z.discriminatedUnion("type", [
  ChoiceSchema,
  NoulSchema,
  ScoreSchema,
  BoxSchema,
]);
export const QuestionsSchema = z
  .record(text, QuestionSchema)
  .refine((value) => Object.keys(value).length > 0);
export const StateSchema = z.strictObject({
  content: z.union([z.string(), z.record(z.string(), z.json()), z.array(z.json())]),
  assets: z
    .record(
      text,
      z.strictObject({
        type: z.literal("image"),
        format: z.enum(["png", "jpg", "jpeg"]),
        data_base64: text,
      }),
    )
    .optional(),
});
const probabilities = z.record(text, probability);
export const BoxCoordinatesSchema = z
  .strictObject({ top: probability, bottom: probability, left: probability, right: probability })
  .refine((b) => b.top < b.bottom && b.left < b.right);
export const AnswerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("choice"), choice: text, probabilities, confidence: probability }),
  z.object({ type: z.literal("noul"), noul: probability }),
  z.object({
    type: z.literal("score"),
    score: z.number().min(0).max(9),
    legend: z.record(text, entry),
    probabilities,
    confidence: probability,
  }),
  z.object({
    type: z.literal("box"),
    box: BoxCoordinatesSchema,
    confidence: probability.nullable(),
  }),
]);
export const ResponseSchema = z.object({
  model: text,
  answers: z.record(text, AnswerSchema),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  }),
});
export type Questions = z.infer<typeof QuestionsSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type JudgmentState = z.infer<typeof StateSchema>;
export type Answer = z.infer<typeof AnswerSchema>;
export type JudgmentAnswer =
  | (
      | {
          type: "choice";
          answer: string;
          probabilities: Record<string, number>;
          confidence: number;
        }
      | {
          type: "noul";
          answer: number;
          probabilities: { true: number; false: number };
          confidence: null;
        }
      | { type: "score"; answer: number; probabilities: Record<string, number>; confidence: number }
      | {
          type: "box";
          answer: z.infer<typeof BoxCoordinatesSchema>;
          probabilities: null;
          confidence: number | null;
        }
    )
  | "unknown";
