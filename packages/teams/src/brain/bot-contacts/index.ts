// Bots reaching each other: `message_bot` (a message whose reply comes back) and `read_bot_chats`
// (another Bot's direct chats). Policy judges each call as `bot_contact` with the resolved Bot id,
// so the per-pair allowance is checked against the real recipient, never the model's text.
import type { CapabilityContext, RegisterRpc } from "@pibot/brain/kit";
import { botContactTools } from "@pibot/teams-contract";
import { BotContactsRepo } from "../../store/bot-contacts.ts";
import { type Access, admit, isRefusal } from "./admit.ts";
import { messageCard, readCard } from "./cards.ts";
import { messageBot } from "./message.ts";
import { readBotChats } from "./read.ts";

const TOOLS: Record<Access, "message_bot" | "read_bot_chats"> = {
  message: "message_bot",
  read: "read_bot_chats",
};

export function registerBotContacts(ctx: CapabilityContext, handle: RegisterRpc) {
  const repo = new BotContactsRepo(ctx.db);
  const releases = (["message", "read"] as const).flatMap((access) => {
    const tool = TOOLS[access];
    return [
      ctx.local.provideToolPolicyFor(tool, (context, _call, _name, input) => {
        const args = botContactTools[tool].schema.safeParse(input);
        // An unreadable call has no recipient to judge; the static placeholder is refused.
        if (!args.success) return { primary: true, requests: [] };
        const admitted = admit(ctx, context, access, args.data.bot);
        if (isRefusal(admitted))
          return {
            primary: true,
            requests: [],
            refusal: admitted.code,
            refusalText: admitted.text,
          };
        return {
          primary: true,
          requests: [{ category: "bot_contact", operation: access, target: admitted.to.id }],
        };
      }),
      ctx.tools.executor(tool, async (context, call, signal, authorization) => {
        const assertCurrent = () => authorization?.assertCurrent();
        return access === "message"
          ? messageBot(ctx, context, call, signal, assertCurrent)
          : readBotChats(ctx, context, call, signal, assertCurrent);
      }),
      ctx.tools.card(tool, access === "message" ? messageCard(ctx) : readCard(ctx)),
    ];
  });
  handle("teams.botMessages", ({ messageId }: { messageId: string }) => repo.forMessage(messageId));
  handle("teams.botChatReads", ({ conversationId }: { conversationId: string }) =>
    repo.readsOf(conversationId),
  );
  return {
    /** A restart ended every waiting call; their records say so instead of "working" forever. */
    start() {
      repo.closeInterrupted();
    },
    stop() {
      for (const release of releases) release();
    },
  };
}
