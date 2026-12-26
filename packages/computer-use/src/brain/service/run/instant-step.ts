import { appNameKey, type ComputerRunContext, instantCommand } from "@pibot/brain/kit";
import type { ComputerApp } from "@pibot/computer-use-contract/full";
import { sameAppId } from "@pibot/computer-use-contract/full";
import { BotsRepo, ComputerStepsRepo, MessagesRepo, RunsRepo } from "@pibot/storage";
import type { ComputerContext } from "../../context.ts";

/** One ordinary tool call, and what may be said once it went through. */
export interface InstantStep {
  tool: "open_app" | "keys";
  input: Record<string, unknown>;
  said: string;
  /** Said instead when they went on talking before the app was opened. */
  overtaken?: string;
  /** The same when it was opened by then and only not brought to the front. */
  behind?: string;
  /**
   * To be called once the step is over, refused or not: what the model opens is decided anew.
   * True when they said something else meanwhile.
   */
  /** The answer when the step went out and nobody knows whether it arrived. */
  unsure?: string;
  done?(): boolean;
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
/** "Anything else?" ends a finished task and waits for nothing. */
const COURTESY =
  /(?:还有(?:什么|别的|其他)[^。！？?!\n]{0,16}|还需要[^。！？?!\n]{0,16}|(?:is there )?anything else[^.?!\n]{0,40}|what else[^.?!\n]{0,40})(?:吗|呢|么)?[？?]\s*$/i;

/**
 * The step a fixed command stands for, or undefined to leave the message to the model. It is only
 * a tool call: the caller sends it through the same gate, cards, step rows and audit as any other.
 */
export async function instantStep(
  local: ComputerContext,
  context: ComputerRunContext,
  message: string,
  signal: AbortSignal,
  { spoken = false }: { spoken?: boolean } = {},
): Promise<InstantStep | undefined> {
  if (context.externalRequest || context.routineRunId || context.groupId) return undefined;
  const command = instantCommand(message, botNames(local, context));
  if (!command) return undefined;
  const zh = context.language === "zh";
  if (command.kind === "open_app") {
    // What they say after a question may be the answer to it.
    const before = previousRun();
    if (before && endedAsking(before.id, true)) return undefined;
    // Known from here on: they can take it back while the app is looked up.
    const { runs } = local.computerGrants;
    const run = runs.ensure(context);
    run.fixedSince = begun();
    const found = await appToOpen(local, context, message, signal);
    if (!found) {
      run.fixedSince = undefined;
      return undefined;
    }
    const { app } = found;
    // Someone talking to the Bot wants to see what they told it to open. That is the consent to
    // show this app, for this step; typed, opening stays in the background.
    const front = spoken || found.front;
    if (spoken) run.toldToShow = app.id.toLowerCase();
    return {
      tool: "open_app",
      input: { app: app.id, ...(front ? { front: true } : {}) },
      // Said only when the step went through, and with `front` that means the window was seen there.
      said: found.front
        ? zh
          ? `已切换到${app.name}。`
          : `Switched to ${app.name}.`
        : zh
          ? `已打开${app.name}。`
          : `Opened ${app.name}.`,
      overtaken: zh
        ? `没有${found.front ? "切换到" : "打开"}${app.name}：你刚才又说了别的。`
        : `Did not ${found.front ? "switch to" : "open"} ${app.name}: you said something else meanwhile.`,
      behind: zh
        ? `${app.name}已打开，但没有放到最前面：你刚才又说了别的。`
        : `${app.name} is open but was not brought to the front: you said something else meanwhile.`,
      done: () => {
        const late = runs.saidSince(run);
        run.fixedSince = undefined;
        run.toldToShow = undefined;
        return late;
      },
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
  const { runs } = local.computerGrants;
  const run = runs.ensure(context);
  run.fixedSince = begun();
  // Typed, Pi Bot itself is in front; spoken, it is the page they are looking at.
  run.onlyInFront = spoken ? app.id : undefined;
  return {
    tool: "keys",
    input: { app: app.id, combo: [...combo] },
    // Only what is known: the keys were sent. Nobody looked at what the page did with them.
    said: zh ? `已在${app.name}里按了“${zhName}”。` : `Pressed ${enName} in ${app.name}.`,
    unsure: zh
      ? `在${app.name}里按“${zhName}”时出了问题，可能已经按下，请看一下屏幕。`
      : `Something went wrong while pressing ${enName} in ${app.name}. It may have been pressed; please look at the screen.`,
    overtaken: zh
      ? `没有在${app.name}里按“${zhName}”：你刚才又说了别的。`
      : `Did not press ${enName} in ${app.name}: you said something else meanwhile.`,
    done: () => {
      const late = runs.saidSince(run);
      run.fixedSince = undefined;
      run.onlyInFront = undefined;
      return late;
    },
  };

  /** When these words were sent: what is said after that may take them back. */
  function begun() {
    const sent = new RunsRepo(local.deps.db).get(context.runId)?.createdAt;
    return sent ? Date.parse(sent) : Date.now();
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
   * costs the model call; `courtesy` leaves those out.
   */
  function endedAsking(runId: string, courtesy = false): boolean {
    const messages = new MessagesRepo(local.deps.db);
    const replies = messages.assistantIdsForRun(runId).flatMap((id) => messages.get(id) ?? []);
    if (replies.some(({ usage }) => waitsForAnswer(usage))) return true;
    const last = replies.findLast(({ content }) => content.trim())?.content ?? "";
    const words = courtesy ? last.replace(COURTESY, "") : last;
    return QUESTION_MARK.test(words) || ASKS.test(words);
  }
}

/** Whether the message is a fixed command to open one installed app. */
export async function opensApp(
  local: ComputerContext,
  context: ComputerRunContext,
  message: string,
  signal: AbortSignal,
): Promise<boolean> {
  return !!(await appToOpen(local, context, message, signal));
}

function botNames(local: ComputerContext, context: ComputerRunContext): string[] {
  const name = new BotsRepo(local.deps.db).get(context.botId)?.name;
  return name ? [name] : [];
}

/**
 * Real apps whose name begins like the filler in "打开下微信" and goes on like another app's.
 * They count whether installed or not: the person means them, not what is left without the filler.
 */
const FILLER_NAMES = ["下厨房"];
/** Recognition puts spaces where nobody writes any. */
const joined = (name: string) => appNameKey(name).replace(/\s+/g, "");

/**
 * The one installed app the message tells to open. The words alone can't say where the name ends
 * or whether it is one ("switch to English"), so they are read again with the apps at hand.
 */
async function appToOpen(
  local: ComputerContext,
  context: ComputerRunContext,
  message: string,
  signal: AbortSignal,
): Promise<{ app: ComputerApp; front: boolean } | undefined> {
  const host = local.computerHost(context);
  const names = botNames(local, context);
  const guess = instantCommand(message, names);
  if (!host || guess?.kind !== "open_app") return undefined;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(LOOKUP_MS)]);
  try {
    const listed = await local.computerGrants.installedApps(limit, context);
    const apps = listed.filter((app, i) => listed.findIndex((o) => sameAppId(o.id, app.id)) === i);
    const known = apps.map((app) => ({ app, names: [app.name] }));
    const read = () => {
      const command = instantCommand(
        message,
        names,
        known.map((each) => each.names),
      );
      if (command?.kind !== "open_app") return undefined;
      const wanted = appNameKey(command.app);
      const fits = known.filter((each) => each.names.some((name) => appNameKey(name) === wanted));
      const only = fits.length === 1 ? fits[0]?.app : undefined;
      return only && { app: { id: only.id, name: only.name }, front: !!command.front };
    };
    let found = read();
    if (!found) {
      // The other language's name ("Calculator" on a Chinese system): the OS looks it up whole.
      const asked = [...new Set([guess.said, guess.app])];
      // Two apps of that very name: nobody but the person can tell which.
      if (apps.some((app) => asked.some((name) => appNameKey(app.name) === appNameKey(name))))
        return undefined;
      const ids = await Promise.all(
        asked.map((name) => host.call("host.computer.resolveAppName", { name }, limit)),
      );
      ids.forEach(({ id }, i) => {
        if (id) known.find(({ app }) => sameAppId(app.id, id))?.names.push(asked[i] as string);
      });
      found = read();
    }
    // "打开下厨房" with 厨房 installed: the words may be the longer name. As said, not as installed:
    // 厨房 may be what the system calls Kitchen.
    const cut = found ? [found.app.name, guess.app, guess.said].map(joined) : [];
    const whole = joined(message);
    if (
      [...FILLER_NAMES, ...apps.map((app) => app.name)]
        .map(joined)
        .some(
          (name) =>
            name !== cut[0] &&
            whole.includes(name) &&
            cut.some((short) => name !== short && name.includes(short)),
        )
    )
      return undefined;
    // A switch can show a card with the app's name: that one is read afresh.
    if (found && !found.front && listed.length)
      local.computerGrants.justListed = { runId: context.runId, at: Date.now(), apps: listed };
    return found;
  } catch {
    signal.throwIfAborted();
    return undefined;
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
