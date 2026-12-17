import type { ToolRunContext } from "@pibot/brain/kit";
import type { PolicyRequest } from "@pibot/policy";
import { normalizePhoneInput } from "@pibot/protocol-base";
import {
  type ControlledPhone,
  followPhoneElement,
  isTextField,
  type PhoneAction,
  type PhoneBlock,
  PhoneControlError,
  type PhoneElement,
  type PhoneRisk,
  type PhoneScreen,
  type PhoneScreenshot,
  phoneActionProblem,
  phoneStepBlock,
  phoneStepRisks,
  phoneTargetNumber,
  phoneTools,
  resolvePhoneTarget,
} from "@pibot/remote-contract";
import type { PhoneAppName } from "./app-names.ts";
import { phoneList } from "./render.ts";
import type { PhoneChoice, PhoneControlService } from "./service.ts";

export type PhoneTool = "phone_screen" | "phone_act" | "phone_run";

/** One step as judged before the person was asked. */
export interface JudgedStep {
  step: PhoneAction;
  /** The element the step's target meant on the screen that was judged. */
  element?: Pick<PhoneElement, "id" | "role" | "text" | "at">;
  risks: PhoneRisk[];
  /** For "open_app" with a package id: what the app is called. */
  appName?: PhoneAppName;
}

/** What prepare saw; the card shows it and the executor compares the screen against it. */
export interface PhonePrepared {
  phone: ControlledPhone;
  steps: JudgedStep[];
  risks: PhoneRisk[];
  app?: PhoneScreen["app"];
  /** Only for a card that asks about a commitment; never sent to the model. */
  screenshot?: PhoneScreenshot;
}

interface Policy {
  primary: true;
  requests: PolicyRequest[];
  prepared?: PhonePrepared;
  binding?: string;
  refusal?: string;
  refusalText?: string;
}

/** Prepare runs again right before execution; one call must be judged on the same read. */
const MEMO_MS = 15 * 60_000;
const MEMO_MAX = 200;
const CARD_SHOT = 1_400_000;

const refuse = (code: string, text: string): Policy => ({
  primary: true,
  requests: [],
  refusal: code,
  refusalText: `${text} [${code}]`,
});

function choiceRefusal(choice: Exclude<PhoneChoice, { driver: unknown }>): Policy {
  const list = phoneList(choice.phones);
  switch (choice.problem) {
    case "not_allowed":
      return refuse(
        "phone_not_allowed",
        `${choice.name ? `The user has not let Bots operate "${choice.name}".` : "The user has not let Bots operate any phone."} Ask them to turn it on in Settings → Remote access → Bots operating phones; do not retry until they say so. / 用户还没有允许 Bot 操作${choice.name ? `「${choice.name}」` : "手机"}：请用户在 设置 › 远程访问 › Bot 操作手机 里打开，打开前不要重试。\nPhones:\n${list}`,
      );
    case "ambiguous":
      return refuse(
        "phone_ambiguous",
        `Several phones match. Call again with phone set to one id below. / 有多台手机，请用下面的 id 指定 phone 再调用。\nPhones:\n${list}`,
      );
    case "none":
      return refuse(
        "phone_offline",
        `No phone Bots may operate is online now. Ask the user to open Pi Bot on the phone, or open the phone connection tool on this computer if installed and connect the phone. / 现在没有可操作的手机在线：请用户打开手机上的 Pi Bot，或在这台电脑上打开已安装的手机连接工具并连好手机。\nPhones:\n${list}`,
      );
    default:
      return refuse(
        "phone_unknown",
        `No such phone${choice.name ? ` "${choice.name}"` : ""}. Use an id from this list. / 没有这台手机，请用下面列出的 id。\nPhones:\n${list}`,
      );
  }
}

const blockText: Record<PhoneBlock, string> = {
  finance_app:
    "Not done: banking, wallet, payment and password apps are off limits to Bots. Ask the user to do this part themselves. / 没有执行：银行、钱包、支付和密码类 App 不允许 Bot 操作，请用户自己完成这一步。",
  protected_app:
    "Not done: Bots never act in Pi Bot itself, permission dialogs or the app installer. Ask the user to do this part themselves. / 没有执行：Bot 不在 Pi Bot 自身、权限弹窗或安装器里操作，请用户自己完成这一步。",
  secret_field:
    "Not done: Bots never type into password, PIN or verification-code fields. Ask the user to type it on the phone. / 没有执行：Bot 不在密码、PIN 或验证码输入框里输入，请用户在手机上自己输入。",
  unsafe_link:
    "Not done: this kind of link (file, intent, script, shortcut) is never opened by Bots. / 没有执行：这类链接（文件、intent、脚本、快捷指令）Bot 一律不打开。",
};

