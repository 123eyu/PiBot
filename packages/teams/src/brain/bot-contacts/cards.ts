// What the first-contact card says: who reaches whom, what goes over, and how to take it back.
import type { CapabilityContext, ToolCardDescriber } from "@pibot/brain/kit";
import type { ApprovalFact } from "@pibot/protocol";
import { ReadMessagesRepo } from "@pibot/storage";
import { botContactTools } from "@pibot/teams-contract";
import { botContactEn, botContactZh } from "@pibot/teams-contract/i18n";
import { oneLine } from "../manager/lookup.ts";
import { admit, isRefusal } from "./admit.ts";

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (match, key: string) => (key in vars ? String(vars[key]) : match));
const row = (label: string, value: string): ApprovalFact => ({
  kind: "read",
  label,
  value: value.trim() || "—",
});

export function messageCard(ctx: Pick<CapabilityContext, "db" | "redactor">): ToolCardDescriber {
  return (context, input, language) => {
    const copy = language === "zh" ? botContactZh : botContactEn;
    const args = botContactTools.message_bot.schema.safeParse(input);
    const admitted = args.success ? admit(ctx, context, "message", args.data.bot) : undefined;
    if (!args.success || !admitted || isRefusal(admitted))
      return {
        title: fill(copy["botMessage.card.messageTitle"], { from: "Bot", to: "Bot" }),
        facts: [],
        ...(admitted && isRefusal(admitted)
          ? { invalid: { code: admitted.code, text: admitted.text } }
          : {}),
      };
    const names = { from: admitted.from.name, to: admitted.to.name };
    return {
      title: fill(copy["botMessage.card.messageTitle"], names),
      lead: fill(copy["botMessage.card.messageLead"], names),
      facts: [
        row(copy["botMessage.card.to"], admitted.to.name),
        row(copy["botMessage.card.title"], oneLine(ctx.redactor.redact(args.data.title), 80)),
        row(copy["botMessage.card.message"], oneLine(ctx.redactor.redact(args.data.message), 400)),
      ],
    };
  };
}

export function readCard(ctx: Pick<CapabilityContext, "db" | "redactor">): ToolCardDescriber {
  return (context, input, language) => {
    const copy = language === "zh" ? botContactZh : botContactEn;
    const args = botContactTools.read_bot_chats.schema.safeParse(input);
    const admitted = args.success ? admit(ctx, context, "read", args.data.bot) : undefined;
    if (!args.success || !admitted || isRefusal(admitted))
      return {
        title: fill(copy["botMessage.card.readTitle"], { from: "Bot", to: "Bot" }),
        facts: [],
        ...(admitted && isRefusal(admitted)
          ? { invalid: { code: admitted.code, text: admitted.text } }
          : {}),
      };
    const names = { from: admitted.from.name, to: admitted.to.name };
    const topic =
      args.data.mode === "messages" && args.data.conversationId
        ? new ReadMessagesRepo(ctx.db).otherBotTopic(admitted.to.id, args.data.conversationId)
        : undefined;
    return {
      title: fill(copy["botMessage.card.readTitle"], names),
      lead: fill(copy["botMessage.card.readLead"], names),
      facts: [
        row(copy["botMessage.card.to"], admitted.to.name),
        row(
          copy["botMessage.card.scope"],
          topic
            ? fill(copy["botMessage.card.scopeTopic"], {
                title: oneLine(ctx.redactor.redact(topic.title), 80) || "—",
                count: args.data.limit ?? 30,
              })
            : copy["botMessage.card.scopeList"],
        ),
      ],
    };
  };
}
