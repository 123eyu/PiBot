import type { CapabilityContext } from "@pibot/brain/kit";
import type { MethodParams } from "@pibot/protocol";
import { BotsRepo, ConversationsRepo, MessagesRepo, SettingsRepo } from "@pibot/storage";
import { z } from "zod";
import { allBots } from "./lookup.ts";

const response = z.strictObject({
  draft: z.string().trim().min(1).max(1000),
  question: z.string().trim().max(160),
});
const unsafe = /(?:https?:|file:|[<>]|(?!\n)\p{Cc}|\[redacted\]|已脱敏)/iu;
export function parseVoiceReview(raw: string) {
  if (raw.length > 4096) return null;
  const json = raw.replace(/^```(?:json)?\s*|\s*```$/giu, "");
  try {
    const { draft, question } = response.parse(JSON.parse(json));
    if (unsafe.test(draft + question)) return null;
    return { draft: draft.replace(/\n+/gu, " "), question: question.replace(/\n+/gu, " ") };
  } catch {
    return null;
  }
}

// No turns, tool capabilities, session files, or follow-up routing in this operation.
export async function reviewVoice(
  ctx: CapabilityContext,
  input: MethodParams["teams.reviewVoice"],
  signal: AbortSignal,
) {
  const bot = new BotsRepo(ctx.db).get(input.botId);
  if (!bot?.isMain || bot.archivedAt || !ctx.agent.reviewVoice) return null;
  const model =
    bot.modelProvider && bot.modelId
      ? { provider: bot.modelProvider, id: bot.modelId }
      : new SettingsRepo(ctx.db).get().defaultModel;
  if (!model) return null;
  const current = () =>
    !input.conversationId ||
    new ConversationsRepo(ctx.db).currentDmIfPresent(input.botId)?.id === input.conversationId;
  if (!current()) return null;
  const roster = allBots(ctx.db, false)
    .filter((b) => !b.isMain && !b.archivedAt)
    .map((b) => b.name);
  if (!roster.length) return null;
  const recent = input.conversationId
    ? new MessagesRepo(ctx.db)
        .list(input.conversationId, { limit: 14 })
        .filter((m) => m.role === "user" && m.status === "done" && m.content.length <= 360)
        .slice(-3)
        .map((m) => m.content)
    : [];
  const payload = JSON.stringify({
    roster,
    recent,
    transcript: input.transcript,
    amendment: input.amendment,
  });
  if (payload.length > 5000 || ctx.redactor.redact(input.transcript) !== input.transcript)
    return null;
  try {
    const raw = await ctx.agent.reviewVoice({ model, text: payload, signal });
    if (signal.aborted || !current() || ctx.redactor.redact(raw) !== raw) return null;
    const review = parseVoiceReview(raw);
    if (!review)
      ctx.logger.warn(
        JSON.stringify({ module: "pi_manager", event: "voice_review_invalid", empty: !raw }),
      );
    return review;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    ctx.logger.warn(
      JSON.stringify({
        module: "pi_manager",
        event: "voice_review_unavailable",
        reason: typeof code === "string" && /^[a-z_]+$/u.test(code) ? code : "unknown",
      }),
    );
    // Model missing, unavailable or interrupted: retain the actual words for manual review.
    return null;
  }
}
