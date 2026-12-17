import { setTimeout as delay } from "node:timers/promises";
import type {
  CapabilityContext,
  ToolCardDescriber,
  ToolExecutor,
  ToolRunContext,
} from "@pibot/brain/kit";
import type { ApprovalFact } from "@pibot/protocol-base";
import {
  type ControlledPhone,
  followPhoneElement,
  isProtectedPhoneApp,
  isTextField,
  type PhoneAction,
  type PhoneActResult,
  type PhoneControlDriver,
  PhoneControlError,
  type PhoneControlStopReason,
  type PhoneElement,
  type PhoneScreen,
  phoneStepBlock,
  phoneStepRisks,
  phoneTools,
  resolvePhoneTarget,
} from "@pibot/remote-contract";
import { AuditRepo, BotsRepo } from "@pibot/storage";
import {
  type JudgedStep,
  NOT_A_FIELD,
  type PhonePrepared,
  type PhoneTool,
  phonePolicy,
} from "./prepare.ts";
import { phoneText, risksLabel, screenText, stepLabel, UNTRUSTED } from "./render.ts";
import type { PhoneControlService } from "./service.ts";

type Language = ToolRunContext["language"];
type Result = Awaited<ReturnType<ToolExecutor>>;
type Choice = { phone: ControlledPhone; driver: PhoneControlDriver };

/** How long a later step waits for its target while a page is still loading. */
const TARGET_TRIES = 6;
const TARGET_WAIT_MS = 500;
const MESSAGE_MAX = 4000;
/** Steps a driver may run in one go: none of them can commit to anything on its own. */
const PLAIN_STEPS = new Set(["swipe", "back", "home", "wait"]);

const say = (language: Language, zh: string, en: string) => (language === "zh" ? zh : en);
const clip = (text: string) =>
  text.length > MESSAGE_MAX ? `${text.slice(0, MESSAGE_MAX)}\n[…cut]` : text;

/**
 * Whether a judged step still means the same thing on the screen read just now. Returns the
 * element to act on, or why it must not run.
 */
function recheck(
  judged: JudgedStep,
  screen: PhoneScreen,
  first: boolean,
  prepared: PhonePrepared,
):
  | { element?: PhoneElement }
  | { block: NonNullable<ReturnType<typeof phoneStepBlock>> }
  | { changed: string; missing?: true } {
  const step = judged.step;
  if (first && prepared.app && !screen.blocked) {
    const before = prepared.app.id ?? prepared.app.name;
    const now = screen.app.id ?? screen.app.name;
    if (before && now && before !== now) return { changed: `the app in front is now ${now}` };
  }
  if (screen.locked && step.action !== "wait")
    return { changed: "the phone is locked now; ask the user to unlock it" };
  let element: PhoneElement | undefined;
  const was = judged.element;
  if (was && !screen.blocked) {
    // The very element that was judged (and, for a commitment, shown on the card): found again by
    // its words wherever the page moved it, never by a number that now means something else.
    element = followPhoneElement({ ...was, states: [] }, screen);
    if (!element)
      return { changed: `${was.role} ${JSON.stringify(was.text)} is no longer on the screen` };
  } else if (step.target !== undefined && step.action !== "wait" && !screen.blocked) {
    const found = resolvePhoneTarget(screen, step.target, !first);
    if (!("element" in found))
      return {
        ...("missing" in found ? { missing: true as const } : {}),
        changed:
          "ambiguous" in found
            ? `"${String(step.target)}" now matches several elements`
            : `${typeof step.target === "number" ? `element [${step.target}]` : JSON.stringify(step.target)} is no longer on the screen`,
      };
    element = found.element;
  }
  const block = phoneStepBlock(step, screen, element);
  if (block) return { block };
  if (step.action === "type" && element && !isTextField(element)) return { changed: NOT_A_FIELD };
  const extra = phoneStepRisks(step, screen, element).filter(
    (risk) => !judged.risks.includes(risk),
  );
  if (extra.length)
    return {
      changed: `this step would now ${extra.join(", ")}, which the user was not asked about; call phone_act for it on its own`,
    };
  return element ? { element } : {};
}

