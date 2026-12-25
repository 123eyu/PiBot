import type { ToolRunContext } from "../../core/local-types.ts";
import type { LocalService } from "../../local-service.ts";
import { spokenRun } from "../tools/browser/spoken-browser.ts";

/**
 * Someone who talks cannot look at a card for every fork in the road. Which page to go back to is
 * decided and said; what costs something when guessed wrong is still asked.
 */
export function spokenChoicesFact(
  local: LocalService,
  context: ToolRunContext,
): string | undefined {
  if (!spokenRun(local, context)) return undefined;
  return context.language === "zh"
    ? "用户在说话，不方便看卡片选择。能撤回的小事（比如返回哪个页面、用哪个窗口）直接做最可能的那一个，再用半句话说明做了什么；只有猜错会带来损失时才问。这类小问题要问就用一句话直接问，不要用 ask_user 列出几个选项。购买、发送、删除和需要批准的操作照旧，不能因此少问。"
    : "The user is speaking, and a card with choices is a detour for them. For small things that can be undone (which page to go back to, which window), do the most likely one and say in half a sentence what you did; ask only when a wrong guess costs something. When such a small question must be asked, ask it in one spoken sentence rather than with ask_user and several options. Purchases, sending, deleting and anything that needs approval stay exactly as they are: this is no reason to ask less there.";
}