const view = (element: PhoneElement) => ({
  id: element.id,
  role: element.role,
  text: element.text,
  ...(element.at ? { at: element.at } : {}),
});

/** Aiming "type" at a button would press it, past the confirmation a tap on it needs. */
export const NOT_A_FIELD =
  'that element is not a text field. Tap it first, read the screen again, then type into the field (or type without a target into the focused one); to press a button use "tap" / 这不是输入框：先点它，再读屏幕，然后在真正的输入框里输入；要按按钮请用 tap';

/** Judges steps against a screen; the first is exact, later ones only foresee what they can. */
export function judge(
  steps: readonly PhoneAction[],
  screen: PhoneScreen,
  /** The read whose element numbers the Bot was given, when there was one. */
  shown?: PhoneScreen,
):
  | { steps: JudgedStep[]; risks: PhoneRisk[] }
  | { block: PhoneBlock; index: number }
  | { problem: string; index: number } {
  const judged: JudgedStep[] = [];
  for (const [index, step] of steps.entries()) {
    const problem = phoneActionProblem(step);
    if (problem) return { problem, index };
    // Element numbers belong to the screen they were read from; after a step they may mean another.
    const number = step.target === undefined ? undefined : phoneTargetNumber(step.target);
    if (index > 0 && typeof step.target === "number" && step.action !== "wait")
      return { problem: "steps after the first must name their target by its visible text", index };
    // Later steps act on screens nobody has seen yet: they are foreseen from their own words
    // (a text target, a link) and judged exactly right before they run.
    let found =
      step.target !== undefined && index === 0
        ? resolvePhoneTarget(screen, step.target)
        : undefined;
    // The number is from the read the Bot was shown; on this newer one it may be another thing.
    const meant =
      index === 0 && number !== undefined
        ? shown?.elements.find((item) => item.id === number)
        : undefined;
    if (meant) {
      const element = followPhoneElement(meant, screen);
      if (!element)
        return {
          problem: `element [${number}] (${JSON.stringify(meant.text)}) is no longer on the screen; read it again with phone_screen`,
          index,
        };
      found = { element };
    }
    if (index === 0 && found && "ambiguous" in found)
      return {
        problem: `"${String(step.target)}" matches several elements (${found.ambiguous.map((e) => `[${e.id}] ${JSON.stringify(e.text)}`).join(", ")}); use its number`,
        index,
      };
    if (index === 0 && found && "missing" in found && step.action !== "wait")
      return {
        problem: `no element ${typeof step.target === "number" ? `[${step.target}]` : JSON.stringify(step.target)} on the current screen; read it again with phone_screen`,
        index,
      };
    const element = found && "element" in found ? found.element : undefined;
    // Only the first step's app is certain; later ones keep it as a guess for settings toggles.
    const basis = index === 0 ? screen : { ...screen, elements: [], blocked: undefined };
    const block = phoneStepBlock(step, index === 0 ? screen : undefined, element);
    if (block) return { block, index };
    if (step.action === "type" && element && !isTextField(element))
      return { problem: NOT_A_FIELD, index };
    judged.push({
      step,
      ...(element ? { element: view(element) } : {}),
      risks: phoneStepRisks(step, basis, element),
    });
  }
  const risks = [...new Set(judged.flatMap((step) => step.risks))];
  return { steps: judged, risks };
}

/**
 * The policy hook of the three tools: which phone, what the steps would do on the screen now, and
 * the request policy judges. Memoized per call so the kernel's check right before execution sees
 * exactly what the card showed; the executor re-reads the screen itself.
 */
