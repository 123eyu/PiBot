import type { LocalToolCall } from "@pibot/agent";
import type { PersonBrowser } from "@pibot/protocol-base";
import { browserPrivateNetworkHost, isLoopbackOrUnspecifiedAddress } from "@pibot/protocol-base";
import { BotsRepo, ChatAdditionsRepo, SettingsRepo } from "@pibot/storage";
import { externalRequest } from "../../../core/external-request.ts";
import type { ToolRunContext } from "../../../core/local-types.ts";
import { ownUserTurnUsage } from "../../../core/main-direct.ts";
import type { LocalService } from "../../../local-service.ts";
import { browserName, chosenBrowser } from "./chosen-browser.ts";

/** A chat of the person with one Bot; groups, routines, handed-out tasks and guests are not. */
export function ownChat(local: LocalService, context: ToolRunContext): boolean {
  return !(
    context.groupId ||
    context.permissionGroupId ||
    context.threadId ||
    context.executionTaskId ||
    context.routineRunId ||
    context.routineSource ||
    context.auditSource ||
    context.delegatedHome ||
    context.delegatedHumanApproval ||
    externalRequest(local, context)
  );
}

/**
 * What the person said or typed in their own chat with a Bot at this computer; undefined for any
 * other turn, also one from an external agent.
 */
export function ownTurn(local: LocalService, context: ToolRunContext) {
  if (!ownChat(local, context)) return undefined;
  const { db } = local.deps;
  const usage = ownUserTurnUsage(local, context);
  if (usage?.inputOrigin !== "user") return undefined;
  if (new BotsRepo(db).get(context.botId)?.kind === "agent") return undefined;
  return usage;
}

/** The person said this in conversation mode, or said something to it on the way. */
export function spokenRun(local: LocalService, context: ToolRunContext): boolean {
  const usage = ownTurn(local, context);
  if (!usage) return false;
  return usage.spoken === true || new ChatAdditionsRepo(local.deps.db).spoken(context.runId);
}

/**
 * May an address go to the person's browser without the extension? Only where they sit at it:
 * in their own chat, spoken or typed, unless settings keep Bots out of their browser.
 */
export function mayHandOver(local: LocalService, context: ToolRunContext): boolean {
  return (
    new SettingsRepo(local.deps.db).get().browserExtensionPreference !== "bot" &&
    !!ownTurn(local, context)
  );
}

/** Someone who talks to the Bot looks at their own browser, unless settings keep Bots out of it. */
export function spokenBrowser(local: LocalService, context: ToolRunContext): boolean {
  return (
    new SettingsRepo(local.deps.db).get().browserExtensionPreference !== "bot" &&
    spokenRun(local, context)
  );
}

/** A page of the web; files, this computer's own services and the local network are not. */
function webPage(value: unknown): boolean {
  if (typeof value !== "string") return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return !isLoopbackOrUnspecifiedAddress(url.hostname) && !browserPrivateNetworkHost(url.hostname);
}

/**
 * The call with the person's browser filled in where it leaves that open. It then is the very
 * call a typed task would make with `userBrowser:true`, so policy, card and execution are the
 * same. With `onlyNamed` just the pages for which the person named one of their browsers.
 */
export function inUserBrowser(call: LocalToolCall, onlyNamed = false): LocalToolCall {
  const { input } = call;
  if (input.userBrowser !== undefined) return call;
  const theirs = (open: Record<string, unknown>) =>
    webPage(open.url) && (!onlyNamed || open.browser !== undefined);
  if (call.tool === "browser_open")
    return theirs(input) ? { ...call, input: { ...input, userBrowser: true } } : call;
  if (call.tool !== "browser_run" || !Array.isArray(input.steps)) return call;
  const steps = input.steps.map((step: unknown) => {
    const open = (step as { open?: Record<string, unknown> } | null)?.open;
    return open && typeof open === "object" && open.userBrowser === undefined && theirs(open)
      ? { ...(step as object), open: { ...open, userBrowser: true } }
      : step;
  });
  return { ...call, input: { ...input, steps } };
}

/** Said in the run state, after the cached prompt; `browser_open` tells what it means. */
export function spokenBrowserFact(
  local: LocalService,
  context: ToolRunContext,
): string | undefined {
  if (!local.deps.host.browser || !spokenBrowser(local, context)) return undefined;
  const used = chosenBrowser(local, context);
  const zh = context.language === "zh";
  const which = zh
    ? used
      ? `这次对话用的是 ${browserName(used)}，会自动接着用；他点名换一个时才写 browser。`
      : "他点名某个浏览器时写 browser，没点名就不写，会用他的默认浏览器。"
    : used
      ? ` This conversation uses ${browserName(used)} and goes on with it by itself; pass browser only when they name another one.`
      : " Pass browser when they name one of their browsers; without it their default one is used.";
  return zh
    ? `用户这次是在说话：网页在他自己的浏览器里打开，不用 Pi Bot 的内置浏览器。browser_open 和 browser_run 不用写 userBrowser，公网网址会自动在他的浏览器里打开；只有他点名要内置浏览器（Bot 浏览器）时才写 userBrowser:false。本地文件、内网地址和你自己启动的服务照旧在内置浏览器打开。${which}`
    : `The user is speaking this time: web pages open in their own browser, not in Pi Bot's built-in one. Leave userBrowser out of browser_open and browser_run and public addresses open in the user's browser by themselves; pass userBrowser:false only when they ask for the built-in (Bot) browser by name. Local files, local-network addresses and services you started still open in the built-in browser.${which}`;
}

/** `browser` is the one it went to, where that is known. */
export function handedOverText(url: string, browser?: PersonBrowser): string {
  const { hostname } = new URL(url);
  const name = browser && browserName(browser);
  return `已把 ${hostname} 的网址交给用户电脑的${name ? ` ${name}` : "默认浏览器"}。Pi Bot 看不到它有没有打开、页面上是什么，所以只能说「已交给${name ?? "你的浏览器"}打开」，不要说页面已经加载好。browser_* 工具看不到这个页面。任务还没做完（比如要在页面里查找、点击或填写）就接着用电脑工具操作那个浏览器：没有加载时先用 tool_discover 选 computer 组，先看一眼窗口确认是这个页面。只要求打开的，到这里就可以回复用户 / The address on ${hostname} was handed to ${name ?? "the default browser"} on the user's computer. Pi Bot cannot see whether it opened or what it shows, so say it was passed to ${name ?? "their browser"}, not that the page loaded. The browser_* tools cannot see this page. If the task needs more (searching, clicking or filling in on the page), go on with the computer tools in that browser: load group computer with tool_discover if they are not there, and look at the window first to make sure it is this page. If only opening was asked for, you can answer now.`;
}