const stepForDriver = (step: PhoneAction, element: PhoneElement | undefined): PhoneAction => {
  const { target: _target, ...rest } = step;
  return element ? { ...rest, target: element.id } : step.action === "wait" ? step : rest;
};

const statusLine = (index: number | undefined, label: string, result: PhoneActResult) =>
  `${index === undefined ? "" : `step ${index + 1} `}${label}: ${result.status}\n${clip(result.message)}`;

/**
 * Runs phone_screen / phone_act / phone_run. Policy has judged the call on the screen prepare
 * read (category `phone_control`); here the screen is read again and every step is compared with
 * what was judged before anything is touched. Results are untrusted, redacted text; the audit
 * row carries the step kind, driver, outcome and commitments, never screen content or typed text.
 */
export function phoneControlTools(ctx: CapabilityContext, service: PhoneControlService) {
  const audit = new AuditRepo(ctx.db, ctx.redactor);
  const bots = new BotsRepo(ctx.db);
  const policy = phonePolicy(service);
  for (const tool of ["phone_screen", "phone_act", "phone_run"] as const)
    ctx.local.provideToolPolicyFor(tool, policy);

  const record = (
    context: ToolRunContext,
    tool: PhoneTool,
    phone: ControlledPhone,
    action: "screen" | "run" | PhoneAction["action"],
    outcome: string,
    risks: readonly string[] = [],
  ) =>
    audit.append({
      botId: context.botId,
      kind: "phone.control",
      summary: "Bot operated a phone / Bot 操作了手机",
      runId: context.runId,
      detail: {
        toolName: tool,
        phoneAction: action,
        phoneDriver: phone.driver,
        reasonCode: outcome,
        ...(risks.length ? { phoneRisks: risks as PhonePrepared["risks"] } : {}),
        ...(context.conversationId ? { conversationId: context.conversationId } : {}),
      },
    });

  /** Screen text for the model; its element numbers are then what the next call means. */
  const showScreen = (context: ToolRunContext, phone: ControlledPhone, screen: PhoneScreen) => {
    service.show(phone.id, context.conversationId ?? context.runId, screen);
    return screenText(screen, phone);
  };

  /** The judged call, from the card's own prepare or, failing that, judged now. */
  async function judged(
    context: ToolRunContext,
    call: Parameters<ToolExecutor>[1],
    tool: PhoneTool,
    signal: AbortSignal,
    data: unknown,
  ): Promise<{ prepared: PhonePrepared; choice: Choice } | { refused: Result }> {
    const policyResult = data
      ? { prepared: data as PhonePrepared }
      : await policy(context, call, tool, call.input, signal);
    const prepared = policyResult.prepared;
    if (!prepared)
      return {
        refused: {
          text: ("refusalText" in policyResult && policyResult.refusalText) || "Not done.",
          isError: true,
        },
      };
    const driver = service.driverFor(prepared.phone);
    if (!driver)
      return {
        refused: {
          text: "This phone's driver is no longer available. / 这台手机的连接方式已不可用。",
          isError: true,
        },
      };
    return { prepared, choice: { phone: prepared.phone, driver } };
  }

  const failed = (
    context: ToolRunContext,
    tool: PhoneTool,
    phone: ControlledPhone,
    action: "screen" | "run" | PhoneAction["action"],
    error: unknown,
  ): Result => {
    if (!(error instanceof PhoneControlError) || context.signal.aborted) throw error;
    if (error.status === "stopped") service.stop(phone.id, "user_stop", context.runId);
    record(context, tool, phone, action, error.status);
    return {
      text: ctx.redactor.redact(clip(`Not done (${error.status}). ${error.detail}`)),
      summary: say(context.language, "手机没有完成这一步", "The phone did not do this"),
      isError: true,
    };
  };

  const changedResult = (
    context: ToolRunContext,
    tool: PhoneTool,
    phone: ControlledPhone,
    action: PhoneAction["action"] | "run",
    reason: string,
    screen: PhoneScreen,
    done = "",
  ): Result => {
    record(context, tool, phone, action, "screen_changed");
    return {
      text: ctx.redactor.redact(
        `${done}Not done: the screen changed since this step was judged (${reason}). Look at the screen below and decide again. / 没有执行：屏幕和判断时不一样了，请看下面的屏幕重新决定。\n${UNTRUSTED}\n${showScreen(context, phone, screen)}`,
      ),
      summary: say(context.language, "屏幕变了，没有执行", "The screen changed; not done"),
      isError: true,
    };
  };

  /** The person stopped Bots on this phone during this run: nothing more happens in it. */
  const stoppedResult = (
    context: ToolRunContext,
    tool: PhoneTool,
    phone: ControlledPhone,
    action: "screen" | "run" | PhoneAction["action"],
    reason: PhoneControlStopReason,
  ): Result => {
    record(context, tool, phone, action, "stopped");
    return {
      text: `Not done (stopped): the user ${reason === "user_touch" ? "touched the phone screen to take over" : reason === "disabled" ? "turned off phone control" : "pressed Stop"}. Do not operate the phone again in this turn; wait for the user. / 没有执行：用户${reason === "user_touch" ? "触摸了手机屏幕接管" : reason === "disabled" ? "关闭了 Bot 操作手机" : "按了停止"}，这一轮不要再操作手机，等用户指示。`,
      summary: say(context.language, "用户停止了操作手机", "The user stopped phone control"),
      isError: true,
    };
  };

  /** Starts a call on a phone; a run the person stopped gets its refusal instead. */
  const start = (
    context: ToolRunContext,
    tool: PhoneTool,
    phone: ControlledPhone,
    action: "screen" | "run" | PhoneAction["action"],
  ): { run: string } | { stopped: Result } => {
    const reason = service.stoppedReason(context.runId);
    if (reason) return { stopped: stoppedResult(context, tool, phone, action, reason) };
    service.begin(phone.id, context.runId, context.conversationId ?? context.runId);
    return { run: service.runToken(context.runId) };
  };

  const blockedResult = (
    context: ToolRunContext,
    tool: PhoneTool,
    phone: ControlledPhone,
    action: PhoneAction["action"] | "run",
    block: string,
  ): Result => {
    record(context, tool, phone, action, `phone_${block}`);
    return {
      text: `Not done [phone_${block}]: ${
        block === "secret_field"
          ? "Bots never type into password, PIN or code fields; ask the user to type it. / Bot 不在密码、PIN 或验证码输入框里输入，请用户自己输入。"
          : block === "protected_app"
            ? "Bots never act in Pi Bot itself, permission dialogs or the app installer; ask the user to do this part. / Bot 不在 Pi Bot 自身、权限弹窗或安装器里操作，请用户自己完成。"
            : "banking, wallet, payment and password apps are off limits to Bots. / 银行、钱包、支付和密码类 App 不允许 Bot 操作。"
      }`,
      summary: say(context.language, "Pi Bot 拦下了这一步", "Pi Bot refused this step"),
      isError: true,
    };
  };

  async function screen(
    context: ToolRunContext,
    call: Parameters<ToolExecutor>[1],
    signal: AbortSignal,
    data: unknown,
  ): Promise<Result> {
    const args = phoneTools.phone_screen.schema.parse(call.input);
    const found = await judged(context, call, "phone_screen", signal, data);
    if ("refused" in found) return found.refused;
    const { choice } = found;
    const picture = !!args.screenshot && context.modelAcceptsImages === true;
    const began = start(context, "phone_screen", choice.phone, "screen");
    if ("stopped" in began) return began.stopped;
    try {
      const read = await service.read(choice, signal, {
        run: began.run,
        ...(picture ? { screenshot: true } : {}),
      });
      service.used(choice.phone);
      record(context, "phone_screen", choice.phone, "screen", read.blocked ? "hidden" : "allowed");
      return {
        text: ctx.redactor.redact(
          `${UNTRUSTED}\n${showScreen(context, choice.phone, read)}${args.screenshot && !picture ? "\n(no picture: this model does not accept images)" : ""}`,
        ),
        ...(picture && read.screenshot
          ? { images: [{ type: "image" as const, ...read.screenshot }] }
          : {}),
        summary: say(context.language, "查看了手机屏幕", "Read the phone screen"),
      };
    } catch (error) {
      return failed(context, "phone_screen", choice.phone, "screen", error);
    }
  }

  async function act(
    context: ToolRunContext,
    call: Parameters<ToolExecutor>[1],
    signal: AbortSignal,
    data: unknown,
  ): Promise<Result> {
    const found = await judged(context, call, "phone_act", signal, data);
    if ("refused" in found) return found.refused;
    const { prepared, choice } = found;
    const judgedStep = prepared.steps[0];
    if (!judgedStep) return { text: "Not done: no step.", isError: true };
    const action = judgedStep.step.action;
    const began = start(context, "phone_act", choice.phone, action);
    if ("stopped" in began) return began.stopped;
    const options = { run: began.run };
    try {
      const now = await service.read(choice, signal, { fresh: true, ...options });
      const verdict = recheck(judgedStep, now, true, prepared);
      if ("block" in verdict)
        return blockedResult(context, "phone_act", choice.phone, action, verdict.block);
      if ("changed" in verdict)
        return changedResult(context, "phone_act", choice.phone, action, verdict.changed, now);
      const label = stepLabel("en", judgedStep.step, verdict.element);
      const result = await choice.driver.act(
        choice.phone.id,
        stepForDriver(judgedStep.step, verdict.element),
        signal,
        options,
      );
      service.changed(choice.phone.id);
      service.used(choice.phone);
      record(context, "phone_act", choice.phone, action, result.status, judgedStep.risks);
      if (result.status === "stopped") service.stop(choice.phone.id, "user_stop", context.runId);
      const ok = result.status === "done" || result.status === "uncertain";
      return {
        text: ctx.redactor.redact(
          `${UNTRUSTED}\n${statusLine(undefined, label, result)}${result.screen ? `\n${showScreen(context, choice.phone, result.screen)}` : ""}`,
        ),
        summary: ok
          ? stepLabel(context.language, judgedStep.step, verdict.element, judgedStep.appName)
          : say(context.language, "手机没有完成这一步", "The phone did not do this"),
        ...(ok ? {} : { isError: true }),
      };
    } catch (error) {
      return failed(context, "phone_act", choice.phone, action, error);
    }
  }

  async function run(
    context: ToolRunContext,
    call: Parameters<ToolExecutor>[1],
    signal: AbortSignal,
    data: unknown,
  ): Promise<Result> {
    const found = await judged(context, call, "phone_run", signal, data);
    if ("refused" in found) return found.refused;
    const { prepared, choice } = found;
    const steps = prepared.steps;
    const lines: string[] = [];
    const summary = (done: number) =>
      say(context.language, `在手机上做了 ${done} 步`, `Did ${done} steps on the phone`);
    const began = start(context, "phone_run", choice.phone, "run");
    if ("stopped" in began) return began.stopped;
    const options = { run: began.run };
    try {
      const plain = steps.every(
        (step) => PLAIN_STEPS.has(step.step.action) && step.step.target === undefined,
      );
      if (plain && choice.driver.run) {
        const first = await service.read(choice, signal, { fresh: true, ...options });
        const block = first.blocked
          ? isProtectedPhoneApp(first.app)
            ? "protected_app"
            : "finance_app"
          : steps[0] && phoneStepBlock(steps[0].step, first, undefined);
        if (block) return blockedResult(context, "phone_run", choice.phone, "run", block);
        const result = await choice.driver.run(
          choice.phone.id,
          steps.map((step) => step.step),
          signal,
          options,
        );
        service.changed(choice.phone.id);
        service.used(choice.phone);
        if (result.steps.some((step) => step.status === "stopped"))
          service.stop(choice.phone.id, "user_stop", context.runId);
        const done = result.steps.filter((step) => step.status === "done").length;
        record(
          context,
          "phone_run",
          choice.phone,
          "run",
          done === steps.length ? "done" : "partial",
        );
        return {
          text: ctx.redactor.redact(
            `${UNTRUSTED}\n${result.steps
              .map((step, index) => {
                const asked = steps[index]?.step;
                return statusLine(index, asked ? stepLabel("en", asked, undefined) : "?", step);
              })
              .join(
                "\n",
              )}${result.screen ? `\n${showScreen(context, choice.phone, result.screen)}` : ""}`,
          ),
          summary: summary(done),
          ...(done === steps.length ? {} : { isError: true }),
        };
      }
      let last: PhoneScreen | undefined;
      for (const [index, judgedStep] of steps.entries()) {
        signal.throwIfAborted();
        service.begin(choice.phone.id, context.runId, context.conversationId ?? context.runId);
        // The phone returns the settled screen with each step; reading it again only costs time.
        let now = last ?? (await service.read(choice, signal, { fresh: true, ...options }));
        let verdict = recheck(judgedStep, now, index === 0, prepared);
        // A page that is still loading does not have the next target yet.
        for (
          let attempt = 1;
          index > 0 && "missing" in verdict && verdict.missing && attempt < TARGET_TRIES;
          attempt++
        ) {
          await delay(TARGET_WAIT_MS, undefined, { signal });
          now = await service.read(choice, signal, { fresh: true, ...options });
          verdict = recheck(judgedStep, now, false, prepared);
        }
        const done = lines.length ? `${lines.join("\n")}\n` : "";
        if ("block" in verdict) {
          const blocked = blockedResult(context, "phone_run", choice.phone, "run", verdict.block);
          return { ...blocked, text: `${done}step ${index + 1}: ${blocked.text}` };
        }
        if ("changed" in verdict)
          return changedResult(
            context,
            "phone_run",
            choice.phone,
            "run",
            `step ${index + 1}: ${verdict.changed}`,
            now,
            done,
          );
        const label = stepLabel("en", judgedStep.step, verdict.element);
        const result = await choice.driver.act(
          choice.phone.id,
          stepForDriver(judgedStep.step, verdict.element),
          signal,
          options,
        );
        service.changed(choice.phone.id);
        lines.push(statusLine(index, label, result));
        last = result.screen;
        const shown = result.screen ? `\n${showScreen(context, choice.phone, result.screen)}` : "";
        if (result.status === "stopped") service.stop(choice.phone.id, "user_stop", context.runId);
        // A step that may not have happened leaves the rest guessing; read the screen first.
        if (result.status !== "done") {
          service.used(choice.phone);
          record(context, "phone_run", choice.phone, "run", result.status, prepared.risks);
          return {
            text: ctx.redactor.redact(
              `${UNTRUSTED}\n${lines.join("\n")}\nStopped at step ${index + 1}; later steps did not run.${result.status === "uncertain" ? " Read the screen with phone_screen before doing anything else; do not repeat the step blindly." : ""}${shown}`,
            ),
            summary: summary(index),
            isError: true,
          };
        }
      }
      service.used(choice.phone);
      record(context, "phone_run", choice.phone, "run", "done", prepared.risks);
      return {
        text: ctx.redactor.redact(
          `${UNTRUSTED}\n${lines.join("\n")}${last ? `\n${showScreen(context, choice.phone, last)}` : ""}`,
        ),
        summary: summary(steps.length),
      };
    } catch (error) {
      if (lines.length && error instanceof PhoneControlError && !context.signal.aborted) {
        const result = failed(context, "phone_run", choice.phone, "run", error);
        return { ...result, text: `${ctx.redactor.redact(lines.join("\n"))}\n${result.text}` };
      }
      return failed(context, "phone_run", choice.phone, "run", error);
    }
  }

  ctx.tools.executor("phone_screen", (context, call, signal, authorization) =>
    screen(context, call, signal, authorization?.data),
  );
  ctx.tools.executor("phone_act", (context, call, signal, authorization) =>
    act(context, call, signal, authorization?.data),
  );
  ctx.tools.executor("phone_run", (context, call, signal, authorization) =>
    run(context, call, signal, authorization?.data),
  );
  for (const tool of ["phone_screen", "phone_act", "phone_run"] as const)
    ctx.tools.card(
      tool,
      phoneCard(tool, (botId) => bots.get(botId)?.name ?? "Bot"),
    );
}

