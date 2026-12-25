import { realpathSync } from "node:fs";
import {
  conversationAttachmentPaths,
  isStepRerun,
  type MessengerGroup,
  messengerGroupOf,
  resolveAttachmentPath,
} from "@pibot/storage";
import type { LocalService } from "../local-service.ts";
import { outsideShaped } from "./external-request.ts";
import type { ToolRunContext } from "./local-types.ts";

/** Said with a list or search, so the Bot does not claim there are no private chats. */
export const PRIVATE_TOPICS_LEFT_OUT =
  "（这次回答会发到群聊，所以没有包括私聊。 / Private chats are left out: this answer goes to a messenger group.）";

/**
 * The person's own routine, until it has read what other people wrote: that text could steer it.
 * Their own private chats are not that, unless such text is in them. Making up for a skipped step
 * is less than a whole run: they allowed that one step, and it was skipped for a reason.
 */
export function untouchedRoutine(local: LocalService, context: ToolRunContext): boolean {
  const fed = (id: string) => local.outsideAccess.externalBesidesOwnChats(local.deps.db, id);
  return (
    !!context.routineOwnWords &&
    !isStepRerun(local.deps.db, context.routineRunId) &&
    !outsideShaped(local, context, fed)
  );
}

/** Set when everybody in a messenger group will see this run's answer. */
export function messengerGroup(
  local: LocalService,
  context: ToolRunContext,
): MessengerGroup | undefined {
  const group = messengerGroupOf(local.deps.db, context.runId);
  if (group || context.routineAudience === undefined) return group;
  // The person wrote this routine and chose its group, so it works as in their own chat.
  if (untouchedRoutine(local, context)) return undefined;
  return {
    name: context.routineAudience,
    conversationIds: context.conversationId ? [context.conversationId] : [],
  };
}

/** The attachment files that group already sees: those of the topics this work runs in. */
export function groupAttachmentFiles(local: LocalService, group: MessengerGroup): string[] {
  const { db, dataDir } = local.deps;
  const real = realpathSync(dataDir);
  return conversationAttachmentPaths(db, group.conversationIds).flatMap((stored) => {
    try {
      return [resolveAttachmentPath(real, stored)];
    } catch {
      // A damaged row names no file: it stays private.
      return [];
    }
  });
}

/** The only attachments a command of this run may read; undefined opens the Bot's whole folder. */
export function commandAttachmentFiles(local: LocalService, context: ToolRunContext) {
  const group = messengerGroup(local, context);
  return group && groupAttachmentFiles(local, group);
}

/**
 * The card for reading a private chat while a messenger group waits for the answer. It says who
 * will see it, because that is what the person is asked about.
 */
export function messengerGroupText(
  tool: string,
  group: string,
  topic: string | undefined,
  bot: string,
  routine: boolean,
  language: "zh" | "en",
): { title: string; lead: string } {
  // The run history shows this text for a step nobody answered.
  if (language === "zh") {
    const place = group ? `群「${group}」` : "一个群聊";
    return {
      title:
        tool === "read_messages"
          ? `${bot} 想读取你和它的私聊${topic ? `「${topic}」` : ""}`
          : `${bot} 想查看你在私聊里发的附件`,
      lead: `这次的回答会发到${place}，群里所有人都能看到。私聊里的内容可能会被说出去。不允许就不会读取。${routine ? "没人回答时会跳过这一步；之后可以在这个例行任务的运行记录里点「允许并补跑这一步」。" : ""}`,
    };
  }
  const place = group ? `the group “${group}”` : "a messenger group";
  return {
    title:
      tool === "read_messages"
        ? `${bot} wants to read your private chat with it${topic ? `: ${topic}` : ""}`
        : `${bot} wants to look at files you sent in a private chat`,
    lead: `This answer goes to ${place}, and everybody there can read it. What you wrote in the private chat could end up in it. If you do not allow it, nothing is read.${routine ? " If nobody answers, this step is skipped; you can allow it later in the run history of this routine with “Allow and rerun this step”." : ""}`,
  };
}
