import { isAbsolute, join, posix, win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { LocalToolResult } from "@pibot/agent";
import type {
  ComputerInput,
  ComputerPrepared,
  ComputerRunContext,
  HostCall,
} from "@pibot/brain/kit";
import { ignoredComputerFields, TREE_NODES_MAX } from "@pibot/brain/kit";
import type {
  ComputerApp,
  ComputerDelivery,
  ComputerFailure,
  ComputerStepAction,
  ComputerStepReason,
  HostComputerMethods,
  ImageContent,
  Result,
} from "@pibot/computer-use-contract/full";
import {
  buttonAction,
  RpcError,
  sameAppId,
  windowVisibilityReason,
} from "@pibot/computer-use-contract/full";
import { MessagesRepo, RunsRepo } from "@pibot/storage";
import type { ComputerExecutionRun } from "../../context.ts";
import { INPUT_STUCK } from "../grants/computer-foreground.ts";
import { blockedText, HELD_FOR_PERSON, STOPPED_BY_USER } from "../grants/computer-grants.ts";
import { handoffCall } from "../handoff/computer-handoff-run.ts";
import { computerRetryGuard } from "../handoff/computer-retry-guard.ts";
import type { StepInput } from "../steps/computer-steps.ts";
import { boxesUnreadText } from "./box-state.ts";
import { brokenAfterDelivery, noteBrokenAfter } from "./broken-after.ts";
import { readAlso } from "./computer-also.ts";
import { browserAppGuard } from "./computer-browser-guard.ts";
import {
  actsElsewhere,
  baselineOf,
  hasLooked,
  noteLook,
  noteTyped,
  observeAfter,
  readAlertButtons,
  rememberShot,
  rememberTree,
  saysSettled,
  shownElement,
  stillIdle,
  viewLines,
} from "./computer-observe.ts";
import {
  computerProgress,
  computerStoppedText,
  finishComputerProgress,
} from "./computer-progress.ts";
import type { ComputerRun } from "./computer-runs.ts";
import {
  AT_END_EN,
  AT_END_ZH,
  CARET_UNKNOWN,
  COMBO_LOST,
  COMBO_OTHERWISE,
  coveredText,
  dialogNews,
  documentText,
  endsText,
  failureText,
  fileTypeNote,
  isFinder,
  maybeHiddenText,
  nothingSent,
  OLD_TEXT_EN,
  OLD_TEXT_ZH,
  oldTextNote,
  opensPanel,
  otherWindowsText,
  ownWindow,
  PRESS_TAKES_NO_VALUE,
  scrollKeys,
  selectedOnlyText,
  sliderText,
  toldDialogs,
  tookText,
  treeTruncationText,
  uncoveredText,
  untrusted,
  windowIdText,
  wrongChoiceText,
} from "./computer-text.ts";
import { saysWhatToDo, waitForUser, waitsForPage } from "./computer-user-step.ts";
import { focusValueText } from "./computer-value.ts";
import { noEffectText } from "./no-effect.ts";
import {
  askBeforeStep,
  asksOwn,
  clearEntry,
  noteEntry,
  PERSON_SENDS,
  type SpokenCheck,
  viewOf,
} from "./outward-ask.ts";
import { confirmPersonValue, confirmRepeatPress, personValueText } from "./person-value.ts";
import { keepPicture, namedPlaces, pictureFrom, pictureOf } from "./picture-places.ts";
import {
  changesCall,
  isSaveShortcut,
  mailApp,
  messagingApp,
  outwardCall,
  outwardId,
  savesByKeys,
} from "./plan-outward.ts";
import { NOT_SETTABLE, TAKES_KEYS } from "./plan-rename.ts";
import { executePlan, type PlanArgs, type PlanHooks, type PointerArgs } from "./plan-run.ts";
import { openPlanStream, otherPlansEnded, streamedPlan, takeAbandoned } from "./plan-stream-run.ts";
import { besideEntry, besideEntryText, isEntry, spareValueText } from "./plan-target.ts";
import { noteStep } from "./plan-unfinished.ts";
import { quietAfterSave, saveSentText } from "./plan-unsaved.ts";
import { noteIdle, repeatable, sameStepText, wasIdle } from "./same-step.ts";
import { holdRepeat, notePress } from "./slow-press.ts";
import { CALL_MS, endOf, forPerson, STEP_MS, TookTooLong, within } from "./time-limit.ts";
import { noteAnswer, shortRead } from "./tree-again.ts";
import { boundedTree } from "./tree-budget.ts";

type Input = ComputerInput;
type Outcome<K extends keyof typeof HostComputerMethods> = Result<typeof HostComputerMethods, K>;

// Model-facing screenshots: long edge near the vision models' native size, bounded bytes so five
// stay well inside the 20 MB image budget of one tool result (pibot-tools).
const SCREENSHOT_EDGE = 1568;
const SCREENSHOT_BYTES = 1024 * 1024;
const DISPLAY_APP_ID = "pibot.display";
// Recent screenshots per run, for attaching to the pointer steps that click on them.
const SHOTS_KEPT = 3;

/** Recent screenshots, for the pointer steps that click on them to show. */
function keepShot(context: ComputerExecutionRun["context"], id: string, image: ImageContent) {
  context.computerShots ??= new Map();
  context.computerShots.set(id, image);
  for (const old of [...context.computerShots.keys()].slice(0, -SHOTS_KEPT))
    context.computerShots.delete(old);
}

/** The plain cause a failed step row shows; raw driver details never reach Records. */
function failureReason(failure: ComputerFailure): ComputerStepReason | undefined {
  if (
    failure.detail === "window_minimized_stale_screenshot" ||
    failure.detail === "window_screenshot_empty"
  )
    return "screenshot_stale";
  const visibility = windowVisibilityReason(failure.detail);
  if (visibility) return visibility;
  if (failure.detail?.startsWith("window_covered_by_other_windows")) return "window_covered";
  if (failure.detail === "window_not_capturable") return "window_not_capturable";
  if (failure.detail?.startsWith("app_launching")) return "app_still_starting";
  // No input was sent because the target field could not be cleared as "not a password field".
  if (
    failure.detail?.startsWith("focus_check_unavailable") ||
    failure.detail?.startsWith("password_check_unavailable")
  )
    return "input_unverified";
  if (failure.detail?.startsWith("focus_check_occluded")) return "window_covered";
  if (failure.detail === "held_for_unread_words") return "words_unread";
  if (failure.detail === "foreground_retry_unavailable") return "still_failing_in_front";
  if (failure.detail?.startsWith("target_app_not_frontmost")) return "not_frontmost";
  switch (failure.code) {
    case "app_not_running":
      return "app_not_running";
    case "window_not_found":
      return "window_not_found";
    case "stale_screenshot":
      return "screenshot_expired";
    case "stale_element":
      return "ui_changed";
    case "timeout":
      return "timed_out";
    case "driver_error":
      return "driver_error";
    default:
      // Grants, blocklist, permissions and refusals already read as "denied" or carry their own
      // card; a generic cause would only repeat them.
      return undefined;
  }
}

/**
 * Executes an operating-the-computer tool through `host.computer.*` with the run's
 * grant token. Refusals come back as text for the model; `needs_foreground` goes through the
 * grant gate's foreground confirmation and is retried once in the foreground. open_app /
 * open_file are opened by the host; a file path first passes the read_file gate.
 */
export async function executeComputer(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: Input,
  signal: AbortSignal,
  /** One step of a plan: the plan watches the host's answers and shows one view at its end. */
  plan?: PlanHooks,
): Promise<LocalToolResult> {
  const sent: Sent = {};
  // Raw reads and window evidence must use the same identity as the grant and dispatch.
  // A streamed batch compares its original arguments before resolving individual steps.
  if (input.args.app && !(input.tool === "ui_action" && input.args.action === "batch")) {
    const bound = run.local.computerGrants.appChoices.boundId(run.context, input.args.app);
    if (bound) input = { ...input, args: { ...input.args, app: bound } } as Input;
  }
  try {
    if (plan) return await executeStep(run, prepared, input, signal, sent, plan);
    const result = await within(
      run.context.runId,
      becomesPlan(input) ? CALL_MS : STEP_MS,
      signal,
      (limited) => executeStep(run, prepared, input, limited, sent),
    );
    const { tool, input: written } = prepared.call;
    const unused = ignoredComputerFields(tool, written);
    const said = unused.length ? `${unusedText(unused, run.context.language)}\n` : "";
    // Advice to try another route must never follow a declined or uncertain send.
    const stuck = sent.spokenSend ? "" : noEffectText(run.context, input, result);
    const acted = tool !== "ui_tree" && tool !== "screenshot";
    noteAnswer(run.context, result.text, acted, acted && result.isError === true);
    return said || stuck ? { ...result, text: `${said}${result.text}${stuck}` } : result;
  } catch (error) {
    // The chat paused at the person's card: their yes, given later, must find this step still to do
    // and not one whose outcome is unknown. A plan's earlier steps may have run, so it keeps that.
    if (signal.aborted && sent.atCard && !sent.delivered && !plan)
      return { text: "已停止 / Stopped", isError: true, details: { nothingSent: true } };
    if (
      error instanceof RpcError &&
      error.message === "computer_app_identity_unavailable" &&
      run.local.computerGrants.appChoices.hasBinding(run.context.runId)
    )
      return {
        text: "未能确认所选应用仍在这台电脑上 / Could not verify the selected app is still installed",
        isError: true,
      };
    if (error instanceof RpcError && error.message === INPUT_STUCK)
      return {
        text: "没有执行：上一个任务的鼠标键盘操作一直没有结束，所以现在不能用鼠标键盘。请告诉用户：重启 Pi Bot 后可以继续 / Not run: the mouse and keyboard step of an earlier task never ended, so they can't be used now. Tell the person that it works again after restarting Pi Bot",
        isError: true,
      };
    if (error instanceof TookTooLong) {
      noteBrokenAfter(run, input.tool, error);
      return finishComputerProgress(run, input, {
        text: sent.spokenSend
          ? sendAdvice[run.context.language]
          : tookTooLongText(run.context.language, error.seconds, sent.delivered),
        isError: true,
      });
    }
    // "Tool failed" after a press that went out reads as "do it again".
    if (signal.aborted || !sent.delivered) throw error;
    noteBrokenAfter(run, input.tool, error);
    return finishComputerProgress(run, input, {
      text: brokenAfterDelivery(run.context.language, sent.delivered === "yes"),
      isError: true,
    });
  }
}

/** A list of steps, or a step that ends with checks, has the plan's limits inside this one. */
const becomesPlan = (input: Input) =>
  (input.tool === "ui_action" && ["batch", "setValue"].includes(input.args.action)) ||
  ((input.tool === "pointer" || input.tool === "keys") &&
    ("closing" in input.args || "check" in input.args));

const tookTooLongText = (language: "zh" | "en", seconds: number, sent: Sent["delivered"]) => {
  const [zh, en] = !sent
    ? ["没有发出任何操作", "nothing was sent"]
    : sent === "yes"
      ? ["操作已经发出，不要重做", "the input was sent; do not repeat it"]
      : ["操作可能已经发出，不要直接重做", "the input may have been sent; do not simply repeat it"];
  return language === "zh"
    ? `这一步 ${seconds} 秒没有结束，已经停止等待：${zh}。先看一次界面，按看到的继续；还是没有反应就如实告诉用户`
    : `This step did not finish within ${seconds} s and is no longer waited for: ${en}. Look at the window once and go on from what it shows; if it still does not answer, tell the person so`;
};

/** What a call carried that its action does not read. Names only, never what was in them. */
const unusedText = (fields: readonly string[], language: "zh" | "en") => {
  const names = fields.slice(0, 8).join(", ");
  return language === "zh"
    ? `没有用上的字段：${names}（不属于这个动作，没有输入、点击或按下）`
    : `Fields not used: ${names} (they do not belong to this action; nothing was typed, clicked or pressed for them)`;
};

const NOT_THE_PERSON = {
  zh: "没有叫用户：等页面不需要人，已改为等页面加载。以后用计划里的 wait 步骤或 ui_tree",
  en: "The person was not called: waiting for a page needs nobody, so this waited for the page to load instead. Next time use a wait step in a plan, or ui_tree",
};

const NOTHING_ASKED = {
  zh: '没有叫用户，什么都没有做：看不出要用户做什么。你自己能做的步骤就用 action "batch" 去做；真要用户亲自做一件事，在 value 里写明用户要做什么，再发一次',
  en: 'The person was not called and nothing was done: it is not clear what they have to do. Do the steps you can do yourself with action "batch"; if the person really has to do something, say in value what the user has to do and send this again',
};

/** A press whose value names something other than the element; see `PRESS_TAKES_NO_VALUE`. */
const namesAnother = (context: object, input: ComputerInput) => {
  if (input.tool !== "ui_action" || input.args.action !== "press") return false;
  const { elementId, value } = input.args;
  if (!value?.trim()) return false;
  // Its own name says nothing new.
  const name = elementId === undefined ? undefined : shownElement(context, elementId)?.name;
  return name?.trim() !== value.trim();
};

/** Whether this call's input reached the app; absent while nothing was handed to it. */
interface Sent {
  delivered?: "yes" | "unknown";
  spokenSend?: boolean;
  /** The host held it back and the person is being asked whether it may go out. */
  atCard?: true;
}
const HELD_BACK = {
  ok: false,
  code: "cancelled",
  detail: "held_for_person",
  disposition: { delivered: "no", retry: "safe" },
} as const;
/** Earlier presses a run was told of together with the page's message of success. */
const shownTo = new WeakMap<object, Set<string>>();
/** Per run: a text that is in, but not what came after it, until another step has gone out. */
const textIn = new WeakMap<
  object,
  { app: string; text: string; field?: string; failure: ComputerFailure }
>();
/** The answer to a step that would type that text once more. A named other field is another step. */
function typedAlready(
  context: Pick<ComputerRunContext, "computerElements">,
  app: string,
  { text, elementId }: { text?: string; elementId?: string },
) {
  const was = textIn.get(context);
  const field = elementId && context.computerElements?.get(elementId);
  if (!was || was.text !== text || !sameAppId(was.app, app)) return undefined;
  return was.field && field && was.field !== field ? undefined : failureText(was.failure);
}
const SENDS = new Set(["host.computer.uiAction", "host.computer.pointer", "host.computer.keys"]);
const OPENS = new Set(["host.computer.open", "host.computer.bringToFront"]);
/** A space for no element that was seen: it presses a button that has the focus. */
function spaceSomewhere(params: unknown): boolean {
  const { elementId, combo, text, actions } = params as {
    elementId?: string;
    combo?: string[];
    text?: string;
    actions?: unknown[];
  };
  if (actions?.some(spaceSomewhere)) return true;
  if (elementId) return false;
  return !!combo?.some((key) => key.toLowerCase() === "space") || (!!text && !text.trim());
}
const LATE_WORDS = "held_for_words:";
function overtakenBy(words: keyof typeof HELD_FOR_PERSON) {
  return {
    why: HELD_FOR_PERSON[words],
    ...(words === "elsewhere" ? { overtaken: true as const } : {}),
  };
}
/** What the person said just before such a call would have gone out; then it did not. */
function lateWords(answer: { ok: boolean; detail?: string }) {
  return !answer.ok && answer.detail?.startsWith(LATE_WORDS)
    ? (answer.detail.slice(LATE_WORDS.length) as keyof typeof HELD_FOR_PERSON)
    : undefined;
}

async function executeStep(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: Input,
  signal: AbortSignal,
  sent: Sent,
  plan?: PlanHooks,
): Promise<LocalToolResult> {
  noteName(run, input);
  const result = await sendStep(run, prepared, input, signal, sent, plan);
  if (sent.spokenSend && sent.delivered) {
    const advice = sendAdvice[run.context.language];
    plan?.onSend?.(advice);
    return { ...result, text: `${result.text}\n${advice}` };
  }
  if (!result.isError) noteStep(run.context, input);
  // Refused, with nothing sent: a model went on to other steps and then said that it was saved.
  if (!result.isError || sent.delivered || !isSaveShortcut(run.local.deps.platform, input))
    return result;
  return { ...result, text: `${result.text}\n${NOT_SAVED[run.context.language]}` };
}

const FILE_LISTS =
  /^com\.apple\.finder$|^explorer\.exe$|nautilus|nemo|caja|thunar|dolphin|pcmanfm/i;
/** What goes into an app that lists files may be the new name of one: the view after it says which. */
function noteName({ local, context }: ComputerExecutionRun, input: Input) {
  const text =
    input.tool === "keys"
      ? input.args.text
      : input.tool === "ui_action" && input.args.action === "setValue"
        ? input.args.value
        : undefined;
  if (text === undefined || !("app" in input.args) || !input.args.app) return;
  const { app } = input.args;
  const granted = local.computerGrants
    .grantedApps(context.runId)
    .find((item) => sameAppId(item.id, app) || item.name.toLowerCase() === app.toLowerCase());
  if (FILE_LISTS.test(granted?.id ?? app)) noteTyped(context, text);
}

const sendAdvice = {
  zh: "查看窗口，向用户如实说明结果。无法确认是否发出时不要再发。",
  en: "Check the window and tell the person what it shows. If sending is uncertain, do not send again.",
};

const NOT_SAVED = {
  zh: "这个保存快捷键没有发出去，它什么都没有保存。要对用户说已保存，先再保存一次并核对",
  en: "This save shortcut was not sent. It saved nothing. Before you tell the person it is saved, save again and check",
};

async function sendStep(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: Input,
  signal: AbortSignal,
  sent: Sent,
  plan?: PlanHooks,
): Promise<LocalToolResult> {
  const { local, context } = run;
  if (!plan) {
    await otherPlansEnded(context, prepared.call.id);
    signal.throwIfAborted();
  }
  // Steps a lost plan already ran are told before anything else is done, and never done twice.
  const lost = plan ? undefined : takeAbandoned(context);
  if (lost !== undefined) {
    // This call's own steps, if it was read while it was written, were held back: they stay undone.
    streamedPlan(context, prepared.call.id)
      ?.fail()
      .catch(() => {});
    if (input.tool === "ui_action" && input.args.action === "batch")
      return {
        text: `${context.language === "zh" ? "这个计划没有执行：上一个计划中途断了，先看它已经做了什么，再只发还没做的步骤" : "This plan was not run: the previous one broke off. See what it already did, then send only the steps still to do"}\n${lost}`,
        isError: true,
      };
    const told = await executeStep(run, prepared, input, signal, sent);
    return { ...told, text: `${lost}\n\n${told.text}` };
  }
  if (!plan && input.tool === "ui_action" && input.args.action === "batch") {
    // Its first steps may already have run while the model was writing it.
    const streamed = streamedPlan(context, prepared.call.id);
    if (streamed) return streamed.release(input.args);
    return executePlan(run, prepared, input.args, signal, executeComputer, (app, window, whole) =>
      viewAfter(run, app, window, signal, false, whole),
    );
  }
  if (!plan && (input.tool === "pointer" || input.tool === "keys")) {
    const { closing, ...rest } = input.args;
    const { check, ...step } = rest as typeof rest & Partial<PointerArgs>;
    if (closing !== undefined || check !== undefined) {
      const bare = { tool: input.tool, args: step } as Input;
      // A plan acts only in an app somebody looked at; this single step may go without.
      if (!baselineOf(context, step.app)) {
        const done = await executeStep(run, prepared, bare, signal, sent);
        return { ...done, text: `${done.text}\n${UNPROVEN[context.language]}` };
      }
      return executePlan(
        run,
        prepared,
        finishingPlan(bare, closing, check),
        signal,
        executeComputer,
        (app, window, whole) => viewAfter(run, app, window, signal, false, whole),
      );
    }
  }
  const stoppedByUser = () => local.computerGrants.stoppedByUser(context.runId);
  if (stoppedByUser()) return { text: STOPPED_BY_USER, isError: true };
  if (computerProgress(context).stopped)
    return { text: computerStoppedText(context), isError: true };
  const direct = local.computerHost(context);
  if (!direct)
    return {
      text: "这台电脑上不能操作电脑 / Operating the computer is unavailable on this host",
      isError: true,
    };
  const token = local.computerGrants.token(context.runId);
  if (!token)
    return {
      text: "这次运行没有操作电脑授权 / This run has no permission to operate the computer",
      isError: true,
    };
  const guard = computerRetryGuard(context, input.tool, input.args.app);
  if (guard.blocked) {
    return finishComputerProgress(run, input, { text: guard.blocked, isError: true });
  }
  // Waiting for a page is a step of the program, not of the person.
  if (
    !plan &&
    input.tool === "ui_action" &&
    input.args.action === "wait_for_user" &&
    waitsForPage(input.args)
  ) {
    const { app, window } = input.args;
    const waited = await executePlan(
      run,
      prepared,
      { app, ...(window ? { window } : {}), action: "batch", actions: [{ action: "wait" }] },
      signal,
      executeComputer,
      (shown, at, whole) => viewAfter(run, shown, at, signal, false, whole),
    );
    return { ...waited, text: `${NOT_THE_PERSON[context.language]}\n${waited.text}` };
  }
  if (
    input.tool === "ui_action" &&
    input.args.action === "wait_for_user" &&
    !saysWhatToDo(context, input.args)
  )
    return { text: NOTHING_ASKED[context.language], isError: true };
  // A step only the person can do (sign-in, phone, code): wait for it instead of ending the turn.
  if (input.tool === "ui_action" && input.args.action === "wait_for_user")
    return finishComputerProgress(
      run,
      input,
      await waitForUser(run, prepared, input, direct, token, signal),
    );
  if (namesAnother(context, input))
    return finishComputerProgress(run, input, {
      text: PRESS_TAKES_NO_VALUE[context.language],
      isError: true,
    });
  const extensionFirst = await browserAppGuard(local, context, input, signal);
  if (extensionFirst) return { text: extensionFirst, isError: true };
  const check: SpokenCheck = {
    ...(plan?.target ? { target: plan.target } : {}),
    ...(plan?.early ? { early: true } : {}),
  };
  let inApp = false;
  let outwardRefusal: string | undefined;
  if (input.tool === "ui_action" || input.tool === "pointer" || input.tool === "keys") {
    const { app } = input.args;
    // The button of an alert is judged by what the alert says, whatever window the call names.
    // Any other step is judged by the window its element or picture is from: that is where it acts.
    const window = alertOf(run, input) ?? shownIn(context, input) ?? input.args.window;
    const held = local.computerGrants
      .grantedApps(context.runId)
      .find((item) => sameAppId(item.id, app) || item.name.toLowerCase() === app.toLowerCase());
    const typed = input.tool === "keys" && typedAlready(context, held?.id ?? app, input.args);
    if (typed) return { text: typed, isError: true };
    inApp = true;
    const refused = !local.startedByOthers(context)
      ? undefined
      : await askBeforeStep(
          run,
          prepared,
          input,
          held ?? { id: app, name: app },
          async () => {
            const seen = await direct.call(
              "host.computer.uiTree",
              {
                token,
                app,
                ...(window ? { window } : {}),
                settle: { intervalMs: 50, budgetMs: 0 },
              },
              signal,
            );
            return viewOf(seen);
          },
          local.computerGrants.runs.untilStopped(context.runId, signal),
          !!plan,
        ).catch((error: unknown) => {
          if (stoppedByUser()) return STOPPED_BY_USER;
          throw error;
        });
    if (refused) return { text: refused, isError: true };
  }
  // The retry guard's host wrapper, plus the "come help for a moment" card on failures
  // the user can fix (permissions, windows, the retry limit).
  // A runner has a clock of its own.
  const remote = !!context.runWorkplace?.boundary.location?.target.startsWith("runner:");
  const { runs } = local.computerGrants;
  let heldFor: keyof typeof HELD_FOR_PERSON | undefined;
  let otherInFront = false;
  /** This call has reached the host already; what follows is a try of its own. */
  let dispatched = false;
  // Set as each call goes out: after a card the same step is sent again, and the time the person
  // took is not the step's.
  const missedFor = (now: ComputerRun, method: string, params: unknown) => {
    const goesOut = () =>
      SENDS.has(method) &&
      outwardCall(method, params, appIdOf((params as { app: string }).app), (id) =>
        shownElement(context, id),
      );
    return runs.holdForWords(
      now,
      () => (runs.routine(context.runId) ? goesOut() : changesCall(method, params)),
      () => goesOut() || spaceSomewhere(params),
    );
  };
  const timed: typeof direct = {
    async call(method, params, active) {
      // Brought back from the Dock and sent again: they may have asked to wait meanwhile.
      if (SENDS.has(method) && dispatched) {
        const now = runs.map.get(context.runId);
        heldFor = now && (await runs.heard(now, active ?? signal));
        if (!heldFor && now && missedFor(now, method, params)) heldFor = "missed";
        if (heldFor) return HELD_BACK as never;
      }
      // They may have said something while a card or the read gate was open: "no, use Chrome".
      const fixed = SENDS.has(method) ? runs.map.get(context.runId) : undefined;
      // The same for a fixed command that is a key: "no, up" after "scroll down".
      if (fixed?.fixedSince !== undefined) {
        let front:
          | Awaited<ReturnType<typeof direct.call<"host.computer.frontmostApp">>>
          | undefined;
        let asked: number;
        do {
          // Spoken, it means the page they see, and that has to be the app it was meant for.
          front =
            fixed.onlyInFront === undefined
              ? undefined
              : await direct.call("host.computer.frontmostApp", { token }, active);
          // Last of all, also after that lookup: a correction counts more than where it would go.
          asked = performance.now();
          heldFor = await runs.lateWords(fixed, active ?? signal);
          if (heldFor) return HELD_BACK as never;
          // It waited for someone speaking: another app may be in front by now.
        } while (front && performance.now() - asked > FRONT_FRESH_MS);
        if (front && !(front.ok && front.app && sameAppId(front.app.id, fixed.onlyInFront ?? ""))) {
          otherInFront = true;
          return HELD_BACK as never;
        }
      }
      if (input.tool === "open_app" && OPENS.has(method)) {
        const now = runs.map.get(context.runId);
        const words = now && (await runs.lateWords(now, active ?? signal));
        if (words) return { ...HELD_BACK, detail: `${LATE_WORDS}${words}` } as never;
      }
      const action =
        inApp && SENDS.has(method)
          ? (params as { token: string; app: string; window?: string })
          : undefined;
      if (action && check.consumed) {
        outwardRefusal = sendAdvice[context.language];
        return HELD_BACK as never;
      }
      const own = action && asksOwn(run);
      if (action && (check.reference || own)) {
        // A voice addition can arrive during an app grant, handoff or foreground wait.
        const app = action.app;
        const held = local.computerGrants
          .grantedApps(context.runId)
          .find((item) => sameAppId(item.id, app) || item.name.toLowerCase() === app.toLowerCase());
        const window = alertOf(run, input) ?? shownIn(context, input) ?? action.window;
        const view = async () => {
          const seen = await direct.call(
            "host.computer.uiTree",
            {
              token,
              app,
              ...(window ? { window } : {}),
              keepIds: true,
              maxNodes: TREE_NODES_MAX,
              settle: { intervalMs: 50, budgetMs: 0 },
            },
            signal,
          );
          if (!seen.ok && window && messagingApp(held ? outwardId(held) : app)) {
            const exact = seen.windows?.find((item) => item.id === window);
            if (exact) return { window: exact, elements: [], partial: true, cut: true };
          }
          return viewOf(seen);
        };
        const live = runs.untilStopped(context.runId, signal);
        check.picture = async (windowCheck) => {
          try {
            const result = await direct.call(
              "host.computer.userActivity",
              { token: action.token, windowCheck },
              live,
            );
            return result?.ok && "comparison" in result ? result.comparison : "unavailable";
          } catch {
            // Older hosts and runners may reject the extra parameter outright.
            return "unavailable";
          }
        };
        for (;;) {
          const since = performance.now();
          outwardRefusal = await askBeforeStep(
            run,
            prepared,
            input,
            held ?? { id: app, name: app },
            view,
            live,
            !!plan,
            check,
            "own",
          );
          if (check.approved || outwardRefusal) plan?.waited?.(performance.now() - since);
          if (outwardRefusal) {
            sent.spokenSend = true;
            return HELD_BACK as never;
          }
          if (!check.approved) break;
          const now = runs.map.get(context.runId);
          // Never wait for speech to end with an approved view in hand.
          heldFor = now?.paused ? "paused" : now && (await runs.heard(now, active ?? signal));
          if (!heldFor && now && missedFor(now, method, params)) heldFor = "missed";
          if (heldFor || stoppedByUser()) return HELD_BACK as never;
          sent.spokenSend = true;
          if (!check.reference) break;
          // Every delivery attempt, including a retry after a handoff, needs its own match.
          const match = await check.picture({
            app: held?.id ?? app,
            window: check.approved.window.id,
            reference: check.reference,
            mode: "compare",
          });
          if (match === "different") {
            check.approved = undefined;
            continue;
          }
          if (match !== "same") {
            outwardRefusal = PERSON_SENDS;
            return HELD_BACK as never;
          }
          // A correction or stop may have arrived during capture.
          const current = runs.map.get(context.runId);
          heldFor = current && runs.heardNow(current);
          if (!heldFor && current && missedFor(current, method, params)) heldFor = "missed";
          if (heldFor || stoppedByUser() || live.aborted || active?.aborted)
            return HELD_BACK as never;
          break;
        }
      }
      dispatched ||= SENDS.has(method);
      const until = SENDS.has(method) && !remote ? endOf(signal) : undefined;
      const bound =
        action && check.approved
          ? ({ ...params, window: check.approved.window.id } as typeof params)
          : params;
      const result = await direct.call(
        method,
        until === undefined ? bound : ({ ...bound, until } as typeof params),
        active,
      );
      if (action && result && "ok" in result) {
        const delivery = result.ok
          ? "yes"
          : "disposition" in result
            ? result.disposition?.delivered
            : undefined;
        if (check.approved && delivery !== "no") {
          // Only a definite non-delivery may take the foreground or handoff retry path.
          check.consumed = true;
          clearEntry(context, appIdOf(action.app));
        } else if (delivery === "yes" || delivery === "unknown")
          noteEntry(context, appIdOf(action.app), input, plan?.target);
      }
      return result;
    },
  };
  const handoff = handoffCall(run, prepared, input, timed, guard);
  let failed = false;
  const appIdOf = (app: string) =>
    local.computerGrants
      .grantedApps(context.runId)
      .find((item) => sameAppId(item.id, app) || item.name.toLowerCase() === app.toLowerCase())
      ?.id ?? app;
  let refusal: string | undefined;
  /** A sheet that was open already took the keys: they saved nothing of the document. */
  let toSheet = false;
  const inner = plan ? plan.watch(handoff.host) : handoff.host;
  const host: HostCall<typeof HostComputerMethods> = {
    async call(method, params, active) {
      const before = sent.delivered;
      dispatched = false;
      // Asked again here: cards, waits for the foreground and reads lie between the gate and this.
      const now = SENDS.has(method) || OPENS.has(method) ? runs.map.get(context.runId) : undefined;
      heldFor = now && (await runs.heard(now, active ?? signal));
      if (!heldFor && now && missedFor(now, method, params)) heldFor = "missed";
      if (heldFor) {
        // The step the foreground was taken for ends here, so its time runs as after any other.
        if (params && "delivery" in params && params.delivery === "foreground")
          runs.lock.renew(context.runId);
        return (
          heldFor === "missed" ? { ...HELD_BACK, detail: "held_for_unread_words" } : HELD_BACK
        ) as never;
      }
      if (SENDS.has(method)) sent.delivered = "unknown";
      const result = await inner.call(method, params, active);
      if (SENDS.has(method) && result && "ok" in result) {
        const outcome =
          result.ok || !("disposition" in result) ? undefined : result.disposition?.delivered;
        if (result.ok || outcome === "yes") sent.delivered = "yes";
        else if (outcome === "no") sent.delivered = before;
        if (!result.ok && ("sentBefore" in result || "heldField" in result)) sent.atCard = true;
      }
      if (SENDS.has(method) && sent.delivered !== before) textIn.delete(context);
      if (method === "host.computer.keys" && result && "ok" in result && !result.ok) {
        const { app, text, elementId } = params as {
          app: string;
          text?: string;
          elementId?: string;
        };
        const failure = result as ComputerFailure;
        const field = elementId && context.computerElements?.get(elementId);
        if (text !== undefined && /^text_(?:in_key_|still_arriving)/.test(failure.detail ?? ""))
          textIn.set(context, { app: appIdOf(app), text, ...(field ? { field } : {}), failure });
      }
      if (method === "host.computer.keys")
        toSheet = !!result && "toSheet" in result && result.toSheet === true;
      if (SENDS.has(method))
        refusal =
          result && "ok" in result && !result.ok
            ? String(("detail" in result && result.detail) || "")
            : undefined;
      failed =
        !!result &&
        "ok" in result &&
        !result.ok &&
        "code" in result &&
        result.code !== "needs_foreground" &&
        result.code !== "cancelled";
      return result;
    },
  };
  const acts = input.tool === "ui_action" || input.tool === "pointer" || input.tool === "keys";
  const step = plan ? undefined : repeatable(context, input);
  // Looked at once more first: the person may have changed something since.
  if (
    acts &&
    wasIdle(context, step) &&
    step !== undefined &&
    (await stillIdle({ context, host: direct, token, app: input.args.app, signal }))
  ) {
    if (stoppedByUser()) return { text: STOPPED_BY_USER, isError: true };
    noteIdle(context, step);
    const text = sameStepText(context, input);
    return finishComputerProgress(run, input, { text, isError: true }, true);
  }
  const pressed =
    input.tool === "ui_action" && input.args.action === "press" && input.args.elementId
      ? {
          app: input.args.app,
          id: input.args.elementId,
          what: context.computerElements?.get(input.args.elementId) ?? "",
          // The number its tree gave first: a step may name the same window by its title.
          window: shownIn(context, input) ?? input.args.window,
        }
      : undefined;
  const alert = alertOf(run, input);
  /** The window that shows what the step did; without one, the window looked at last. */
  const showsIn =
    input.tool === "ui_action" || input.tool === "pointer" || input.tool === "keys"
      ? (input.args.window ??
        (alert ? undefined : actsElsewhere(context, input.args.app, shownIn(context, input))))
      : undefined;
  const lookNow = async () =>
    pressed && (await viewAfter(run, pressed.app, showsIn, signal))
      ? viewLines(context, pressed.app)
      : undefined;
  if (pressed) {
    const held = await holdRepeat(context, pressed, lookNow, signal, stoppedByUser);
    if (held === "halted") return { text: STOPPED_BY_USER, isError: true };
    if (held === "changed")
      return {
        text: `${
          context.language === "zh"
            ? "没有再按一次：上一次按下已经起作用，窗口刚刚变了（应用反应慢）。按现在的界面继续 / "
            : ""
        }Not pressed again: the earlier press took effect, the window has just changed (the app is slow). Go on from how it looks now; call ui_tree if you need it`,
        isError: true,
      };
  }
  const beforePress = pressed ? viewLines(context, pressed.app) : undefined;
  const pressedAt = performance.now();
  let result = await handoff.finish(
    await executeWith(
      run,
      prepared,
      input,
      signal,
      host,
      token,
      plan ? (row) => handoff.record(plan.label(row)) : handoff.record,
      plan?.repeated,
    ),
  );
  signal.throwIfAborted();
  // The revoke cancelled this call mid-way; its "cancelled" / "skipped" result would read as a
  // failure to retry, and it is no lack of progress either.
  if (stoppedByUser()) return { text: STOPPED_BY_USER, isError: true };
  if (outwardRefusal) return { text: outwardRefusal, isError: true };
  if (otherInFront)
    return {
      text: "另一个应用在最前面，所以没有按键 / another app is in front, so no key was sent",
      isError: true,
      details: { nothingSent: true, leftToModel: true },
    };
  if (heldFor)
    return {
      text: HELD_FOR_PERSON[heldFor],
      isError: true,
      ...(runs.map.get(context.runId)?.fixedSince !== undefined
        ? {
            details: { nothingSent: true, ...(heldFor === "elsewhere" ? { overtaken: true } : {}) },
          }
        : {}),
    };
  // The name of an entry in a list is no value: a plan selects it, opens the field for the name,
  // types there and reads the list again.
  if (
    !plan &&
    result.isError &&
    input.tool === "ui_action" &&
    input.args.action === "setValue" &&
    input.args.elementId !== undefined &&
    ((NOT_SETTABLE.test(refusal ?? "") && !keptItsValue(run, input.args.elementId, refusal)) ||
      TAKES_KEYS.test(refusal ?? "")) &&
    baselineOf(context, input.args.app)?.kind === "tree"
  ) {
    const { app, window, elementId, value } = input.args;
    return executePlan(
      run,
      prepared,
      {
        app,
        ...(window ? { window } : {}),
        action: "batch",
        actions: [{ action: "setValue", elementId, value }],
      },
      signal,
      executeComputer,
      (shown, at, whole) => viewAfter(run, shown, at, signal, false, whole),
    );
  }
  // The field emptied itself: what it made of the text can be shown beside it.
  if (
    !plan &&
    result.isError &&
    input.tool === "ui_action" &&
    /^field_empty_again\b/.test(refusal ?? "")
  ) {
    const view = await viewAfter(run, input.args.app, showsIn, signal);
    if (view && !stoppedByUser())
      result = {
        ...result,
        text: `${result.text}\n${view.text}`,
        ...(view.images ? { images: [...(result.images ?? []), ...view.images] } : {}),
      };
  }
  if (!result.isError && (input.tool === "ui_tree" || input.tool === "screenshot")) {
    if (input.args.app) noteLook(context, input.args.app, true);
  }
  // A step that went through answers with what it did to the window, so the model's next turn
  // starts from the new state instead of a screenshot / ui_tree round trip.
  // Also for each step of a plan: what the model looked at before is out of date afterwards.
  if (input.tool === "ui_action" || input.tool === "pointer" || input.tool === "keys")
    noteLook(context, input.args.app, false);
  if (
    !plan &&
    !result.isError &&
    (input.tool === "ui_action" || input.tool === "pointer" || input.tool === "keys")
  ) {
    const entry =
      input.tool === "ui_action" &&
      input.args.action === "select" &&
      isEntry(context.computerElements?.get(input.args.elementId ?? ""))
        ? input.args.elementId
        : undefined;
    const savedByKeys = savesByKeys(local.deps.platform, appIdOf(input.args.app), input);
    const view = await viewAfter(
      run,
      input.args.app,
      // Pressed in an alert, which is closed by now: what shows the effect is the window behind it.
      alert && input.args.window === alert ? undefined : showsIn,
      signal,
      input.tool === "ui_action" &&
        input.args.action === "press" &&
        /^(?:AXLink|Hyperlink|link)\b/.test(
          context.computerElements?.get(input.args.elementId ?? "") ?? "",
        ),
      {
        scrolled:
          (input.tool === "pointer" && input.args.kind === "scroll") ||
          (input.tool === "keys" && scrollKeys(input.args.combo)),
        opener:
          input.tool === "keys"
            ? opensPanel(input.args.combo)
            : input.tool === "pointer"
              ? /click/i.test(input.args.kind)
              : /^(?:press|menu)$/.test(input.args.action),
        // It can open a window that asks for a name; this one shows nothing of it.
        ...(savedByKeys ? { follow: true } : {}),
        ...(pressed ? { pressed: pressed.id } : {}),
        ...(entry ? { chosen: entry } : {}),
        ...(input.tool === "pointer" && input.args.kind === "drag"
          ? {
              dragged: {
                screenshotId: input.args.screenshotId,
                x: input.args.x,
                y: input.args.y,
                ...(input.args.to ? { to: input.args.to } : {}),
              },
            }
          : {}),
      },
    );
    // Shown in another window than the one looked at last: how that one looked before the press is
    // not known, so the press counts as one without a visible effect.
    const unknownBefore = showsIn !== undefined && input.args.window === undefined;
    const after = pressed && view ? viewLines(context, pressed.app) : undefined;
    if (pressed)
      notePress(
        context,
        { ...pressed, at: pressedAt },
        unknownBefore ? after : beforePress,
        unknownBefore ? after : viewLines(context, pressed.app),
      );
    if (step !== undefined && view?.idle && (entry !== undefined || onlySelected(result)))
      noteIdle(context, step);
    const saveSent = view?.read && !toSheet && savedByKeys && quietAfterSave(view.read);
    if (view && !stoppedByUser())
      result = {
        ...result,
        text: `${view.dialogs?.length ? MAYBE_DONE[context.language] : ""}${withView(result.text, context.language === "zh", saysSettled(view.text))}${saveSent ? `\n${saveSentText(local.deps.platform, context.language)}` : ""}${view.selected ? `\n${local.deps.redactor.redact(view.selected)}` : ""}\n${view.text}`,
        ...(view.images ? { images: [...(result.images ?? []), ...view.images] } : {}),
      };
  }
  if (!result.isError && input.tool !== "ui_tree" && input.tool !== "screenshot")
    noteFirstAction(run, input.tool, plan?.early === true);
  return finishComputerProgress(run, input, result, failed);
}

/** The press selected the entry and did nothing else, as the host saw it. */
const onlySelected = (result: LocalToolResult) =>
  [selectedOnlyText(true), selectedOnlyText(false)].some(({ zh, en }) =>
    [zh, en].some((said) => result.text.includes(said)),
  );

/** Before "Done", which is only about what was sent. */
const MAYBE_DONE = {
  zh: "已发出，但随后出现了提示或对话框，还不能算完成。",
  en: "Sent, but a message or dialog came up after it, so it does not count as done yet. ",
} as const;

const UNPROVEN = {
  zh: "closing 和 check 没有用上（这个应用还没读过）：看上面的结果，由你如实回答",
  en: "closing and check were not used (this app was not read yet): look at the result above and answer truthfully yourself",
} as const;

/** One press or click that should finish the task, as the plan that can prove it did. */
function finishingPlan(
  step: Input,
  closing: string | undefined,
  check: PointerArgs["check"],
): PlanArgs {
  const { app, window } = step.args as { app: string; window?: string };
  const actions: PlanArgs["actions"] = [];
  if (step.tool === "keys") {
    const { elementId, text, combo, repeat } = step.args;
    actions.push({
      action: "keys",
      ...(elementId !== undefined ? { elementId } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(combo ? { combo } : {}),
      ...(repeat !== undefined ? { repeat } : {}),
    });
  } else if (step.tool === "pointer")
    actions.push({ action: step.args.kind === "drag" ? "drag" : "press", pointer: step.args });
  if (check) actions.push({ action: "check", ...check });
  return {
    app,
    ...(window !== undefined ? { window } : {}),
    action: "batch",
    actions,
    ...(closing !== undefined ? { closing } : {}),
  };
}

const acted = new WeakSet<object>();
/**
 * How long the person waited for the first thing to happen on screen, once per run. One log line
 * with numbers only.
 */
function noteFirstAction(run: ComputerExecutionRun, tool: string, early: boolean) {
  const { local, context } = run;
  if (acted.has(context)) return;
  acted.add(context);
  try {
    const asked = new RunsRepo(local.deps.db).get(context.runId)?.userMessageId;
    const at = asked ? new MessagesRepo(local.deps.db).get(asked)?.createdAt : undefined;
    if (!at) return;
    local.deps.logger.info(
      JSON.stringify({
        module: "computer",
        event: "first_action",
        audit: true,
        botId: context.botId,
        runId: context.runId,
        tool,
        // Before the model had finished writing the plan.
        early,
        ms: Date.now() - Date.parse(at),
      }),
    );
  } catch {
    // A number for the benchmark; never a reason for a step to fail.
  }
}

/** Starts a plan the model is still writing (`plan-stream-run.ts`). */
export function streamPlan(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  head: { app: string; window?: string },
) {
  const { context, local } = run;
  return openPlanStream(
    context,
    prepared.call.id,
    head,
    (source, args) =>
      executePlan(
        run,
        prepared,
        args,
        context.signal,
        executeComputer,
        (app, window, whole) => viewAfter(run, app, window, context.signal, false, whole),
        source,
      ),
    (app) =>
      local.computerGrants.appChoices.boundId(context, app) ??
      local.computerGrants
        .grantedApps(context.runId)
        .find((item) => sameAppId(item.id, app) || item.name.toLowerCase() === app.toLowerCase())
        ?.id ??
      app,
  );
}

/** What the person wrote for this run. */
function requestOf({ local, context }: ComputerExecutionRun) {
  const { db } = local.deps;
  const id = new RunsRepo(db).get(context.runId)?.userMessageId;
  const said = id ? new MessagesRepo(db).get(id)?.content : undefined;
  return typeof said === "string" ? said : "";
}
/** The tree that goes with a picture is not worth more waiting than this once the picture is there. */
const PICTURE_TREE_MS = 300;
/** What the system said about the app in front counts for this long. */
const FRONT_FRESH_MS = 50;

/** The window after a step or a plan, read straight from the host: a failed look is no failed step. */
/** The window in which the model saw what this step is for. */
function shownIn(context: object, input: ComputerInput) {
  if (input.tool === "pointer") return pictureOf(context, input.args.screenshotId)?.windowId;
  const id = input.tool === "keys" || input.tool === "ui_action" ? input.args.elementId : undefined;
  return id === undefined ? undefined : shownElement(context, id)?.seenIn;
}

/**
 * The value was written and reads back as before. Only the name of an entry in a list on the Mac is
 * worth the plan, which writes it once more first: elsewhere that could enter the text twice, and a
 * box one chooses from had its entries tried and would open again.
 */
function keptItsValue(
  { local, context }: ComputerExecutionRun,
  id: string,
  refusal: string | undefined,
) {
  if (!/^value_not_changed\b/.test(refusal ?? "")) return false;
  const shown = shownElement(context, id);
  return local.deps.platform !== "darwin" || shown?.web === true || shown?.role === "ComboBox";
}

/** The window of the alert whose button this step presses by its id. */
const alertOf = ({ context }: ComputerExecutionRun, input: ComputerInput) =>
  input.tool === "ui_action" && input.args.action === "press" && input.args.elementId !== undefined
    ? shownElement(context, input.args.elementId)?.window
    : undefined;

async function viewAfter(
  run: ComputerExecutionRun,
  app: string,
  window: string | undefined,
  signal: AbortSignal,
  opensPage = false,
  whole: Pick<
    Parameters<typeof observeAfter>[0],
    | "nodes"
    | "have"
    | "scrolled"
    | "pressed"
    | "dragged"
    | "sheetNamed"
    | "expected"
    | "opener"
    | "follow"
    | "chosen"
  > = {},
) {
  const { local, context } = run;
  const host = local.computerHost(context);
  const token = local.computerGrants.token(context.runId);
  if (!host || !token) return undefined;
  context.computerElements ??= new Map();
  return observeAfter({
    context,
    host,
    token,
    app,
    window,
    signal,
    zh: context.language === "zh",
    opensPage,
    request: requestOf(run),
    ...whole,
    elements: context.computerElements,
    screenshot: {
      maxEdge: SCREENSHOT_EDGE,
      maxBytes: SCREENSHOT_BYTES,
      keep: (id, image) => keepShot(context, id, image),
    },
  });
}

/** After a buy, send or submit button: what to do when the page shows nothing. */
const ONCE_ZH =
  "这一下只发出过一次，算数，之后在这个页面上不会再按第二次；但没有任何迹象表明页面收到了它，所以不能说已经提交或送达。看界面：有成功或报错提示就照实说；什么都没显示就用 ui_tree 再看一次（不要用 wait_for_user 等页面），还是没有，就如实告诉用户「按过一次，页面没有显示确认」，请用户决定怎么办。不要悄悄再按，也不要说已经成功 / This press was sent once and counts, and this button will not be pressed a second time on this page; but nothing shows that the page took it, so do not call it submitted or delivered. Look at the window: if it shows a success or an error, say so; if it shows nothing, look once more with ui_tree (never wait_for_user for a page), and if there is still nothing tell the person exactly that: it was pressed once and the page shows no confirmation, and ask them what to do. Never repeat it silently and never claim that it worked";
const ONCE_EN =
  "This press was sent once and counts, and this button will not be pressed a second time on this page; but nothing shows that the page took it, so do not call it submitted or delivered. Look at the window: if it shows a success or an error, say so; if it shows nothing, look once more with ui_tree (never wait_for_user for a page), and if there is still nothing tell the person exactly that: it was pressed once and the page shows no confirmation, and ask them what to do. Never repeat it silently and never claim that it worked";
/** The same when the driver saw the press take effect: only then may it be called delivered. */
const ONCE_CONFIRMED_ZH =
  "这一下已经送达应用，算数，之后在这个页面上不会再按第二次。结果以界面为准：有成功或报错提示就照实说；什么都没显示就用 ui_tree 再看一次（不要用 wait_for_user 等页面），还是没有，就告诉用户「已经按下，页面没有显示结果」 / This press was delivered to the app and counts; this button will not be pressed a second time on this page. Go by the window for the result: if it shows a success or an error, say so; if it shows nothing, look once more with ui_tree (never wait_for_user for a page), and if there is still nothing tell the person that it was pressed and the page shows no result";
const ONCE_CONFIRMED_EN =
  "This press was delivered to the app and counts; this button will not be pressed a second time on this page. Go by the window for the result: if it shows a success or an error, say so; if it shows nothing, look once more with ui_tree (never wait_for_user for a page), and if there is still nothing tell the person that it was pressed and the page shows no result";
/** After the person let a button go out again: how often it has, so nobody is told "once". */
const PRESSED_AGAIN = "The person agreed, and this button was pressed again";
const repeatedText = (times: number, unsure: boolean, zh: boolean) => {
  const en = `${PRESSED_AGAIN}: together with the work on their earlier messages that is press number ${times} for the same submission${unsure ? ", though it is not certain that every one of them reached the app" : ""}. It may have been submitted more than once. Look at the window for the result; a message of success there can still be from the earlier press. In your answer tell the person that it was pressed ${times} times, the last time after their yes, and may have been submitted twice; never say it was pressed only once. Do not press it again`;
  return zh
    ? `用户同意后，这个按钮又按了一次：算上处理前面消息时按的，同一次提交一共按了 ${times} 次${unsure ? "，但不能确定每一次都送达了应用" : ""}，内容可能重复提交了。结果以界面为准，不过界面上的成功提示也可能是之前那一次留下的。回答里要照实告诉用户：一共按了 ${times} 次，最后一次是他们同意之后按的，可能重复提交了；不要说只按过一次。不要再按 / ${en}`
    : en;
};
const MAY_SUBMIT_ZH =
  "回车可能已经提交了这个表单：先看界面，不要再按提交按钮 / Return may have submitted this form: look at the window first, do not press its button as well";
const MAY_SUBMIT_EN =
  "Return may have submitted this form: look at the window first, do not press its button as well";
const TO_SHEET_EN =
  "A sheet (a save panel, for example) is open over this window and took the keys; nothing went into the document behind it";
const TO_SHEET_ZH = `这个窗口上开着一个附着的面板（例如保存面板），按键进了面板，没有进后面的文档 / ${TO_SHEET_EN}`;
const NOOP_ZH =
  "已发出，但很可能没有效果；以操作后的界面为准，不要直接重复。确认没有生效后，可以截图并在同一位置用 pointer 加 foreground:true 请求一次前台点击 / Sent, but it probably had no effect; go by the view after it and do not simply repeat it. Once you have checked that nothing happened, you may take a screenshot and ask for one foreground click there with pointer foreground:true";
const NOOP_EN =
  "Sent, but it probably had no effect; go by the view after it and do not simply repeat it. Once you have checked that nothing happened, you may take a screenshot and ask for one foreground click there with pointer foreground:true";

// A page can rearrange its items while one is dragged over them and only keeps that once it is
// dropped, so the order alone looks right before anything was done.
const DRAG_ZH = (delivery: "background" | "foreground") =>
  `拖动已发出（${delivery === "background" ? "后台" : "前台"}），是否放下还没有确认。有的页面在拖动途中就改变排列，放下之后才算数，所以只看顺序或位置对不对不够：看之后的界面，按看到的如实告诉用户。拖的那一项看起来和其他项不一样，不等于没放下：很多应用放好之后仍然让它保持选中或高亮，这时不要再拖，再拖一次可能又移动别的东西。说不清它为什么不一样，就告诉用户位置对了、但没能确认已放下。只有它明显还浮在原位之外，才再拖一次，并且要在接收它的区域之内松手（比如列表里面，不要在第一项上方的空白处）`;
const DRAG_EN = (delivery: "background" | "foreground") =>
  `Drag sent (${delivery}); the drop is not confirmed. Some pages rearrange things while you drag and keep it only once the item is dropped, so the right order or place is not enough: go by the view after it and tell the person truthfully what it shows. A dragged item that looks different is no proof that it was not dropped: many apps keep it selected or highlighted after a good drop, and then do not drag again, a second drag can move something else. If you cannot tell why it looks different, say that it is in the right place but the drop could not be confirmed. Drag once more only if the item is clearly still floating off its place, and then let go inside the area that takes it (within the list, not in the blank space above its first item)`;

/**
 * A pointer step is reported as sent, not done: a page can ignore a background click that the OS
 * calls delivered. The view after the step is the evidence.
 */
/** The fewest nodes a read asks for; what the model is shown stays bounded (`boundedTree`). */
const NODES_LEAST = 400;
const NODES_FLOOR = process.env.PIBOT_COMPUTER_NODES_FLOOR !== "0";

const boxesUnreadNote = (
  local: ComputerExecutionRun["local"],
  names: readonly string[] | undefined,
  zh: boolean,
) => {
  if (!names) return "";
  const said = boxesUnreadText(names.map((name) => local.deps.redactor.redact(name)));
  return `\n${zh ? `${said.zh} / ${said.en}` : said.en}`;
};

function pointerSent(
  kind: string,
  delivery: "background" | "foreground",
  suspectedNoop: boolean,
  zh: boolean,
) {
  const click = /click$/i.test(kind);
  if (suspectedNoop) return zh ? NOOP_ZH : NOOP_EN;
  if (kind === "drag") return zh ? DRAG_ZH(delivery) : DRAG_EN(delivery);
  if (zh)
    return `已发出${click ? "点击" : ""}（${delivery === "background" ? "后台" : "前台"}），是否生效以操作后的界面为准${click ? `；没有变化时不要直接重复点${delivery === "background" ? "，先另外读一次树或截图（附带的这张不算），确认没有发生再继续" : ""}` : ""}`;
  return `${click ? "Click sent" : "Sent"} (${delivery}); the view after it shows whether it worked${click ? `. If nothing changed, do not simply click again${delivery === "background" ? "; first read the tree or take a screenshot of its own (the attached one does not count) to be sure that nothing happened" : ""}` : ""}`;
}

/** Keys say nothing about what they did: "Done" was believed of an escape that closed nothing. */
const keysUnseen = (delivery: string, zh: boolean) =>
  zh
    ? `已发送（${delivery === "background" ? "后台" : "前台"}），没有看到效果，请用 ui_tree 核对`
    : `Sent (${delivery}), effect not seen; check it with ui_tree`;
const KEYS_UNSEEN =
  /^(?:(已发送（(?:后台|前台)）)，没有看到效果，请用 ui_tree 核对|(Sent \((?:background|foreground)\)), effect not seen; check it with ui_tree)/;

const UNVERIFIED_ZH =
  "已执行，但无法确认效果，可重读界面树核对 / Sent; the effect could not be confirmed, read the tree to check";
const UNVERIFIED_EN = "Sent; the effect could not be confirmed. Read the tree to check.";

/**
 * The step's own line once the view after it is attached. "Read the tree to check" then sent the
 * model straight back to ui_tree for what the view already showed, and a press with no visible
 * effect was pressed again: B6 pressed a "Buy" button, saw nothing change, and spent ten turns
 * on more presses, screenshots and clicks on the same button.
 */
function withView(text: string, zh: boolean, settled: boolean) {
  // A menu command's own line asks for the same check (X2 saved through File > Save, then went
  // looking for the saved file on disk to confirm it).
  const menu =
    /^(?:已(?:在后台|在前台)按下菜单项，请用 ui_tree 核对效果|Pressed the menu item \((?:background|foreground)\); check the effect with ui_tree)/.exec(
      text,
    );
  if (menu)
    return `${
      zh
        ? "已按下菜单项；操作后的界面见下面，不必再读树或到磁盘上找文件核对"
        : "Pressed the menu item; the view after it is below, no need to read the tree again or look for files on disk to check"
    }${text.slice(menu[0].length)}`;
  const keys = KEYS_UNSEEN.exec(text);
  if (keys)
    return `${keys[1] ?? keys[2]}${
      zh
        ? "；有没有生效以下面的界面为准，不必再读树；没有变化就不要当作已经生效"
        : "; the view after it is below and shows whether it worked, no need to read the tree again. If nothing changed, do not take it as done"
    }${text.slice(keys[0].length)}`;
  const line = zh ? UNVERIFIED_ZH : UNVERIFIED_EN;
  if (!text.startsWith(line)) return text;
  // The window did change: nothing to wait for, and no second look to ask for.
  if (settled) return `${zh ? "已执行" : "Sent"}${text.slice(line.length)}`;
  return `${
    zh
      ? "已执行；操作后的界面见下面，不必再读树。界面还没变化时，可能是应用反应慢，也可能已经生效只是没显示：不要再按一次；要再看就用 ui_tree（不要用 wait_for_user 等页面），并如实告诉用户看到了什么、没看到什么 / Sent; the view after it is below, no need to read the tree again. If nothing changed yet, the app may be slow or the press may have taken effect without showing it: do not press it again; to look once more use ui_tree (never wait_for_user for a page), and tell the user what was and was not visible"
      : "Sent; the view after it is below, no need to read the tree again. If nothing changed yet, the app may be slow or the press may have taken effect without showing it: do not press it again; to look once more use ui_tree (never wait_for_user for a page), and tell the user what was and was not visible"
  }${text.slice(line.length)}`;
}

async function executeWith(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: Input,
  signal: AbortSignal,
  host: HostCall<typeof HostComputerMethods>,
  token: string,
  record: (step: StepInput) => Promise<unknown>,
  repeated?: PlanHooks["repeated"],
): Promise<LocalToolResult> {
  const { local, context } = run;
  const zh = context.language === "zh";
  /** Set once a button went out again, or may have, after the person's yes. */
  let sentAgain: string | undefined;
  context.computerElements ??= new Map();
  const elements = context.computerElements;
  const appOf = (id: string | undefined): ComputerApp => {
    if (!id) return { id: DISPLAY_APP_ID, name: zh ? "屏幕" : "Screen" };
    // Use the display name the user saw on the grant card rather than a raw package/bundle ID.
    const held = local.computerGrants
      .grantedApps(context.runId)
      .find((item) => sameAppId(item.id, id) || item.name.toLowerCase() === id.toLowerCase());
    return held ?? { id, name: id };
  };
  const step = (
    app: ComputerApp,
    method: "ui" | "coordinates" | "keys",
    target: string,
    result: "done" | "error" | "denied" | "skipped",
    stage: "background" | "foreground" = "background",
    image?: ImageContent,
    action?: ComputerStepAction,
    reason?: ComputerStepReason,
  ) =>
    record({
      toolCallId: prepared.call.id,
      app,
      method,
      stage,
      target,
      result,
      ...(image ? { image } : {}),
      ...(action ? { action } : {}),
      ...(reason ? { reason } : {}),
    });
  const refused = async (
    failure: ComputerFailure,
    app: ComputerApp,
    method: "ui" | "coordinates" | "keys",
    target: string,
    action?: ComputerStepAction,
    stage: "background" | "foreground" = "background",
  ): Promise<LocalToolResult> => {
    await step(
      app,
      method,
      target,
      ["app_not_granted", "app_blocked", "coordinates_not_allowed", "secure_field"].includes(
        failure.code,
      )
        ? "denied"
        : "error",
      stage,
      undefined,
      action,
      failureReason(failure),
    );
    const plain =
      failure.detail?.startsWith("target_app_not_frontmost") && app.name
        ? `${app.name}没能切到最前面，这一步没有发出去（不是用户打断，操作授权仍有效）。可以再试一次，或请用户把${app.name}点到最前面后再继续 / ${app.name} could not be brought to the front, so this step was not sent (not interrupted by the user; your computer grant is still active). Try again or ask the user to bring ${app.name} to the front (${failure.code}: ${failure.detail})`
        : failure.code === "app_blocked" && !failure.detail
          ? `${blockedText(local.deps.db, [app.id])} (${failure.code})`
          : undefined;
    return {
      text: `${sentAgain ? `${sentAgain}\n` : ""}${failure.disposition?.delivered === "no" && !failure.completed ? `${nothingSent(method, zh)}\n` : ""}${plain ?? failureText(failure)}${
        failure.completed !== undefined
          ? `\n${zh ? "已完成" : "Completed"}: ${failure.completed}; ${zh ? "不要重放整批；核对后只提交尚未执行的动作" : "Do not replay the batch; verify before submitting only the remaining actions"}`
          : ""
      }`,
      isError: true,
    };
  };
  /**
   * Sends a step; when it would press once more what already went out for an earlier message, the
   * person is asked, once, and only their yes sends it. The yes also covers the same step's
   * foreground form, never another press.
   */
  const asking = <R extends { ok: true } | ComputerFailure>(app: ComputerApp) => {
    let again: string | undefined;
    let before: ComputerFailure["sentBefore"];
    const noted = (result: R) => {
      const delivered = result.ok ? "yes" : (result.disposition?.delivered ?? "no");
      if (before && delivered !== "no") {
        // Return in a field may have pressed the button; nobody saw it.
        const unsure = !!before.unsure || delivered !== "yes" || "maySubmit" in result;
        sentAgain = repeatedText((before.times ?? 1) + 1, unsure, zh);
        repeated?.(sentAgain);
      }
      return result;
    };
    return async (send: (guard: { again?: string }) => Promise<R>): Promise<R> => {
      const result = await send(again ? { again } : {});
      if (before) return noted(result);
      if (result.ok || !result.sentBefore?.id) return result;
      const { id, name, shown } = result.sentBefore;
      // The page says the first press worked: the model hears that before the person is asked.
      if (shown) {
        const told = shownTo.get(context) ?? new Set();
        shownTo.set(context, told);
        if (!told.has(id)) {
          told.add(id);
          return { ...result, detail: "earlier_press_shown" };
        }
      }
      before = result.sentBefore;
      const maybe =
        result.detail === "maybe_sent_earlier_by_return"
          ? "return"
          : result.detail === "maybe_pressed_earlier_by_click"
            ? "click"
            : undefined;
      const answer = await confirmRepeatPress(
        run,
        prepared,
        { app, name, maybe },
        local.computerGrants.runs.untilStopped(context.runId, signal),
      );
      if (answer !== "allowed") return { ...result, detail: `repeat_press_${answer}` };
      again = id;
      return noted(await send({ again }));
    };
  };
  /** Pointer / keys / menus: background first, then the user-confirmed foreground. */
  const deliver = async <
    K extends "host.computer.pointer" | "host.computer.keys" | "host.computer.uiAction",
  >(
    send: (delivery: ComputerDelivery, windowOverride?: string) => Promise<Outcome<K>>,
    app: ComputerApp,
    method: "ui" | "coordinates" | "keys",
    target: string,
    description = target,
    image?: ImageContent,
    done?: (delivery: "background" | "foreground") => string,
    activate?: { window?: string; screenshotId?: string; field?: boolean },
  ): Promise<LocalToolResult> => {
    let result = await send("auto");
    let attemptedForeground = false;
    // A step that is partly in, its text before a refused key, is never sent whole once more.
    if (
      !result.ok &&
      result.code === "needs_foreground" &&
      (result.disposition?.delivered ?? "no") === "no"
    ) {
      const comboLost = !!result.detail?.startsWith(COMBO_LOST);
      const caretUnknown = !!result.detail?.startsWith(CARET_UNKNOWN);
      const otherwise = comboLost ? `\n${COMBO_OTHERWISE}` : "";
      if (context.runWorkplace?.boundary.location?.target.startsWith("runner:")) {
        await step(app, method, target, "error", "background", image);
        return {
          text: `执行端暂不支持需要切到前台的操作，请使用后台操作或请用户手动处理 / Runner foreground operations are unsupported; use background actions or ask the user to act manually (runner_foreground_unsupported)${otherwise}`,
          isError: true,
        };
      }
      // Before the person is asked for the foreground, a menu item or button gets its chance, once
      // for each combination. Where nobody has to be asked, the step goes on at once.
      if (comboLost && !local.computerGrants.runs.mayForeground(context, app.id)) {
        const told = `${app.id.toLowerCase()}\u0000${activate?.window ?? ""}\u0000${target}`;
        context.computerCombosTold ??= new Set();
        if (!context.computerCombosTold.has(told)) {
          context.computerCombosTold.add(told);
          return refused(result, app, method, target, undefined, "background");
        }
      }
      const answer = await local.computerGrants.foreground(
        context,
        { app: app.id, description },
        signal,
      );
      if (answer === "skip" || answer === "timeout") {
        await step(app, method, target, "skipped", "foreground", image);
        return {
          text: `${
            answer === "timeout"
              ? "前台确认超时，这一步没有执行（不是用户打断，操作授权仍有效）。请告诉用户这一步需要前台确认，或换个办法 / Foreground confirmation timed out; this step was not run (not interrupted by the user; your computer grant is still active). Let the user know this step needed foreground confirmation, or try another way"
              : "用户跳过了这个前台步骤，请换个办法或告诉用户需要手动做什么 / The user skipped this foreground step; try another way or tell the user what to do by hand"
          }${otherwise}`,
          isError: true,
        };
      }
      attemptedForeground = true;
      // After clicking Allow in Pi Bot, Pi Bot holds the foreground; explicitly bring the target
      // window to the front before sending foreground input so assertFrontmost succeeds.
      let brought = await host.call(
        "host.computer.bringToFront",
        {
          token,
          app: app.id,
          reason: "foreground_step",
          // Menus and element actions need the window kept in front; pointer and keys steps can
          // borrow the foreground for the step alone and give it back.
          // Keys for a named field go through the driver on Windows, which does not borrow: after
          // the person had said yes they were refused, since the window was still behind.
          // Where the caret matters, the window has to stay in front until the text is in.
          ...(method === "ui" ||
          caretUnknown ||
          (activate?.field && local.deps.platform === "win32")
            ? {}
            : { borrow: true }),
          ...(activate?.window ? { window: activate.window } : {}),
          ...(activate?.screenshotId ? { screenshotId: activate.screenshotId } : {}),
        },
        signal,
      );
      const asked = `foreground_visibility\u0000${app.id.toLowerCase()}`;
      if (
        !brought.ok &&
        windowVisibilityReason(brought.detail) === "window_on_other_space" &&
        !context.computerHandoffDeclined?.has(asked)
      ) {
        // Nothing was activated: the person is asked about the other desktop first, once per run.
        context.computerHandoffDeclined ??= new Set();
        context.computerHandoffDeclined.add(asked);
        local.computerGrants.runs.lock.release(context.runId);
        const visibilityReason = "window_on_other_space" as const;
        const switches = await local.computerGrants.foreground(
          context,
          {
            app: app.id,
            description: zh ? "将窗口拉到前面" : "Bring window to front",
            visibilityReason,
          },
          signal,
        );
        if (switches === "allow")
          brought = await host.call(
            "host.computer.bringToFront",
            {
              token,
              app: app.id,
              reason: visibilityReason,
              ...(activate?.window ? { window: activate.window } : {}),
              ...(activate?.screenshotId ? { screenshotId: activate.screenshotId } : {}),
            },
            signal,
          );
      }
      if (!brought.ok && brought.code !== "unsupported") {
        // Release the foreground lock acquired above unless shutdown/drain is unconfirmed.
        if (!signal.aborted && !/drain_unconfirmed|client_retired/.test(brought.detail ?? ""))
          local.computerGrants.runs.lock.release(context.runId);
        // Only the window was to come forward; the step itself had not been sent yet.
        return refused(
          { ...brought, disposition: { delivered: "no", retry: "safe" } },
          app,
          method,
          target,
          undefined,
          "foreground",
        );
      }
      result = await send("foreground", brought.ok ? brought.window : undefined);
    }
    if (!result.ok)
      return refused(
        result,
        app,
        method,
        target,
        undefined,
        attemptedForeground ? "foreground" : "background",
      );
    const delivery = result.delivery ?? "background";
    await step(app, method, target, "done", delivery, image);
    if (done) return { text: done(delivery) };
    return {
      text: zh
        ? `完成（${result.delivery === "background" ? "后台" : "前台"}）`
        : `Done (${result.delivery})`,
    };
  };

  /** The window that took a shortcut or menu item, on a line of its own. */
  const went = (took: Parameters<typeof tookText>[0]) =>
    took ? `\n${tookText(took, (text) => local.deps.redactor.redact(text), zh)}` : "";

  if (input.tool === "screenshot") {
    const { app, window, display, region } = input.args;
    // Straight from the host: a tree that cannot be read is no failed screenshot.
    const reading =
      app && !region
        ? local
            .computerHost(context)
            ?.call(
              "host.computer.uiTree",
              {
                token,
                app,
                ...(window ? { window } : {}),
                settle: { intervalMs: 50, budgetMs: 0 },
              },
              signal,
            )
            .catch(() => undefined)
        : undefined;
    const result = await host.call(
      "host.computer.screenshot",
      {
        token,
        ...(app ? { app } : {}),
        ...(window ? { window } : {}),
        ...(display !== undefined ? { display } : {}),
        ...(region ? { region } : {}),
        maxEdge: SCREENSHOT_EDGE,
        maxBytes: SCREENSHOT_BYTES,
      },
      signal,
    );
    const target = app ? (window ?? "window") : `display ${display ?? 0}`;
    if (!result.ok) return refused(result, appOf(app), "ui", target);
    await step(appOf(app), "ui", target, "done", "background", result.image);
    // Pointer steps show their click on the screenshot they refer to (the step view draws the
    // marker).
    keepShot(context, result.screenshotId, result.image);
    const read = await Promise.race([reading, sleep(PICTURE_TREE_MS, undefined, { signal })]);
    const seen = read?.ok && result.scope === "window" ? read : undefined;
    const picture = seen && pictureFrom(seen, result);
    keepPicture(context, result.screenshotId, picture);
    // Read at the same moment, only later to arrive: it still tells what a click will meet.
    if (!read)
      void reading?.then((late) => {
        if (late?.ok && result.scope === "window")
          keepPicture(context, result.screenshotId, pictureFrom(late, result));
      });
    if (app) rememberShot(context, app, window, seen);
    return {
      text: `${untrusted}\n${JSON.stringify({
        screenshotId: result.screenshotId,
        width: result.width,
        height: result.height,
        scope: result.scope,
        masked: result.masked,
      })}${coveredText(result, zh)}${namedPlaces(requestOf(run), picture, zh)}`,
      images: [result.image],
    };
  }
  if (input.tool === "ui_tree") {
    const { app, alsoApps, window, depth, filter } = input.args;
    const wanted = input.args.maxNodes;
    // A small limit cuts most windows short and is followed by a second read of the same window.
    const maxNodes =
      wanted === undefined
        ? undefined
        : Math.min(NODES_FLOOR ? Math.max(wanted, NODES_LEAST) : wanted, TREE_NODES_MAX);
    const clamped =
      wanted !== undefined && wanted > TREE_NODES_MAX
        ? zh
          ? `\n（maxNodes 最多 ${TREE_NODES_MAX}，已按 ${TREE_NODES_MAX} 读取）`
          : `\n(maxNodes is at most ${TREE_NODES_MAX}; read with ${TREE_NODES_MAX})`
        : "";
    const result = await host.call(
      "host.computer.uiTree",
      {
        token,
        app,
        ...(window ? { window } : {}),
        ...(depth ? { depth } : {}),
        ...(filter ? { filter } : {}),
        ...(maxNodes !== undefined ? { maxNodes } : {}),
        keepIds: true,
      },
      signal,
    );
    const readOthers = () =>
      readAlso(
        run,
        prepared.call.id,
        alsoApps?.filter((name) => !sameAppId(name, app)),
        signal,
        record,
      );
    if (!result.ok) {
      const failure = windowVisibilityReason(result.detail)
        ? await refused(result, appOf(app), "ui", window ?? "window")
        : { text: failureText(result), isError: true };
      // The first app failing does not cost the others.
      return alsoApps
        ? { ...failure, text: `${failure.text}\n${untrusted}${await readOthers()}` }
        : failure;
    }
    // Step descriptions name elements by role and name, never by values or typed text.
    elements.clear();
    for (const e of result.elements) elements.set(e.id, `${e.role}${e.name ? ` ${e.name}` : ""}`);
    rememberTree(
      context,
      app,
      {
        ...(window ? { window } : {}),
        ...(depth ? { depth } : {}),
        ...(filter ? { filter } : {}),
        ...(maxNodes !== undefined ? { maxNodes } : {}),
      },
      result,
    );
    if (alsoApps) await step(appOf(app), "ui", zh ? "读取界面" : "read the window", "done");
    await readAlertButtons(
      { context, host, token, app, from: result.window.id, signal, elements },
      result.dialogs ?? [],
    );
    const { text: alerts } = dialogNews(
      context,
      app,
      result.window.id,
      result.dialogs ?? [],
      // A sheet is in the tree below; reading it there is how the model learns of it.
      { opened: false, seen: (d) => !ownWindow(d), quiet: (d) => !ownWindow(d) },
      zh,
    );
    const tree = boundedTree(result.elements, { filtered: filter !== undefined, zh });
    const listed = shortRead(
      context,
      {
        window: result.window.id,
        ...(filter ? { filter } : {}),
        ...(depth ? { depth } : {}),
        ...(maxNodes !== undefined ? { maxNodes } : {}),
      },
      tree.text,
      { cut: result.truncated || tree.note !== "", zh },
    );
    return {
      text: `${untrusted}\nwindow ${JSON.stringify(result.window)}${treeTruncationText(result)}${documentText(result)}${otherWindowsText(result)}${alerts && `\n${alerts}`}\n${listed}${tree.note}${uncoveredText(result, zh)}${endsText(context, app, result, undefined, zh)}${clamped}${await readOthers()}`,
    };
  }
  if (input.tool === "ui_action") {
    const { app, window, elementId, action, value, path } = input.args;
    // None of these gets here: a batch runs as a plan, one single step at a time, keys as a keys
    // call, and executeComputer answers wait_for_user before any host call.
    if (action === "batch" || action === "keys" || action === "wait_for_user")
      return { text: "not_a_ui_action_step", isError: true };
    // The tool schema pairs action "menu" with path and every other action with elementId.
    if (action === "menu" || elementId === undefined) {
      const menu = (path ?? []).join(" › ");
      let took: Parameters<typeof tookText>[0];
      const sent = await deliver<"host.computer.uiAction">(
        async (delivery, activeWindow) => {
          const pressed = await host.call(
            "host.computer.uiAction",
            {
              token,
              app,
              ...((activeWindow ?? window) ? { window: activeWindow ?? window } : {}),
              action: "menu",
              path: path ?? [],
              delivery,
            },
            signal,
          );
          took = pressed.ok ? pressed.took : undefined;
          return pressed;
        },
        appOf(app),
        "ui",
        `menu ${menu}`.slice(0, 200),
        `${zh ? "菜单" : "menu"} ${menu}`.slice(0, 200),
        undefined,
        (delivery) =>
          zh
            ? `已${delivery === "background" ? "在后台" : "在前台"}按下菜单项，请用 ui_tree 核对效果`
            : `Pressed the menu item (${delivery}); check the effect with ui_tree`,
        { ...(window ? { window } : {}) },
      );
      return { ...sent, text: sent.text + (sent.isError ? "" : went(took)) };
    }
    const target = `${action} ${(elements.get(elementId) ?? "element").slice(0, 200)}`;
    if (toldDialogs(context).has(elementId))
      return {
        text: zh ? `${windowIdText.zh} / ${windowIdText.en}` : windowIdText.en,
        isError: true,
      };
    const beside =
      action === "select"
        ? besideEntry(elements, (id) => shownElement(context, id), elementId, value)
        : undefined;
    if (beside?.means === "unknown")
      return {
        text: zh ? `${besideEntryText.zh} / ${besideEntryText.en}` : besideEntryText.en,
        isError: true,
      };
    // Set by a plan's step for several rows, or by the ids in the value; the call has no such field.
    const also =
      (input.args as { also?: string[] }).also ??
      (beside?.means === "more" ? beside.ids : undefined);
    const inWindow = alertOf(run, input) ?? window;
    const ask = asking<Outcome<"host.computer.uiAction">>(appOf(app));
    const act = (replace?: string) =>
      ask((guard) =>
        host.call(
          "host.computer.uiAction",
          {
            token,
            app,
            ...(inWindow ? { window: inWindow } : {}),
            elementId,
            action,
            ...(value !== undefined && !beside ? { value } : {}),
            ...(also ? { also } : {}),
            ...(replace ? { replace } : {}),
            ...guard,
          },
          signal,
        ),
      );
    let result = await act();
    if (!result.ok && result.heldField && input.args.replacePersonValue) {
      const answer = await confirmPersonValue(
        run,
        prepared,
        {
          app: appOf(app),
          field: result.heldField.name,
          value: value ?? "",
          press: action === "press",
          unexplained: result.detail === "choice_changed_unexplained",
        },
        local.computerGrants.runs.untilStopped(context.runId, signal),
      );
      if (answer !== "allowed") {
        await step(appOf(app), "ui", target, "skipped");
        return { text: personValueText[answer], isError: true };
      }
      result = await act(result.heldField.id);
    }
    // Mail greys Send out while it is behind; read again and again, it would stay like that.
    if (
      !result.ok &&
      result.detail === "control_disabled" &&
      local.deps.platform === "darwin" &&
      mailApp(outwardId(appOf(app))) &&
      buttonAction(shownElement(context, elementId)?.name ?? "") === "send"
    ) {
      const front = await host.call("host.computer.frontmostApp", { token }, signal);
      if (front.ok && front.app && !sameAppId(front.app.id, appOf(app).id))
        result = { ...result, detail: "send_disabled_behind" };
    }
    if (!result.ok) return refused(result, appOf(app), "ui", target);
    await step(appOf(app), "ui", target, "done");
    // A selection through UI Automation's Select can activate the app's window. The
    // row did get selected, so this is not a refusal, but the model must not be told "Done" for a
    // step the user watched bring the app to the front.
    if (result.note === "brought_window_to_front")
      return {
        text: zh
          ? "已选中，但这一步把应用的窗口带到了前台（原来的前台窗口被切走）。用 ui_tree 核对结果；不需要前台时尽量改用 press 或 keys / Selected, but this step brought the app's window to the front (the window that was in front lost it). Check the result with ui_tree; prefer press or keys when the app does not need to be in front."
          : "Selected, but this step brought the app's window to the front (the window that was in front lost it). Check the result with ui_tree; prefer press or keys when the app does not need to be in front.",
      };
    const typeSaid = fileTypeNote(result.fileType, zh);
    const boxes =
      boxesUnreadNote(local, result.boxesUnread, zh) + (typeSaid ? `\n${typeSaid}` : "");
    if (sentAgain) return { text: sentAgain + boxes };
    if (result.once && result.effect === "confirmed")
      return { text: (zh ? ONCE_CONFIRMED_ZH : ONCE_CONFIRMED_EN) + boxes };
    if (result.once) return { text: (zh ? ONCE_ZH : ONCE_EN) + boxes };
    if (result.suspectedNoop) return { text: (zh ? NOOP_ZH : NOOP_EN) + boxes };
    if (result.selectedOnly) {
      const said = selectedOnlyText(isFinder(appOf(app).id));
      return { text: zh ? said.zh : said.en };
    }
    if (result.choiceNow !== undefined) {
      const said = wrongChoiceText(result.choiceNow, value ?? "", local.deps.redactor);
      return { text: zh ? `${said.zh} / ${said.en}` : said.en };
    }
    if (action === "select" && result.effect === "unverified") {
      const said = zh
        ? "已执行选择，但无法确认最终选中项与目标一致。先用 ui_tree 核对，不要直接重复选择 / Selection sent; the final selection could not be verified against the target. Check with ui_tree before selecting again."
        : "Selection sent; the final selection could not be verified against the target. Check with ui_tree before selecting again.";
      if (beside?.means !== "nothing") return { text: said };
      return { text: `${said}${zh ? `（${spareValueText.zh}）` : ` (${spareValueText.en})`}` };
    }
    if (action === "scrollTo" && result.effect === "unverified")
      return { text: zh ? `${maybeHiddenText.zh} / ${maybeHiddenText.en}` : maybeHiddenText.en };
    const done = zh ? "完成" : "Done";
    if (beside?.means === "more" && result.effect === "confirmed") {
      const rows = beside.ids.length + 1;
      return { text: `${done}${zh ? `（一起选中了 ${rows} 项）` : ` (${rows} entries selected)`}` };
    }
    if (beside?.means === "nothing" && result.effect === "confirmed")
      return { text: `${done}${zh ? `（${spareValueText.zh}）` : ` (${spareValueText.en})`}` };
    if (result.effect === "confirmed") return { text: done + boxes };
    return {
      text: `${zh ? UNVERIFIED_ZH : UNVERIFIED_EN}${result.sliderAt === undefined ? "" : `\n${sliderText(result.sliderAt)}`}${boxes}`,
    };
  }
  if (input.tool === "pointer") {
    const { app, window, foreground, ...rest } = input.args;
    const retry = foreground ? { freshRead: hasLooked(context, app) } : undefined;
    let suspectedNoop = false;
    let once = false;
    let selected = false;
    let boxes = "";
    // The step view reads coordinate step targets as "x,y" in the screenshot's pixels.
    const ask = asking<Outcome<"host.computer.pointer">>(appOf(app));
    const target = `${Math.round(rest.x)},${Math.round(rest.y)}`;
    const description = `${rest.kind} ${target}${rest.to ? ` → ${Math.round(rest.to.x)},${Math.round(rest.to.y)}` : ""}`;
    return deliver<"host.computer.pointer">(
      async (delivery, activeWindow) => {
        const sent = await ask((guard) =>
          host.call(
            "host.computer.pointer",
            {
              token,
              app,
              ...((activeWindow ?? window) ? { window: activeWindow ?? window } : {}),
              ...rest,
              delivery,
              ...(retry ? { retry } : {}),
              ...guard,
            },
            signal,
          ),
        );
        suspectedNoop = sent.ok && sent.suspectedNoop === true;
        once = sent.ok && sent.once === true;
        selected = sent.ok && sent.selected === true;
        boxes = sent.ok ? boxesUnreadNote(local, sent.boxesUnread, zh) : "";
        return sent;
      },
      appOf(app),
      "coordinates",
      target,
      description,
      context.computerShots?.get(rest.screenshotId),
      (delivery) =>
        (sentAgain
          ? sentAgain
          : once
            ? zh
              ? ONCE_ZH
              : ONCE_EN
            : selected
              ? zh
                ? "已选中"
                : "Selected"
              : pointerSent(rest.kind, delivery, suspectedNoop, zh)) + boxes,
      { ...(window ? { window } : {}), screenshotId: rest.screenshotId },
    );
  }
  if (input.tool === "keys") {
    const { app, window, elementId, text, combo, repeat } = input.args;
    const where = elementId ? ` → ${(elements.get(elementId) ?? "element").slice(0, 200)}` : "";
    const typed =
      text !== undefined
        ? zh
          ? `输入 ${text.length} 个字符`
          : `type ${text.length} characters`
        : undefined;
    const pressed = combo && `${combo.join("+")}${repeat && repeat > 1 ? ` ×${repeat}` : ""}`;
    const target = `${[typed, pressed].filter(Boolean).join(zh ? "，再按 " : ", then ")}${where}`;
    let echoed: string | undefined;
    let seen = false;
    const ask = asking<Outcome<"host.computer.keys">>(appOf(app));
    // The host may answer that the keys were for a field; brought forward, they are sent to it.
    let field = elementId;
    const activate = { ...(window ? { window } : {}), field: !!elementId };
    let once = false;
    let maySubmit = false;
    let toSheet = false;
    let oldText = false;
    let oldSaid = "";
    let atEnd = false;
    let typeSaid = "";
    let boxes = "";
    let took: Parameters<typeof tookText>[0];
    const sent = await deliver<"host.computer.keys">(
      (delivery, activeWindow) =>
        ask((guard) =>
          host.call(
            "host.computer.keys",
            {
              token,
              app,
              ...((activeWindow ?? window) ? { window: activeWindow ?? window } : {}),
              ...(field ? { elementId: field } : {}),
              ...(text !== undefined ? { text } : {}),
              ...(combo ? { combo } : {}),
              ...(combo && repeat && repeat > 1 ? { repeat } : {}),
              delivery,
              ...guard,
            },
            signal,
          ),
        ).then((result) => {
          if (result.ok) echoed = result.focusValue;
          else if (
            !field &&
            result.code === "needs_foreground" &&
            result.focusTargets?.length === 1
          ) {
            field = result.focusTargets[0];
            activate.field = true;
          }
          seen = result.ok && result.effect !== "unverified";
          once = result.ok && result.once === true;
          maySubmit = result.ok && result.maySubmit === true;
          toSheet = result.ok && result.toSheet === true;
          oldText = result.ok && result.oldTextMayStay === true;
          oldSaid = result.ok ? oldTextNote(result.oldText, zh) : "";
          atEnd = result.ok && result.addedAtEnd === true;
          typeSaid = result.ok ? fileTypeNote(result.fileType, zh) : "";
          boxes = result.ok ? boxesUnreadNote(local, result.boxesUnread, zh) : "";
          took = result.ok ? result.took : undefined;
          return result;
        }),
      appOf(app),
      "keys",
      target,
      target,
      undefined,
      (delivery) =>
        sentAgain
          ? sentAgain
          : once
            ? zh
              ? ONCE_ZH
              : ONCE_EN
            : !seen
              ? keysUnseen(delivery, zh)
              : zh
                ? `完成（${delivery === "background" ? "后台" : "前台"}）`
                : `Done (${delivery})`,
      activate,
    );
    return {
      ...sent,
      text:
        sent.text +
        (sent.isError ? "" : went(took)) +
        (sent.isError || !toSheet ? "" : `\n${zh ? TO_SHEET_ZH : TO_SHEET_EN}`) +
        (sent.isError || !oldText ? "" : `\n${zh ? OLD_TEXT_ZH : OLD_TEXT_EN}`) +
        (sent.isError || !oldSaid ? "" : `\n${oldSaid}`) +
        (sent.isError || !atEnd ? "" : `\n${zh ? AT_END_ZH : AT_END_EN}`) +
        (sent.isError || !typeSaid ? "" : `\n${typeSaid}`) +
        (sent.isError ? "" : boxes) +
        (sent.isError || !maySubmit ? "" : `\n${zh ? MAY_SUBMIT_ZH : MAY_SUBMIT_EN}`) +
        (sent.isError ? "" : focusValueText(echoed, local.deps.redactor)),
    };
  }
  const targetPath = context.runWorkplace?.boundary.location?.platform === "win32" ? win32 : posix;
  // open_app / open_file: the host opens with a fixed argv outside the command sandbox.
  const target =
    input.tool === "open_app"
      ? { kind: "app" as const, name: input.args.app }
      : {
          kind: "file" as const,
          path: context.runWorkplace?.boundary.location?.target.startsWith("runner:")
            ? targetPath.resolve(prepared.cwd, input.args.path)
            : isAbsolute(input.args.path)
              ? input.args.path
              : join(prepared.cwd, input.args.path),
          app: input.args.app,
        };
  const app = appOf(input.args.app);
  const subject =
    input.tool === "open_app" ? app.name : (target as { path: string }).path.split(/[\\/]/).pop();
  const description = `${zh ? "打开" : "open"} ${subject}`;
  // Also stored as data, so Records words it in the UI language rather than the run's.
  const action: ComputerStepAction = {
    kind: input.tool === "open_app" ? "open_app" : "open_file",
    subject: (subject ?? "").slice(0, 300),
  };
  // A file opened in an app is read by that app, so its path passes the same read gate
  // (workplaces, sensitive paths, approval card) as read_file.
  if (target.kind === "file") {
    const approved = await forPerson(context.runId, () => run.approveFile(target.path, signal));
    if (typeof approved === "string") {
      await step(app, "ui", description, "denied", "background", undefined, action);
      return { text: approved, isError: true };
    }
  }
  const opened = await host.call("host.computer.open", { token, target }, signal);
  const overtaken = lateWords(opened);
  if (overtaken) {
    await step(app, "ui", description, "skipped", "background", undefined, action);
    return {
      text: HELD_FOR_PERSON[overtaken],
      isError: true,
      details: { nothingSent: true, ...(overtaken === "elsewhere" ? { overtaken: true } : {}) },
    };
  }
  if (!opened.ok) return refused(opened, app, "ui", description, action);
  await step(app, "ui", description, "done", "background", undefined, action);
  const identity = opened.app
    ? `\n${untrusted}\n${zh ? "实际应用（后续用 id）" : "Observed app (use its id next)"}: ${JSON.stringify(opened.app)}`
    : "";
  if (input.tool === "open_app" && input.args.front) {
    const shown = await raise(app, input.args.window);
    return "why" in shown
      ? {
          text: `${zh ? `失败：${app.name} 没有到最前面。原因：` : `Failed: ${app.name} is not in front. Reason: `}${shown.why}${zh ? `\n应用本身开着。现在就如实告诉用户窗口没有到最前面，不要再用别的办法把它调出来` : `\nThe app itself is open. Tell the user now that its window did not come to the front, and do not try other ways to bring it up`}${identity}`,
          isError: true,
          ...(shown.overtaken ? { details: { overtaken: true, opened: true } } : {}),
        }
      : {
          text: `${zh ? `已打开：${description}，现在在最前面（已核对）` : `Opened: ${description}; it is in front now (checked)`}${
            shown.title
              ? `\n${untrusted}\n${zh ? "显示的窗口" : "The window that shows"}: ${JSON.stringify(shown.title)}`
              : ""
          }${identity}`,
        };
  }
  const unseen = zh
    ? "（没有检查窗口是否在最前面，不要对用户说它已经在最前面）"
    : " (whether its window is in front was not checked; do not tell the user that it is)";
  return {
    text: `${zh ? `已打开：${description}` : `Opened: ${description}`}${unseen}${identity}`,
  };

  /** Shows the app to the person; done only once the host has seen its window in front. */
  async function raise(
    app: ComputerApp,
    window: string | undefined,
  ): Promise<{ title?: string } | { why: string; overtaken?: true }> {
    if (context.runWorkplace?.boundary.location?.target.startsWith("runner:"))
      return {
        why: "执行端不支持把窗口放到最前面 / the runner cannot bring a window to the front (runner_foreground_unsupported)",
      };
    const { runs } = local.computerGrants;
    const wanted = zh
      ? "把窗口放到最前面（在别的桌面或全屏时会切换过去）"
      : "Bring the window to the front (switches to its desktop or full screen)";
    const heldBefore = runs.lock.holds(context.runId);
    const answer = await local.computerGrants
      .foreground(context, { app: app.id, description: wanted, raise: true }, signal)
      .catch((error: unknown) => {
        if (error instanceof RpcError && error.message === INPUT_STUCK) return "stuck" as const;
        throw error;
      });
    if (answer === "stuck") {
      await step(app, "ui", wanted, "skipped", "foreground");
      return {
        why: "上一个任务的鼠标键盘操作一直没有结束，重启 Pi Bot 后可以继续 / the mouse and keyboard step of an earlier task never ended; it works again after restarting Pi Bot",
      };
    }
    if (answer !== "allow") {
      await step(app, "ui", wanted, "skipped", "foreground");
      return {
        why:
          answer === "timeout"
            ? "没有等到用户确认 / the user did not answer in time"
            : "用户跳过了这一步，或正在使用电脑 / the user skipped it or was using the computer",
      };
    }
    let drained = true;
    try {
      // They may have said something while the card was open; the foreground is given back then.
      const now = runs.map.get(context.runId);
      const before = now && (await runs.lateWords(now, signal));
      if (before) return overtakenBy(before);
      drained = false;
      const brought = await host.call(
        "host.computer.bringToFront",
        { token, app: app.id, reason: "asked", ...(window ? { window } : {}) },
        signal,
      );
      drained = brought.ok || !/drain_unconfirmed|client_retired/.test(brought.detail ?? "");
      const words = lateWords(brought);
      if (words) return overtakenBy(words);
      if (brought.ok) {
        await step(app, "ui", wanted, "done", "foreground");
        const title = brought.title && local.deps.redactor.redact(brought.title);
        return title ? { title } : {};
      }
      const other = await refused(brought, app, "ui", wanted, undefined, "foreground");
      const why = NOT_SHOWN.find(([detail]) => brought.detail?.startsWith(detail))?.[1];
      const instead = brought.windows?.length
        ? `\n${untrusted}\n${local.deps.redactor.redact(JSON.stringify(brought.windows))}`
        : "";
      return { why: why ? `${why} (${brought.detail})${instead}` : other.text };
    } finally {
      // Holding the foreground lets the next steps go ahead unasked, and nobody may have been
      // asked here: it is given back. One that a yes to an earlier step had brought gets its time
      // limit again, which asking for the foreground had taken off.
      if (drained) {
        if (heldBefore) runs.lock.renew(context.runId);
        else runs.lock.release(context.runId);
      }
    }
  }
}

/** Why an app that was opened does not show in front. */
const NOT_SHOWN: readonly (readonly [detail: string, text: string])[] = [
  [
    "desktop_not_switched",
    "它的窗口在另一个桌面上或在全屏里，系统没有切换过去。可能是系统设置「桌面与程序坞 › 调度中心」里「切换到某个应用程序时，会切换到包含该应用程序的打开窗口的空间」关着；用户也可以自己切换到那个桌面 / its window is on another desktop or in full screen, and the system did not switch to it. The setting “When switching to an application, switch to a Space with open windows for the application” (System Settings › Desktop & Dock › Mission Control) may be off; the user can also switch to that desktop themselves",
  ],
  [
    "another_window_in_front",
    "在最前面的是这个应用的另一个窗口，不是要的那个 / another window of this app is in front, not the one asked for",
  ],
  [
    "window_minimized",
    "窗口最小化了，没能恢复 / its window is minimized and could not be restored",
  ],
  ["window_hidden", "窗口被隐藏或已关闭 / its window is hidden or closed"],
  [
    "app_has_no_open_window",
    "应用在运行，但没有打开的窗口 / the app is running but has no window open",
  ],
];
