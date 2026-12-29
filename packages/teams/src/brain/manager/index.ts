// The default Pi's management and dispatch tools: executors, card texts, receipts RPC.
import type { LocalToolResult } from "@pibot/agent";
import {
  type CapabilityContext,
  mainAcpCreationRun,
  mainDirectRun,
  type RegisterRpc,
  type ToolCardDescriber,
  type ToolExecutor,
} from "@pibot/brain/kit";
import { ConversationsRepo, MessagesRepo } from "@pibot/storage";
import { PiDispatchesRepo } from "../../store/pi-dispatches.ts";
import { botCard, groupCard, sendCard } from "./cards.ts";
import type { RoutingCatalog } from "./catalog.ts";
import { teamDirectory } from "./directory.ts";
import { DispatchFollower, dispatchWork } from "./dispatch.ts";
import { dispatchBatch, registerDispatchControl } from "./dispatch-control.ts";
import {
  dispatchAnswer,
  dispatchCorrection,
  dispatchFollowUp,
  dispatchResult,
  readBackAnswer,
  readBackRequest,
} from "./dispatch-guard.ts";
import { dispatchPolicy } from "./dispatch-policy.ts";
import { say } from "./lookup.ts";
import { botManage, groupManage, teamList } from "./manage.ts";

export function registerPiManager(
  ctx: CapabilityContext,
  handle: RegisterRpc,
  catalog: RoutingCatalog,
) {
  const follower = new DispatchFollower(ctx);
  const reply: NonNullable<typeof ctx.local.dispatchReply> = (botId, topicId, text) => {
    if (
      text.length > 240 ||
      (!readBackRequest(text) &&
        !/第[一二三两123]|句|what about|how about|怎么说|算出来|进度|进展|任务|结果|回复|完成|做完|怎么样|如何|哪一步|哪步|到哪|等什么|呢|status|progress|result|done|update|ready/iu.test(
          text,
        ))
    )
      return;
    const conversationId = topicId ?? new ConversationsRepo(ctx.db).currentDmIfPresent(botId)?.id;
    if (!conversationId) return;
    const items = dispatchBatch(ctx, follower, { botId, conversationId });
    if (!items.length) return;
    if (readBackRequest(text)) {
      const last = new MessagesRepo(ctx.db).list(conversationId, { limit: 1 })[0];
      const body = readBackAnswer(last, items, ctx.chat.currentLanguage());
      return body ? { topicId: conversationId, body } : undefined;
    }
    // If the scoped voice handler did not run, never let a model invent a successful
    // action or turn a correction into a new assignment.
    const body =
      dispatchFollowUp(text) === "control" || dispatchCorrection(text, items)
        ? say(
            ctx.chat.currentLanguage(),
            "还没有修改或停止任务。请在原任务回执里操作，或在语音对话中说完整的序号和指令。",
            "No task was changed or stopped. Use the original receipt or say the task number and full instruction in voice mode.",
          )
        : dispatchAnswer(text, items, ctx.chat.currentLanguage());
    return body ? { topicId: conversationId, body } : undefined;
  };
  ctx.local.dispatchReply = reply;
  const reference: NonNullable<typeof ctx.local.dispatchReference> = (
    botId,
    conversationId,
    text,
  ) => {
    if (
      !/(?:刚才|上次|前面|上面|刚刚|接着|上一个|这个结果|这些结果|这份结果|返回的|算出的|给出的|派发的|委派的|previous result|those results|that result)/iu.test(
        text,
      ) ||
      /(?:交给|派给|再派|重新派|新话题|换个话题)/u.test(text)
    )
      return;
    const items = dispatchBatch(ctx, follower, { botId, conversationId });
    const named = items.filter((item) => text.includes(item.targetName));
    if (!named.length && !/(?:结果|回复|回执|日均|总计|销量|派发|委派|result)/iu.test(text)) return;
    if (!named.length && items.length > 1 && !/(?:这些|所有|两项|全部|both|all)/iu.test(text))
      return;
    const answers = (named.length ? named : items).flatMap((item) => {
      if (!item.runId || item.status !== "done" || !item.finishedAt) return [];
      const line = dispatchResult(item, ctx.chat.currentLanguage());
      return line ? [line] : [];
    });
    return answers.length ? answers.join("\n").slice(0, 2000) : undefined;
  };
  ctx.local.dispatchReference = reference;
  // The kernel only offers and allows these in Pi's own direct chat; each executor checks it
  // again so a future routing change can never run them for anyone else.
  const onlyPi =
    (
      run: (
        context: Parameters<ToolExecutor>[0],
        call: Parameters<ToolExecutor>[1],
        signal: AbortSignal,
        authorization: Parameters<ToolExecutor>[3],
      ) => LocalToolResult | Promise<LocalToolResult>,
    ): ToolExecutor =>
    async (context, call, signal, authorization) =>
      mainDirectRun(ctx.local, context) ||
      (authorization?.confirmedNow && mainAcpCreationRun(ctx.local, context, call.tool, call.input))
        ? run(context, call, signal, authorization)
        : {
            text: say(
              context.language,
              "只有默认 Pi 在和用户的私聊里能用",
              "Only the default Pi can use this, in its own chat with the person",
            ),
            isError: true,
          };
  const withAcpSource =
    (tool: string, describe: ToolCardDescriber): ToolCardDescriber =>
    (context, input, language, prepared) => {
      const card = describe(context, input, language, prepared);
      if (!mainAcpCreationRun(ctx.local, context, tool, input)) return card;
      return {
        ...card,
        lead: say(
          language,
          "这项申请来自 ACP 会话。请核对下方对象，再在 Pi Bot 内确认。",
          "This request came from an ACP session. Review the details below and confirm in Pi Bot.",
        ),
      };
    };
  const releases = [
    ctx.tools.executor(
      "team_list",
      onlyPi((context, call) => teamList(ctx, context, call.input)),
    ),
    ctx.tools.executor(
      "team_directory",
      onlyPi((context, call) => teamDirectory(ctx, catalog, context, call.input)),
    ),
    ctx.tools.executor(
      "bot_manage",
      onlyPi((context, call, signal) => botManage(ctx, context, call.input, signal)),
    ),
    ctx.tools.executor(
      "group_manage",
      onlyPi((context, call) => groupManage(ctx, context, call.input)),
    ),
    ctx.local.provideToolPolicyFor("catalog_install", async (context, _call, _tool, input) => {
      if (!mainDirectRun(ctx.local, context)) return { requests: [] };
      const selection = await catalog.prepare(input);
      return {
        requests: [],
        prepared: selection?.entry,
        binding: selection?.binding,
      };
    }),
    ctx.tools.executor(
      "catalog_install",
      onlyPi((context, _call, signal, authorization) =>
        authorization
          ? catalog.install(context, authorization.data, signal, authorization.assertCurrent)
          : {
              text: say(context.language, "安装需要授权", "Installation needs authorization"),
              isError: true,
            },
      ),
    ),
    ctx.tools.card("catalog_install", catalog.card),
    ...(["bot", "group"] as const).flatMap((kind) => {
      const tool = kind === "bot" ? "send_to_bot" : "send_to_group";
      return [
        ctx.local.provideToolPolicyFor(tool, (context, _call, _name, input, signal) =>
          dispatchPolicy(ctx, follower, kind, context, input, signal),
        ),
        ctx.tools.executor(
          tool,
          onlyPi((context, call, signal, authorization) =>
            dispatchWork(ctx, follower, kind, context, call, signal, authorization),
          ),
        ),
        ctx.tools.card(tool, sendCard(ctx, kind)),
      ];
    }),
    ctx.tools.card("bot_manage", withAcpSource("bot_manage", botCard(ctx.db))),
    ctx.tools.card("group_manage", withAcpSource("group_manage", groupCard(ctx.db))),
  ];
  registerDispatchControl(ctx, handle, follower);
  const repo = new PiDispatchesRepo(ctx.db);
  handle("teams.dispatches", ({ messageId }: { messageId: string }) =>
    repo.forMessage(messageId).map((item) => follower.verified(item)),
  );
  return {
    /** Receipts left open by a restart catch up with what happened meanwhile. */
    start() {
      repo.abandonUnsent();
      follower.recover();
    },
    groupChanged: (groupId: string) => follower.groupChanged(groupId),
    stop() {
      if (ctx.local.dispatchReply === reply) ctx.local.dispatchReply = undefined;
      if (ctx.local.dispatchReference === reference) ctx.local.dispatchReference = undefined;
      follower.stop();
      for (const release of releases) release();
    },
  };
}