function phoneCard(tool: PhoneTool, botName: (botId: string) => string): ToolCardDescriber {
  return (context, _input, language, data) => {
    const prepared = data as PhonePrepared | undefined;
    const bot = botName(context.botId);
    const phone =
      prepared?.phone.id === "pinky:*"
        ? phoneText(language, "remote.phoneControl.connectionTool")
        : (prepared?.phone.name ?? "?");
    const risks = prepared?.risks ?? [];
    const pinky =
      prepared?.phone.driver === "pinky"
        ? ` ${phoneText(language, "remote.phoneControl.card.connectionTool")}`
        : "";
    const steps = prepared?.steps ?? [];
    const facts: ApprovalFact[] = [
      {
        kind: "program",
        value: phone,
        label: phoneText(language, "remote.phoneControl.card.phone"),
      },
      ...steps.slice(0, 12).map(
        (step, index): ApprovalFact => ({
          kind: step.risks.length ? "warning" : "program",
          value: stepLabel(language, step.step, step.element, step.appName),
          ...(step.risks.length ? { risk: "danger" as const } : {}),
          label:
            steps.length > 1
              ? phoneText(language, "remote.phoneControl.card.stepN", { n: String(index + 1) })
              : phoneText(language, "remote.phoneControl.card.step"),
        }),
      ),
      ...(steps.length > 12
        ? [{ kind: "program" as const, value: `+${steps.length - 12}`, label: "…" }]
        : []),
      ...(risks.length
        ? [
            {
              kind: "warning" as const,
              value: risksLabel(language, risks),
              risk: "danger" as const,
              label: phoneText(language, "remote.phoneControl.card.needs"),
            },
          ]
        : [
            {
              kind: "read" as const,
              value: phoneText(language, "remote.phoneControl.card.seesValue"),
              label: phoneText(language, "remote.phoneControl.card.sees"),
            },
          ]),
    ];
    const listed = steps.map((step) => stepLabel(language, step.step, step.element, step.appName));
    const why = [...new Set(steps.flatMap(({ step }) => (step.intent ? [step.intent] : [])))];
    return {
      step: phoneText(
        language,
        listed.length > 1
          ? "remote.phoneControl.card.theseSteps"
          : "remote.phoneControl.card.thisStep",
        {
          step: listed.length
            ? listed.join(phoneText(language, "remote.phoneControl.joiner"))
            : phoneText(language, "remote.phoneControl.card.readScreen"),
        },
      ),
      // The Bot's own sentence, labelled as such: what it says is not what policy checked.
      ...(why.length
        ? {
            why: phoneText(language, "remote.phoneControl.card.why", {
              why: why.slice(0, 3).join(language === "zh" ? "；" : "; "),
            }),
          }
        : {}),
      title: risks.length
        ? phoneText(language, "remote.phoneControl.card.risky", {
            bot,
            phone,
            risks: risksLabel(language, risks),
          })
        : tool === "phone_screen"
          ? phoneText(language, "remote.phoneControl.card.screen", { bot, phone })
          : tool === "phone_run"
            ? phoneText(language, "remote.phoneControl.card.run", {
                bot,
                phone,
                count: String(steps.length),
              })
            : phoneText(language, "remote.phoneControl.card.act", { bot, phone }),
      lead: `${
        risks.length
          ? phoneText(language, "remote.phoneControl.card.riskLead", {
              risks: risksLabel(language, risks),
            })
          : phoneText(language, "remote.phoneControl.card.lead")
      }${pinky}`,
      facts,
      ...(prepared?.screenshot ? { screenshot: prepared.screenshot } : {}),
    };
  };
}
