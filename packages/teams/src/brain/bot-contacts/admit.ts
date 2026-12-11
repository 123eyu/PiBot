// Where a Bot may reach another Bot, which Bot it names, and the loop limits on messages.
import type { CapabilityContext, ToolRunContext } from "@pibot/brain/kit";
import type { Bot } from "@pibot/protocol";
import { BotsRepo, ConversationsRepo, RunsRepo } from "@pibot/storage";
import {
  BOT_MESSAGE_MAX_DEPTH,
  BOT_MESSAGES_PER_RUN,
  BOT_PAIR_MESSAGES_PER_WINDOW,
  BOT_PAIR_WINDOW_MS,
} from "@pibot/teams-contract";
import { BotContactsRepo } from "../../store/bot-contacts.ts";
import { findBot, say } from "../manager/lookup.ts";

export type Access = "message" | "read";
export interface Refusal {
  code: string;
  text: string;
}
export interface Admitted {
  from: Bot;
  to: Bot;
  /** message only: the Bot ids from the start of the exchange to the recipient. */
  chain: string[];
}

const refuse = (code: string, text: string): Refusal => ({ code, text });

/**
 * Only the Bot's own direct chat with the person on this computer: no group, routine, sub-task or
 * messaging-app contact, so nothing reaches another Bot that the person is not watching.
 */
export function admit(
  ctx: Pick<CapabilityContext, "db">,
  context: ToolRunContext,
  access: Access,
  ref: string,
): Admitted | Refusal {
  const language = context.language;
  const topic = context.conversationId
    ? new ConversationsRepo(ctx.db).get(context.conversationId)
    : undefined;
  const from = new BotsRepo(ctx.db).get(context.botId);
  if (
    topic?.kind !== "dm" ||
    topic.botId !== context.botId ||
    !from ||
    from.archivedAt ||
    context.groupId ||
    context.threadId ||
    context.routineRunId ||
    context.executionTaskId ||
    context.authorizedPerson ||
    (context.externalRequest ?? new RunsRepo(ctx.db).externalRequest(context.runId))
  )
    return refuse(
      "bot_contact_place",
      say(
        language,
        "只能在和用户的私聊话题里联系其他 Bot；群、例行任务、子任务和消息应用里不可用（群里用 ask_bot）",
        "Other Bots can only be contacted from a direct chat with the user, not in groups, routines, sub-tasks or messaging apps (in a group, use ask_bot)",
      ),
    );
  const to = findBot(ctx.db, ref);
  if (!to || to.archivedAt)
    return refuse(
      "bot_contact_unknown",
      say(
        language,
        `找不到叫「${ref}」的 Bot（或已归档）；名字要完全一致，或用 Bot 的 id`,
        `No active Bot named "${ref}"; use its exact name or id`,
      ),
    );
  if (to.id === from.id)
    return refuse(
      "bot_contact_self",
      say(language, "不能联系你自己", "You cannot contact yourself"),
    );
  if (access === "read") return { from, to, chain: [] };
  if (to.kind === "agent")
    return refuse(
      "bot_contact_agent",
      say(
        language,
        `「${to.name}」是外部 Agent；要交给它工作请用 delegate_to_agent`,
        `"${to.name}" is an external agent; use delegate_to_agent to hand it work`,
      ),
    );
  if (to.category === "image")
    return refuse(
      "bot_contact_image",
      say(
        language,
        `「${to.name}」是图片 Bot，只会出图，不回答消息`,
        `"${to.name}" is an image Bot; it only makes pictures and does not answer messages`,
      ),
    );
  return limits(ctx, context, from, to);
}

/** Loop and cost guards, read from the stored records each time (never from model text). */
function limits(
  ctx: Pick<CapabilityContext, "db">,
  context: ToolRunContext,
  from: Bot,
  to: Bot,
): Admitted | Refusal {
  const language = context.language;
  const repo = new BotContactsRepo(ctx.db);
  if (repo.countForRun(context.runId) >= BOT_MESSAGES_PER_RUN)
    return refuse(
      "bot_contact_run_limit",
      say(
        language,
        `这一轮已经给其他 Bot 发了 ${BOT_MESSAGES_PER_RUN} 条消息；先把结果告诉用户`,
        `This turn already sent ${BOT_MESSAGES_PER_RUN} messages to other Bots; report back to the user first`,
      ),
    );
  const before = (context.conversationId && repo.chainInto(context.conversationId, from.id)) || [
    from.id,
  ];
  if (before.includes(to.id))
    return refuse(
      "bot_contact_loop",
      say(
        language,
        `这次对话就是「${to.name}」发起的；直接在回复里回答它，不要再给它发消息`,
        `"${to.name}" started this exchange; answer it in your reply instead of messaging it`,
      ),
    );
  const chain = [...before, to.id];
  if (chain.length > BOT_MESSAGE_MAX_DEPTH)
    return refuse(
      "bot_contact_depth",
      say(
        language,
        `Bot 之间最多连着传 ${BOT_MESSAGE_MAX_DEPTH} 个 Bot；请自己回答，或在回复里说明需要用户去问「${to.name}」`,
        `Messages pass through at most ${BOT_MESSAGE_MAX_DEPTH} Bots; answer yourself, or say in your reply that the user should ask "${to.name}"`,
      ),
    );
  if (repo.waitingOn(to.id, from.id))
    return refuse(
      "bot_contact_waiting",
      say(
        language,
        `「${to.name}」正在等你回复它的消息；先去那个话题回答`,
        `"${to.name}" is waiting for your reply to its own message; answer that first`,
      ),
    );
  const since = new Date(Date.now() - BOT_PAIR_WINDOW_MS).toISOString();
  if (repo.pairCount(from.id, to.id, since) >= BOT_PAIR_MESSAGES_PER_WINDOW)
    return refuse(
      "bot_contact_cooldown",
      say(
        language,
        `你和「${to.name}」最近来回发得太多了；过一会儿再联系，或把已有结果告诉用户`,
        `You and "${to.name}" exchanged too many messages just now; wait a while or report what you have`,
      ),
    );
  return { from, to, chain };
}

export function isRefusal(value: Admitted | Refusal): value is Refusal {
  return "code" in value;
}
