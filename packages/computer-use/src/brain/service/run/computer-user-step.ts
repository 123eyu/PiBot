import type { LocalToolResult } from "@pibot/agent";
import type { ComputerInput, ComputerPrepared, HostCall } from "@pibot/brain/kit";
import { auditText } from "@pibot/brain/kit";
import type {
  ComputerApp,
  ComputerHandoffNotice,
  HostComputerMethods,
  Result,
} from "@pibot/computer-use-contract/full";
import { sameAppId, windowVisibilityReason } from "@pibot/computer-use-contract/full";
import type { ComputerExecutionRun } from "../../context.ts";
import { delay } from "../grants/computer-foreground.ts";

type Tree = Extract<Result<typeof HostComputerMethods, "host.computer.uiTree">, { ok: true }>;
type Rect = { x: number; y: number; width: number; height: number };

// A chat waits five minutes for a login or a phone; routines keep their own approval wait.
const CHAT_WAIT_MS = 5 * 60_000;
const POLL_MS = 1_000;
// Two reads in a row must agree the blocker is gone: a sheet animating out, or a page that
// redraws between two dialogs, must not count as done.
const GONE_READS = 2;
// Reads that keep failing (permission pulled, app hung) stop the watch; the card still settles
// by its buttons or the wait.
const FAILED_READS = 10;
const TEXT_CAP = 40;
const BLOCKER_ROLE = /sheet|dialog|alert|popover|modal/i;

const UNAVAILABLE =
  "这里不能等用户处理（没有可显示卡片的对话、执行端或 YOLO 模式）。告诉用户需要他做什么，然后结束这一轮 / Waiting for the user is not possible here (no conversation to show the card, a runner, or YOLO mode). Tell the user what they need to do and end the turn.";
const RESOLVED =
  "用户已处理好（挡住的窗口已关闭）。先读一次界面确认现在的状态，再继续 / The user took care of it (the blocking window is gone). Read the window once to confirm where things stand, then continue.";
const CONTINUED =
  "用户点了继续。先读一次界面确认现在的状态，再继续 / The user clicked Continue. Read the window once to confirm where things stand, then continue.";
const DECLINED =
  "用户选择不处理。不要再等，也不要替用户做这一步：告诉用户这一步没做 / The user chose not to do it. Do not wait again or do this step for them: tell the user it was not done.";
const TIMEOUT =
  "等了很久用户没有处理。不要再等：告诉用户需要他做什么，然后结束 / The user did not handle it in time. Do not wait again: tell the user what they need to do, then end.";
const CANCELLED = "已停止 / Stopped";

/**
 * The Bot's own words on the card: one short line, redacted, and with long digit runs (codes,
 * card or phone numbers) cut out, since the card shows on the screen and the island.
 */
function cardText(raw: string | undefined, run: ComputerExecutionRun) {
  if (!raw) return undefined;
  const line = auditText(raw, run.local.deps.redactor)
    .replace(/\s+/gu, " ")
    .replace(/\d{4,}/gu, "…")
    .trim();
  if (!line) return undefined;
  return line.length > TEXT_CAP ? `${line.slice(0, TEXT_CAP - 1)}…` : line;
}

// Role and name only: a dialog the person drags aside is still the same open dialog.
function blockerKeys(tree: Tree) {
  return new Set(
    tree.elements
      .filter((element) => element.depth <= 2 && BLOCKER_ROLE.test(element.role))
      .map((element) => `${element.role}\u0000${element.name ?? ""}`),
  );
}

