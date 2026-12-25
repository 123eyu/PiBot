import { appNameKey, type ComputerRunContext, instantCommand } from "@pibot/brain/kit";
import type { ComputerApp } from "@pibot/computer-use-contract/full";
import { sameAppId } from "@pibot/computer-use-contract/full";
import { ComputerStepsRepo, MessagesRepo, RunsRepo } from "@pibot/storage";
import type { ComputerContext } from "../../context.ts";

/** One ordinary tool call, and what may be said once it went through. */
export interface InstantStep {
  tool: "open_app" | "keys";
  input: Record<string, unknown>;
  said: string;
}

/** The person waits for this before the model would even start, so it has to be quick. */
const LOOKUP_MS = 800;
/** "Scroll down" means the app the Bot has just been operating, not one from this morning. */
const RECENT_MS = 10 * 60_000;

export const BROWSERS =
  /^(?:com\.apple\.safari|com\.google\.chrome|com\.microsoft\.edgemac|com\.brave\.browser|org\.chromium\.chromium|org\.mozilla\.firefox|chrome\.exe|msedge\.exe|brave\.exe|firefox|google-chrome|microsoft-edge|brave-browser)/i;

/** A question mark in either writing, also inside a sentence, but not the one in a web address. */
const QUESTION_MARK = /[？❓❔]|\?(?![\w=&%/-])/u;
/** Asking without a question mark ("请告诉我要后退还是提交。"). */
const ASKS =
  /请(?:你|您)?(?:先|再)?(?:选|确认|决定|告诉我|回复|指示)|\b(?:let me know|tell me|please (?:choose|pick|select|confirm|decide|reply))\b/i;

/**
 * The step a fixed command stands for, or undefined to leave the message to the model. It is only
 * a tool call: the caller sends it through the same gate, cards, step rows and audit as any other.
 */
export async function instantStep(
  local: ComputerContext,
  context: ComputerRunContext,
  message: string,
  signal: AbortSignal,
): Promise<InstantStep | undefined> {
  if (context.externalRequest || context.routineRunId || context.groupId) return undefined;
  const command = instantCommand(message);
  if (!command) return undefined;
  const zh = context.language === "zh";
  if (command.kind === "open_app") {
    const app = await installed(command.app);
    if (!app) return undefined;
    return {
      tool: "open_app",
      input: { app: app.id, ...(command.front ? { front: true } : {}) },
      // Said only when the step went through, and with `front` that means the window was seen there.
      said: command.front
        ? zh
          ? `已切换到${app.name}。`
          : `Switched to ${app.name}.`
        : zh
          ? `已打开${app.name}。`
          : `Opened ${app.name}.`,
    };
  }
  // Every one of these words means something else in an ordinary chat.
  const previous = previousRun();
  if (!previous) return undefined;
  const app = lastOperated(previous.id);
  // "Back" right after "submit it, or go back?" is the answer to that, typed or spoken.
  if (!app || endedAsking(previous.id)) return undefined;
  const mac = local.deps.platform === "darwin";
  const mod = mac ? "cmd" : "ctrl";
  const [combo, zhName, enName] =
    command.kind === "scroll"
      ? {
          down: [["pagedown"], "往下翻页", "Page Down"] as const,
          up: [["pageup"], "往上翻页", "Page Up"] as const,
          top: [["home"], "到顶部", "Home"] as const,
          bottom: [["end"], "到底部", "End"] as const,
        }[command.direction]
      : {
          back: [mac ? ["cmd", "["] : ["alt", "left"], "后退", "Back"] as const,
          forward: [mac ? ["cmd", "]"] : ["alt", "right"], "前进", "Forward"] as const,
          reload: [[mod, "r"], "刷新", "Reload"] as const,
          new_tab: [[mod, "t"], "新标签页", "New Tab"] as const,
        }[command.action];
  // The same shortcut is "Reply" in a mail app: page commands are for browsers.
  if (command.kind === "page" && !BROWSERS.test(app.id)) return undefined;
  return {
    tool: "keys",
    input: { app: app.id, combo: [...combo] },
    // Only what is known: the keys were sent. Nobody looked at what the page did with them.
    said: zh ? `已在${app.name}里按了“${zhName}”。` : `Pressed ${enName} in ${app.name}.`,
  };

  /** The one installed app with exactly this name, in the system's language or its own. */
  async function installed(name: string): Promise<ComputerApp | undefined> {
    const host = local.computerHost(context);
    if (!host) return undefined;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(LOOKUP_MS)]);
    try {
      const list = await host.call("host.computer.installedApps", {}, limit);
      if (!list.supported) return undefined;
      const wanted = appNameKey(name);
      const named = list.apps.filter((app) => appNameKey(app.name) === wanted);
      const only = named.length === 1 ? named[0] : undefined;
      if (named.length) return only && { id: only.id, name: only.name };
      // The other language's name ("Calculator" on a Chinese system): the OS looks it up whole.
      const { id } = await host.call("host.computer.resolveAppName", { name }, limit);
      const found = id ? list.apps.find((app) => sameAppId(app.id, id)) : undefined;
      return found && { id: found.id, name: found.name };
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }

  /** The Bot's run just before this message in this chat. */
  function previousRun() {
    if (!context.conversationId) return undefined;
    const previous = new RunsRepo(local.deps.db)
      .list({ conversationId: context.conversationId }, { limit: 5 })
      .find((run) => run.id !== context.runId);
    return previous?.botId === context.botId ? previous : undefined;
  }

  /** The app of the last thing that run did, when that was operating the computer. */
  function lastOperated(runId: string): ComputerApp | undefined {
    // Newest first.
    const last = new ComputerStepsRepo(local.deps.db)
      .list({ botId: context.botId, runId }, { limit: 20 })
      .find((step) => step.result === "done");
    if (!last || Date.now() - Date.parse(last.createdAt) > RECENT_MS) return undefined;
    return last.app;
  }

  /**
   * Whether that run left the person a question: an open choice card, or one in its last words.
   * The list of open questions can't tell: a card leaves it once the person has sent anything,
   * and this message is already saved. Taking a courtesy ("anything else?") for a question only
   * costs the model call.
   */
  function endedAsking(runId: string): boolean {
    const messages = new MessagesRepo(local.deps.db);
    const replies = messages.assistantIdsForRun(runId).flatMap((id) => messages.get(id) ?? []);
    if (replies.some(({ usage }) => waitsForAnswer(usage))) return true;
    const words = replies.findLast(({ content }) => content.trim())?.content ?? "";
    return QUESTION_MARK.test(words) || ASKS.test(words);
  }
}

function waitsForAnswer(usage: unknown): boolean {
  if (!usage || typeof usage !== "object" || !("executionPause" in usage)) return false;
  const pause = usage.executionPause;
  return (
    !!pause &&
    typeof pause === "object" &&
    "reason" in pause &&
    pause.reason === "needs_user" &&
    !("answer" in pause && pause.answer)
  );
}