export function phonePolicy(service: PhoneControlService) {
  const memo = new Map<string, { at: number; value: Promise<Policy> }>();
  const forget = () => {
    const now = Date.now();
    for (const [key, entry] of memo)
      if (now - entry.at > MEMO_MS || memo.size > MEMO_MAX) memo.delete(key);
  };

  async function compute(
    runId: string,
    conversation: string,
    tool: PhoneTool,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Policy> {
    const parsed = phoneTools[tool].schema.safeParse(normalizePhoneInput(tool, input));
    if (!parsed.success)
      return refuse("phone_invalid", "The call's arguments are not valid. / 调用参数无效。");
    // The person stopped Bots on a phone during this run: it ends; nothing is read or asked.
    if (service.stoppedReason(runId))
      return refuse(
        "phone_stopped",
        "The user stopped Bots on the phone during this turn. Do not operate the phone again; wait for the user. / 用户在这一轮里停止了 Bot 操作手机，不要再操作，等用户指示。",
      );
    const args = parsed.data as { phone?: string; steps?: PhoneAction[] } & PhoneAction;
    const choice = await service.choose(args.phone, signal);
    if (!("driver" in choice)) return choiceRefusal(choice);
    if (service.busyWith(choice.phone.id, conversation))
      return refuse(
        "phone_busy",
        "Another Bot is operating this phone right now, so nothing was done. Wait a little and try again, or do something else first. / 另一个 Bot 正在操作这台手机，没有执行；稍等片刻再试，或先做别的。",
      );
    const operation = tool === "phone_screen" ? "screen" : tool === "phone_act" ? "act" : "run";
    // "Any connected phone" may turn out to be another one next time, so it names none.
    const named =
      choice.phone.id === "pinky:*"
        ? {}
        : { phone: { id: choice.phone.id, name: choice.phone.name.slice(0, 200) } };
    if (tool === "phone_screen")
      return {
        primary: true,
        requests: [{ category: "phone_control", operation, ...named }],
        prepared: { phone: choice.phone, steps: [], risks: [] },
        binding: choice.phone.id,
      };
    const { phone: _phone, steps: listed, ...single } = args;
    const steps = tool === "phone_run" ? (listed ?? []) : [single as PhoneAction];
    let screen: PhoneScreen;
    // The judging read already operates the phone: a Stop during it ends this run too.
    service.begin(choice.phone.id, runId, conversation);
    const run = service.runToken(runId);
    try {
      screen = await service.read(choice, signal, { run });
      if (screen.locked && steps.some((step) => step.action !== "wait"))
        return refuse(
          "phone_locked",
          "The phone is locked, so nothing was done. Ask the user to unlock it; Bots never type passcodes. / 手机已锁屏，没有执行：请用户先解锁，Bot 不输入锁屏密码。",
        );
      const shown = service.lastShown(choice.phone.id, conversation);
      let verdict = judge(steps, screen, shown);
      if ("steps" in verdict && verdict.risks.length) {
        // The card about a commitment shows the screen it was judged on.
        screen = await service.read(choice, signal, { screenshot: true, fresh: true, run });
        verdict = judge(steps, screen, shown);
      }
      if ("block" in verdict) {
        const request: PolicyRequest = {
          category: "phone_control",
          operation,
          blocked: verdict.block,
        };
        return {
          primary: true,
          requests: [request],
          refusalText: `${steps.length > 1 ? `Step ${verdict.index + 1}: ` : ""}${blockText[verdict.block]}`,
        };
      }
      if ("problem" in verdict)
        return refuse(
          "phone_step_invalid",
          `${steps.length > 1 ? `Step ${verdict.index + 1}: ` : ""}${verdict.problem}. Nothing was done. / 没有执行：${steps.length > 1 ? `第 ${verdict.index + 1} 步` : "这一步"}写得不对。`,
        );
      return {
        primary: true,
        requests: [
          {
            category: "phone_control",
            operation,
            ...named,
            ...(verdict.risks.length ? { risks: verdict.risks } : {}),
          },
        ],
        prepared: {
          phone: choice.phone,
          steps: verdict.steps.map((step) => {
            const appName =
              step.step.action === "open_app"
                ? service.appNames.find(choice.phone.id, step.step.app)
                : undefined;
            return appName ? { ...step, appName } : step;
          }),
          risks: verdict.risks,
          app: screen.app,
          // An approval carries at most 1.4 MB of picture; a larger one is left off the card.
          ...(verdict.risks.length &&
          screen.screenshot &&
          screen.screenshot.data.length <= CARD_SHOT
            ? { screenshot: screen.screenshot }
            : {}),
        },
        binding: JSON.stringify([choice.phone.id, screen.app.id ?? screen.app.name ?? ""]),
      };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof PhoneControlError && error.status === "stopped")
        service.stop(choice.phone.id, "user_stop", runId);
      if (error instanceof PhoneControlError)
        return refuse(
          "phone_unavailable",
          `The phone could not be read (${error.status}). ${error.detail}`,
        );
      throw error;
    }
  }

  return (
    context: ToolRunContext,
    call: { id: string },
    tool: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Policy> => {
    forget();
    const key = JSON.stringify([call.id, tool, input]);
    const held = memo.get(key);
    if (held) return held.value;
    const value = compute(
      context.runId,
      context.conversationId ?? context.runId,
      tool as PhoneTool,
      input,
      signal,
    );
    memo.set(key, { at: Date.now(), value });
    // A failed or cancelled judgement is not reused; the next prepare tries again.
    value.catch(() => memo.delete(key));
    return value;
  };
}
