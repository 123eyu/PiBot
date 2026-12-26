import { type ComputerRunContext, goesOn, mayOrder, worksIn } from "@pibot/brain/kit";
import type { ComputerApp } from "@pibot/computer-use-contract/full";
import { sameAppId } from "@pibot/computer-use-contract/full";
import { BotComputerAlwaysRepo } from "@pibot/storage";
import type { ComputerContext } from "../../context.ts";
import { CARD_DECLINED, CARD_UNANSWERED } from "../grants/computer-grants.ts";
import { evaluateComputerCall } from "../grants/computer-grants-checks.ts";
import { lastWindow, oneBaseline, rememberTree } from "./computer-observe.ts";
import { documentText, otherWindowsText, treeTruncationText } from "./computer-text.ts";
import { boundedTree } from "./tree-budget.ts";

/** Longer than a normal read, shorter than the model call it saves. */
const VIEW_WAIT_MS = 1_500;
const VIEW_CHARS = 8_000;
const MAX_APPS = 2;
/** How long the list of installed apps may take; it is cached, so only the first is slow. */
const LIST_WAIT_MS = 800;

/** What people call the system's own apps; the grant list holds the names the system reports. */
const CALLED: Readonly<Record<string, readonly string[]>> = {
  "com.apple.finder": ["finder", "访达", "訪達"],
  "com.apple.safari": ["safari"],
  "com.apple.textedit": ["textedit", "文本编辑", "文字編輯"],
  "com.apple.notes": ["备忘录", "備忘錄"],
  "com.apple.mail": ["邮件应用", "郵件 app"],
  "com.apple.ical": ["日历", "行事曆"],
  "com.apple.reminders": ["提醒事项", "提醒事項"],
  "com.apple.calculator": ["calculator", "计算器", "計算機"],
};
/** How long after its last step a message may still go on in the same window; as instant steps. */
const GOES_ON_MS = 10 * 60_000;

const calledOf = (app: ComputerApp) => CALLED[app.id.toLowerCase()] ?? [];

/** Runs one ui_tree call for the app through the run's own gate (the card included). */
export type AskFirst = (
  app: string,
) => Promise<{ allowed: boolean; reason?: string; text?: string; failed?: boolean }>;

export interface FirstView {
  /** The windows read, for the first request. */
  view?: string;
  /** The app the person was asked about before the run and did not allow. */
  declined?: { app: string; answered: boolean };
}

/**
 * The windows a desktop task starts from, read before the first model request so that request can
 * already act. Only when the person's own message orders work in an app they allow permanently, and
 * is nothing but that order (desktop-order.ts): what is read goes to the model. It passes the gate
 * of a ui_tree call, never opens a card, and is recorded like one. Undefined whenever anything is
 * in doubt; the run then starts as it always did. A message that names no app reads nothing while
 * desktop-order.ts is set to "strict": it may be about anything said before.
 *
 * `ask`: an installed app the message names as the place to act, and that is not allowed yet, is
 * read through an ordinary ui_tree call now, which raises the usual card, instead of after a
 * model call that could only ask for it. Same card, choices, step row and audit as that call; a
 * new user's first task otherwise never starts from a view. Only while the person who sent the
 * message is there to answer, and only if they are asked: approving everything on its own is no
 * answer for an app they never allowed, so there the model decides first.
 */