/** The blocking sheet or dialog on screen, so the island can stay off it. */
function blockerBounds(tree: Tree): Rect | undefined {
  const boxes = tree.elements
    .filter((element) => element.depth <= 2 && BLOCKER_ROLE.test(element.role) && element.bounds)
    .map((element) => element.bounds as Rect);
  // No dialog in the tree: the window itself is the thing to answer (WeChat's "confirm on phone").
  const root = tree.elements.find((element) => element.depth === 0)?.bounds;
  const pick = boxes.length ? boxes : root ? [root] : [];
  if (!pick.length) return undefined;
  const x = Math.min(...pick.map((box) => box.x));
  const y = Math.min(...pick.map((box) => box.y));
  const right = Math.max(...pick.map((box) => box.x + box.width));
  const bottom = Math.max(...pick.map((box) => box.y + box.height));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

const PAGE =
  /(?:等|wait).*(?:页面|网页|界面|应用|程序|窗口|page|app|window|site|screen).*(?:响应|反应|加载|刷新|更新|结果|respon|load|refresh|updat|finish|result)/isu;
const PERSON =
  /用户|您|你|本人|登录|登陆|验证|扫码|密码|手机|授权|允许|手动|同意|审批|弹窗|对话框|点击|输入|person|user|\byou\b|sign|log ?in|code|captcha|password|phone|allow|approv|dialog|prompt|click|enter/iu;

/**
 * Whether the call only waits for a page or an app. A run was held for 84 s, to its time limit,
 * for "waiting for the page to respond": nobody had anything to do. Any word about the person, a
 * sign-in or a code keeps it a wait for them.
 */
export const waitsForPage = (args: { value?: string; need?: string; next?: string }) =>
  (args.need === undefined || args.need === "other") &&
  PAGE.test(args.value ?? "") &&
  !PERSON.test(args.value ?? "");

const ASKS = /付款|支付|确认|選擇|选择|扫|插入|\bpay|confirm|choose|select|scan|plug|insert/iu;
const unclear = new WeakSet<object>();
/**
 * Whether the card would tell the person what is expected of them. "Locating the folder" once
 * held a run until it was stopped. Judged by words, so only the first such call of a run is sent
 * back; the model that means it is believed the second time.
 */
export function saysWhatToDo(
  context: object,
  { need, value = "" }: { need?: string; value?: string },
): boolean {
  if ((need !== undefined && need !== "other") || PERSON.test(value) || ASKS.test(value))
    return true;
  if (unclear.has(context) && value.trim()) return true;
  unclear.add(context);
  return false;
}

/**
 * `ui_action` with action "wait_for_user": a login, phone confirmation, code, captcha or system
 * prompt only the person can do. Shows a "needs you" card (chat, inbox, island; a system
 * notification only where the island cannot show) and waits without model calls, watching the
 * app with cheap tree reads once a second: when the blocking sheet / dialog / window is gone the
 * call returns by itself. Continue and "No thanks" still answer it; the wait is bounded. Nothing
 * here types or clicks, and what the person did is never taken as permission for the next step:
 * that step goes through the gate as usual.
 */
export async function waitForUser(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: Extract<ComputerInput, { tool: "ui_action" }>,
  direct: HostCall<typeof HostComputerMethods>,
  token: string,
  signal: AbortSignal,
): Promise<LocalToolResult> {
  const { local, context } = run;
  const zh = context.language === "zh";
  const { app: rawApp, window } = input.args;
  if (
    context.runWorkplace?.boundary.location?.target.startsWith("runner:") ||
    !local.computerHandoff.available(context) ||
    local.isYolo(context)
  ) {
    if (local.isYolo(context))
      local.approvals.audit.append({
        botId: context.botId,
        runId: context.runId,
        kind: "computer.handoff",
        summary: "Human action required / 需要人工操作",
        detail: {
          actor: "automatic",
          reasonCode: "needs_user_action",
          toolName: "ui_action",
          category: "computer",
          target: auditText(rawApp, local.deps.redactor),
        },
      });
    return { text: UNAVAILABLE };
  }
  const { app: appId } = await local.computerGrants.dispatchApp(context, "ui_tree", rawApp, signal);
  if (local.connectionRestriction(context, "ui_tree", [appId])) return { text: UNAVAILABLE };
  const shown: ComputerApp = local.computerGrants
    .grantedApps(context.runId)
    .find((item) => sameAppId(item.id, appId)) ?? { id: appId, name: appId };
  const read = (active: AbortSignal) =>
    direct.call(
      "host.computer.uiTree",
      { token, app: appId, ...(window ? { window } : {}), depth: 3, maxNodes: 120 },
      active,
    );
  const first = await read(signal);
  if (!first.ok && first.code === "app_not_running")
    return {
      text: zh
        ? `「${shown.name}」没有在运行，没有要用户处理的窗口 / ${shown.name} is not running, so there is nothing for the user to answer`
        : `${shown.name} is not running, so there is nothing for the user to answer`,
      isError: true,
    };
  const start = first.ok
    ? {
        window: first.window.id,
        blockers: blockerKeys(first),
        avoid: blockerBounds(first),
      }
    : undefined;

  // The app quit, or the window this call named was closed. A minimized window, or one on another
  // desktop, still exists: that is not "done".
  const closed = (failure: { code: string; detail?: string | undefined }) =>
    failure.code === "app_not_running" ||
    (!!window && failure.code === "window_not_found" && !windowVisibilityReason(failure.detail));
  // Gone: every blocker seen at the start has left the tree, or (no blocker was seen) the window
  // the person had to answer is no longer among the app's windows. An app that quit is gone too.
  const gone = (tree: Awaited<ReturnType<typeof read>>) => {
    if (!start) return false;
    if (!tree.ok) return closed(tree);
    if (start.blockers.size) {
      const now = blockerKeys(tree);
      return ![...start.blockers].some((key) => now.has(key));
    }
    return (
      tree.window.id !== start.window &&
      !(tree.otherWindows ?? []).some((other) => other.id === start.window)
    );
  };
  const watch = async (active: AbortSignal) => {
    if (!start) return false;
    let streak = 0;
    let failures = 0;
    while (!active.aborted) {
      await delay(POLL_MS, active);
      const tree = await read(active);
      if (!tree.ok && !closed(tree)) {
        if (++failures >= FAILED_READS) return false;
        continue;
      }
      failures = 0;
      streak = gone(tree) ? streak + 1 : 0;
      if (streak >= GONE_READS) return true;
    }
    return false;
  };

  const ask: NonNullable<ComputerHandoffNotice["ask"]> = {
    need: input.args.need ?? "other",
  };
  const reason = cardText(input.args.value, run);
  const next = cardText(input.args.next, run);
  if (reason) ask.reason = reason;
  if (next) ask.next = next;
  if (start?.avoid) ask.avoid = start.avoid;

  const step = await local.computerSteps.record(context, {
    toolCallId: prepared.call.id,
    app: shown,
    method: "ui",
    stage: "background",
    target: zh ? "等你处理" : "waiting for you",
    result: "skipped",
    handoff: "waiting",
  });
  const answer =
    (await local.computerHandoff.ask(
      context,
      {
        tool: "ui_action",
        app: shown,
        failure: { ok: false, code: "unsupported", detail: "user_step" },
        message: "user_step",
        ask,
        chatWaitMs: CHAT_WAIT_MS,
        watch,
      },
      signal,
    )) ?? "cancelled";
  const handled = answer === "continue" || answer === "resolved";
  if (step)
    await local.computerSteps.finishHandoff(context, step.id, {
      stage: "background",
      target: zh ? "等你处理" : "waiting for you",
      result: handled ? "done" : "skipped",
      handoff: handled ? "continued" : "not_handled",
    });
  signal.throwIfAborted();
  switch (answer) {
    case "resolved":
      return { text: RESOLVED };
    case "continue":
      return { text: CONTINUED };
    case "decline":
      return { text: DECLINED };
    case "timeout":
      return { text: TIMEOUT };
    default:
      return { text: CANCELLED, isError: true };
  }
}
