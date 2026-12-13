import { type CreateElicitationRequest, methods } from "@agentclientprotocol/sdk";
import {
  type AcpQuestionCard,
  type KernelMethodResults,
  UserQuestionReplySchema,
} from "@pibot/protocol-base";
import { z } from "zod";
import type { PromptTurnContext } from "./prompt-turn.ts";
import { waitForResponse } from "./request-wait.ts";
import { permissionOutcome } from "./schemas.ts";

type Reply = z.infer<typeof UserQuestionReplySchema>;
type Answer = KernelMethodResults["execution.question.answer"];
const elicitationOutcome = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("accept"),
    content: z.strictObject({
      optionId: z.string().max(40).optional(),
      custom: z.string().max(2000).optional(),
    }),
  }),
  z.object({ action: z.literal("decline") }),
  z.object({ action: z.literal("cancel") }),
]);

function questionContext(card: AcpQuestionCard, locale: "zh" | "en") {
  return [
    card.botName,
    ...(card.stepId ? [`${locale === "zh" ? "群步骤" : "Group step"}: ${card.stepId}`] : []),
    ...(card.taskId ? [`${locale === "zh" ? "群任务" : "Group task"}: ${card.taskId}`] : []),
    locale === "zh"
      ? "选择只回复问题，不授予操作权限。"
      : "This choice answers the question; it grants no operation permission.",
  ].join("\n");
}

async function requestChoice(
  context: PromptTurnContext,
  card: AcpQuestionCard,
  signal: AbortSignal,
): Promise<Reply | undefined> {
  const client = context.clientPort();
  if (!client) throw new Error("ACP client is not initialized");
  const { question } = card;
  const locale = context.locale();
  const details = questionContext(card, locale);
  let reply: unknown;
  if (client.elicitation) {
    const form: CreateElicitationRequest = {
      mode: "form",
      sessionId: context.state.id,
      message: `${question.prompt}\n\n${details}`,
      requestedSchema: {
        type: "object",
        properties: {
          optionId: {
            type: "string",
            title: locale === "zh" ? "选择方案" : "Choose an option",
            oneOf: [
              ...question.options.map(({ id, label, description }) => ({
                const: id,
                title: label,
                description,
              })),
              ...(!card.fixedOptions
                ? [{ const: "custom", title: locale === "zh" ? "其他回答" : "Other answer" }]
                : []),
            ],
          },
          ...(!card.fixedOptions
            ? {
                custom: {
                  type: "string" as const,
                  title: locale === "zh" ? "自由回答" : "Free-text answer",
                  maxLength: 2000,
                },
              }
            : {}),
        },
        required: ["optionId"],
      },
    };
    const result = elicitationOutcome.parse(
      await waitForResponse(
        client.request(methods.client.elicitation.create, form, signal),
        signal,
      ),
    );
    if (result.action !== "accept") return;
    const { optionId, custom } = result.content;
    if (optionId === "custom" && !card.fixedOptions) reply = { custom };
    else if (!custom?.trim()) reply = { optionId };
    else throw new Error("question_reply_invalid");
  } else {
    const result = permissionOutcome.parse(
      await waitForResponse(
        client.request(
          methods.client.session.requestPermission,
          {
            sessionId: context.state.id,
            toolCall: {
              toolCallId: `question:${card.messageId}`,
              kind: "other",
              status: "pending",
              name: "ask_user",
              title: question.prompt,
              content: [
                { type: "content", content: { type: "text", text: details } },
                ...question.options.map(({ label, description }) => ({
                  type: "content",
                  content: { type: "text", text: `${label}: ${description}` },
                })),
              ],
            },
            options: question.options.map(({ id, label }) => ({
              optionId: id,
              name: label,
              // The card has no permission semantics; only explicit negative option IDs are
              // marked as reject. Never infer a denial from arbitrary model-written prose.
              kind: /^(?:decline|reject|deny|stop|cancel|skip|no|do_not|not_now)(?:[-_].+)?$/i.test(
                id,
              )
                ? "reject_once"
                : "allow_once",
            })),
          },
          signal,
        ),
        signal,
      ),
    );
    if (result.outcome.outcome !== "selected") return;
    reply = { optionId: result.outcome.optionId };
  }
  const parsed = UserQuestionReplySchema.parse(reply);
  if ("optionId" in parsed && !question.options.some((option) => option.id === parsed.optionId))
    throw new Error("question_reply_invalid");
  return parsed;
}

type QuestionResult =
  | { kind: "waiting" }
  | { kind: "cancelled"; messageId: string }
  | { kind: "answered"; answer: Answer }
  | { kind: "idle" };

/** Poll owner facts independently of the request so an answer in another UI withdraws the form.
 * Form elicitations have no elicitationId in ACP v1 (complete is for URL mode); aborting the
 * request sends the SDK's cancellation notification and discards the late response. */
export function createQuestionForwarder(
  context: PromptTurnContext,
  signal: AbortSignal,
  beforeAnswer?: () => void,
) {
  const seen = new Set<string>();
  type Active = {
    card: AcpQuestionCard;
    cancel: AbortController;
    result?: { reply?: Reply };
  };
  let active: Active | undefined;
  const withdraw = () => {
    active?.cancel.abort();
    active = undefined;
  };
  return {
    async update(cards: readonly AcpQuestionCard[]): Promise<QuestionResult> {
      signal.throwIfAborted();
      const answerQuestion = context.options.runtime.answerQuestion;
      if (!answerQuestion) return { kind: "idle" };
      if (active && !cards.some((card) => card.messageId === active?.card.messageId)) withdraw();
      if (active?.result) {
        const { result, card } = active;
        active = undefined;
        // Decline, cancel, malformed responses or transport failure never select a default.
        if (!result.reply) return { kind: "cancelled", messageId: card.messageId };
        try {
          signal.throwIfAborted();
          beforeAnswer?.();
          return {
            kind: "answered",
            answer: await answerQuestion(
              { messageId: card.messageId, reply: result.reply },
              signal,
            ),
          };
        } catch (error) {
          if (
            error instanceof Error &&
            [
              "question_busy",
              "question_changed",
              "question_already_answered",
              "question_unavailable",
            ].includes(error.message)
          )
            return { kind: "waiting" };
          if (signal.aborted) throw error;
          context.options.debug?.("question_answer_failed");
          return { kind: "cancelled", messageId: card.messageId };
        }
      }
      const card = cards[0];
      if (!active && card) {
        if (seen.has(card.messageId)) return { kind: "cancelled", messageId: card.messageId };
        if (seen.size >= 1024) throw new Error("question_capacity");
        seen.add(card.messageId);
        const request: Active = { card, cancel: new AbortController() };
        active = request;
        const waiting = AbortSignal.any([signal, request.cancel.signal]);
        void requestChoice(context, card, waiting).then(
          (reply) => {
            request.result = { reply };
          },
          () => {
            if (!waiting.aborted) context.options.debug?.("question_request_failed");
            request.result = {};
          },
        );
      }
      return { kind: cards.length ? "waiting" : "idle" };
    },
    dispose: withdraw,
  };
}