export async function firstView(
  local: ComputerContext,
  context: ComputerRunContext,
  message: string,
  signal: AbortSignal,
  options: { ask?: AskFirst } = {},
): Promise<FirstView | undefined> {
  const { ask } = options;
  if (context.externalRequest || context.routineRunId || context.groupId || !message.trim())
    return undefined;
  const allowed = new BotComputerAlwaysRepo(local.deps.db).get(context.botId)?.apps ?? [];
  let standing = allowed.filter((app) => worksIn(message, app.name, calledOf(app), app.id));
  let asked: ComputerApp[] = [];
  if (
    ask &&
    mayOrder(message) &&
    standing.length < MAX_APPS &&
    !context.runWorkplace?.boundary.location?.target.startsWith("runner:") &&
    local.attended(context)
  ) {
    const installed = await local.computerGrants.installedApps(
      AbortSignal.any([signal, AbortSignal.timeout(LIST_WAIT_MS)]),
    );
    signal.throwIfAborted();
    asked = installed.filter(
      (app, i) =>
        !allowed.some((held) => sameAppId(held.id, app.id)) &&
        installed.findIndex((other) => sameAppId(other.id, app.id)) === i &&
        worksIn(message, app.name, calledOf(app), app.id),
    );
    for (const app of asked) {
      const policy = await evaluateComputerCall(
        local,
        context,
        { tool: "ui_tree", apps: [app.id], coordinates: false, always: allowed },
        signal,
      );
      if (policy.decision !== "ask") return undefined;
    }
  }
  // The next order in the same window seldom names the app again. The ids the model
  // still has are from before, and the person may have changed the window since.
  const last =
    standing.length || asked.length || !goesOn(message)
      ? undefined
      : lastWindow(context, GOES_ON_MS);
  if (last)
    standing = allowed.filter(
      (app) => sameAppId(app.id, last.app) || app.name.toLowerCase() === last.app.toLowerCase(),
    );
  const apps = [...standing, ...asked];
  if (!apps.length || apps.length > MAX_APPS) return undefined;
  // What was read is always given, also when another app could not be: the host acts in the window
  // read last, and a step the model decides on must not depend on one it was never shown.
  const parts: string[] = [];
  const given = () => (parts.length ? { view: parts.join("\n\n") } : undefined);
  try {
    // The person takes as long as they need; the other reads' limit starts after their answer.
    for (const app of asked) {
      const step = await ask?.(app.name);
      signal.throwIfAborted();
      if (!step) return given();
      if (!step.allowed) {
        const answered = step.reason === CARD_DECLINED;
        // Refused for another reason (blocked, a browser with its extension, no host): no card
        // was answered, so there is nothing to tell the model that its own call would not find.
        return answered || step.reason === CARD_UNANSWERED
          ? { ...given(), declined: { app: app.name, answered } }
          : given();
      }
      // A read that failed is the model's to repeat.
      if (step.failed || !step.text) return given();
      parts.push(`app ${JSON.stringify(app.name)}\n${step.text}`);
    }
    const limit = AbortSignal.any([signal, AbortSignal.timeout(VIEW_WAIT_MS)]);
    for (const app of standing) {
      const part = await read(app, limit);
      if (part === undefined) return given();
      parts.push(part);
    }
  } catch {
    signal.throwIfAborted();
  }
  return given();

  async function read(app: ComputerApp, active: AbortSignal) {
    const decision = await local.computerGrants.authorize(
      context,
      // By name: an id is looked up in the full app list, which takes a while after start-up.
      { id: "first-view", tool: "ui_tree", input: { app: app.name }, standingOnly: true },
      active,
    );
    if (!decision.allow) return undefined;
    const held = local.computerGrants
      .grantedApps(context.runId)
      .find((item) => sameAppId(item.id, app.id));
    // The name must have led to the very app that is allowed.
    if (!held) return undefined;
    const token = local.computerGrants.token(context.runId);
    const host = local.computerHost(context);
    if (!token || !host) return undefined;
    if (local.connectionRestriction(context, "ui_tree", [app.id])) return undefined;
    const where = last ? { window: last.id } : {};
    const result = await host.call(
      "host.computer.uiTree",
      { token, app: app.id, ...where },
      active,
    );
    // A long window is shown by its visible part, with a line on how to read the rest.
    const shown = result.ok
      ? boundedTree(result.elements, {
          filtered: false,
          zh: context.language === "zh",
          chars: VIEW_CHARS,
        })
      : undefined;
    await local.computerSteps.record(context, {
      toolCallId: "first-view",
      app: held,
      method: "ui",
      stage: "background",
      target:
        context.language === "zh" ? "读取界面（开始任务时）" : "read the window (at the start)",
      result: result.ok ? "done" : "error",
    });
    if (!result.ok || !shown) return undefined;
    context.computerElements ??= new Map();
    for (const e of result.elements)
      context.computerElements.set(e.id, `${e.role}${e.name ? ` ${e.name}` : ""}`);
    // Under every name the model may use for it in its first step.
    for (const name of new Set([app.id, app.name])) rememberTree(context, name, where, result);
    oneBaseline(context, app.id, app.name);
    return `app ${JSON.stringify(app.name)} window ${JSON.stringify(result.window)}${treeTruncationText(result)}${documentText(result)}${otherWindowsText(result)}\n${shown.text}${shown.note}`;
  }
}
