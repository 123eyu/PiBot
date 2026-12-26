import {
  type ComputerInput,
  type ComputerPrepared,
  laterWords,
  type OutwardAnswer,
  personWords,
} from "@pibot/brain/kit";
import type {
  ComputerApp,
  ComputerElement,
  HostComputerResults,
} from "@pibot/computer-use-contract/full";
import type { ComputerExecutionRun } from "../../context.ts";
import { shownElement, webElements } from "./computer-observe.ts";
import { incomplete } from "./computer-text.ts";
import { type Picture, pictureOf, thingAt, thingsOf } from "./picture-places.ts";
import {
  askedFor,
  deedOf,
  goesBackTo,
  isLocalApp,
  isMenuShortcut,
  keyLabel,
  losesWork,
  mayBeWindowButton,
  type OutwardFacts,
  outward,
  staysInside,
} from "./plan-outward.ts";
import { forPerson } from "./time-limit.ts";

/** A question is put again when the window changed meanwhile, but not for ever. */
const QUESTIONS = 3;

const REFUSED: Record<Exclude<OutwardAnswer, "allowed"> | "changed" | "unreadable", string> = {
  declined:
    "用户没有同意这一步，什么都没有发出。不要用别的办法再做，继续其余部分并告诉用户 / The person did not agree to this step; nothing was sent. Do not try it another way; carry on with the rest and tell them",
  expired:
    "等了一天没有人回答，什么都没有发出。告诉用户只差这一步 / Nobody answered within a day; nothing was sent. Tell the person that only this step is missing",
  expired_files:
    "暂时没有人回答，什么都没有发出。文件已经写好，只差发出这一步，把这一点告诉用户 / Nobody answered in time; nothing was sent. The files are done and only the sending is missing: tell the person so",
  folder_needed:
    "用户自己的任务要用同一个文件夹，所以不再等待，什么都没有发出。文件已经写好，只差发出这一步，把这一点告诉用户 / The person's own task needs the same folder, so the wait ended; nothing was sent. The files are done and only the sending is missing: tell the person so",
  new_message:
    "这个对话里来了新消息，所以不再等待，什么都没有发出。说明只差这一步 / A new message came into this conversation, so the wait ended; nothing was sent. Say that only this step is missing",
  too_many:
    "没有发出：等用户确认的任务已经太多。说明只差这一步 / Not sent: too many tasks are already waiting for the person. Say that only this step is missing",
  changed:
    "用户同意之后窗口内容又变了，什么都没有发出。先看界面再决定 / The window kept changing after the person agreed; nothing was sent. Look at it again first",
  unreadable:
    "读不到窗口，没法确认用户同意的还是同一内容，什么都没有发出。说明只差这一步 / The window cannot be read, so whether it still shows what the person agreed to is not known; nothing was sent. Say that only this step is missing",
};

const TIME = /\d{1,2}:\d{2}|\d+\s?%/;
/** What the person fills in or chooses. Exact names: `Text` is plain text on Windows, `text` a field on Linux. */
const FILLED =
  /^(?:AX(?:TextField|TextArea|ComboBox|PopUpButton|CheckBox|RadioButton|SearchField|DateTimeArea)|Edit|Document|ComboBox|CheckBox|RadioButton|entry|text|combo box|check box|radio button)$/;
const HEADING = /^(?:AXHeading|heading)$/;
/** What the window holds, without what moves by itself: clocks and progress. A time in a field stays. */
const contents = (elements: readonly ComputerElement[]) =>
  elements
    .filter((e) => !/progress|busy|caret/i.test(e.role))
    .map((e) => ({
      filled: FILLED.test(e.role),
      line: `${e.role}|${e.name ?? ""}|${e.secure ? "" : (e.value ?? "")}|${!!e.selected}`,
    }))
    .filter(({ filled, line }) => filled || !TIME.test(line))
    .map(({ line }) => line)
    .join("\n");

/** A count of unread messages in a title says nothing about where the step goes. */
const titleOf = (view: View) => view.window.title.replace(/^\(\d+\+?\)\s*/, "").trim();
/** The control the step goes to, as often as the window shows it; empty when it was not read. */
const controls = ({ facts: { step }, atPlace }: Asked, view: View) => {
  // A menu item and a key without a field are not in the window: the window itself is what they get.
  if (atPlace || step.kind === "menu" || (step.kind === "keys" && !step.role))
    return [`window|${view.window.id}`];
  const role = step.kind === "drag" ? undefined : step.role;
  const name = step.kind === "drag" ? step.toName : step.name;
  return view.elements
    .filter((e) => (!role || e.role === role) && (e.name ?? "") === (name ?? ""))
    .map(
      (e) => `${e.role}|${e.name ?? ""}|${e.secure ? "" : (e.value ?? "")}|${e.enabled !== false}`,
    );
};
/** Whether the window still shows what the person said yes to. */
const stillShows = (asked: Asked, before: View, now: View) => {
  if (before.window.id !== now.window.id) return false;
  if (!before.partial && !now.partial) return contents(now.elements) === contents(before.elements);
  const held = (view: View) =>
    contents(
      view.elements.filter((e) => FILLED.test(e.role) || HEADING.test(e.role) || e.selected),
    );
  return (
    titleOf(before) === titleOf(now) &&
    controls(asked, before).join("\n") === controls(asked, now).join("\n") &&
    held(before) === held(now)
  );
};
/** Read whole, or at least with the control the step goes to. */
const readable = (asked: Asked, view: View | undefined): view is View =>
  !!view && (!view.partial || controls(asked, view).length > 0);

type Asked = Pick<OutwardStep, "facts" | "atPlace">;
type Read = HostComputerResults["host.computer.uiTree"];

type View = {
  window: { id: string; title: string };
  elements: readonly ComputerElement[];
  /** Something in the window was not read. */
  partial?: boolean;
};
/** A read as the question needs it; undefined when the window could not be read at all. */
export const viewOf = (seen: Read): View | undefined =>
  seen.ok
    ? {
        window: seen.window,
        elements: seen.elements,
        partial: incomplete(seen) || !!seen.whole?.unlisted,
      }
    : undefined;
export interface OutwardStep {
  /** A click at a place nobody could name: there is no control to find again, only its window. */
  atPlace?: boolean;
  app: ComputerApp;
  facts: OutwardFacts;
  /** The window as it is now; undefined when it cannot be read. */
  view(): Promise<View | undefined>;
}

const labelOf = ({ step }: OutwardFacts) =>
  step.kind === "menu"
    ? step.path.join(" › ")
    : step.kind === "drag"
      ? (step.toName ?? "")
      : (step.name ?? "");

const WRITTEN = /^(?:AX(?:TextField|TextArea|SearchField|DateTimeArea)|Edit|Document|entry|text)$/;
const CHOSEN = /^(?:AX(?:ComboBox|PopUpButton)|ComboBox|combo box)$/;
const TICKED = /^(?:AX(?:CheckBox|RadioButton)|CheckBox|RadioButton|check box|radio button)$/;
const WRITTEN_SHOWN = 6;
const WRITTEN_MAX = 300;
/** What is filled in, chosen or ticked in the window. `all`: every bit of it, and none cut short. */
function writtenIn(view: View | undefined) {
  const elements = view?.elements ?? [];
  const filled = elements.filter(
    (e) =>
      !e.secure &&
      (TICKED.test(e.role)
        ? e.selected || /^(?:1|true|on|checked)$/i.test(e.value ?? "")
        : (WRITTEN.test(e.role) || CHOSEN.test(e.role)) && e.value?.trim()),
  );
  const shown = filled.slice(0, WRITTEN_SHOWN);
  const flat = (text: string | undefined) => (text ?? "").replace(/\p{Cc}+/gu, " ").trim();
  return {
    fields: shown.map((e) => ({
      ...(e.name?.trim() ? { label: oneLine(e.name, 60) } : {}),
      value: TICKED.test(e.role) ? "✓" : oneLine(e.value ?? "", WRITTEN_MAX),
    })),
    all:
      shown.length === filled.length &&
      !elements.some((e) => e.secure) &&
      shown.every((e) => flat(e.name).length <= 60 && flat(e.value).length <= WRITTEN_MAX),
  };
}

const AMOUNT =
  /[¥￥$€£]\s?\d|\d\s?(?:元|块钱|美元|欧元|usd|cny|rmb|eur|dollars?|euros?)(?![\p{Script=Latin}])/iu;
const TO =
  /^(?:to|cc|bcc|recipients?|send to)\b|收件人|收信人|接收人|发给|發給|发送给|發送給|抄送|密送/i;
const NO_NAME =
  /^(?:new (?:message|mail|e-?mail|chat|post)|compose|untitled|draft|新建|新邮件|新郵件|新消息|写信|写邮件|撰写|无标题|未命名|草稿)|^(?:inbox|sent|messages?|chats?|mail|reply|forward|contact(?: us)?|form|feedback|收件箱|已发送|消息|聊天|回复|转发|表单|反馈)(?:$|\s*[-–—|(（·])/i;
/** Whether the card says who gets it: in a field for it, or as the name of the window. */
function namesSomebody(
  title: string | undefined,
  app: string,
  fields: readonly { label?: string; value: string }[],
) {
  if (fields.some(({ label }) => label && TO.test(label))) return true;
  const name = title?.trim();
  return !!name && name.toLowerCase() !== app.trim().toLowerCase() && !NO_NAME.test(name);
}

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\p{Cc}+/gu, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/**
 * In a run another Bot or somebody outside started, a step that sends, buys or deletes needs the
 * person: their own words asked for it, or they say yes to this card. Undefined when it may go on;
 * else what the model is told. The person's own runs and routines are never asked here.
 */
export async function askOutward(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  { app, facts: given, view, atPlace }: OutwardStep,
  signal: AbortSignal,
): Promise<string | undefined> {
  const { local, context } = run;
  if (!local.startedByOthers(context)) return undefined;
  const facts = { ...given, others: true };
  if (!outward(facts) || staysInside(facts)) return undefined;
  const loss = losesWork(facts);
  let loses = loss === "yes";
  if (loss === "look" || mayBeWindowButton(facts)) {
    const seen = await view();
    const web = seen && webElements(seen.elements);
    const back = seen
      ? goesBackTo(facts, seen, (at) => web?.has(seen.elements[at]?.id ?? "") === true)
      : "saved";
    // Its old size back for a window reaches nobody.
    if (back === "window") return undefined;
    loses = loss === "look" && back === "saved";
  }
  // A key has no command in its name, and the field it goes to only says where.
  const label = facts.step.kind === "keys" ? keyLabel(facts.step) : labelOf(facts);
  const { db } = local.deps;
  const outwardOnly = { outward: true };
  const asks = () =>
    askedFor(
      personWords(db, context.runId, outwardOnly),
      label,
      laterWords(db, context.runId, outwardOnly),
      loses,
    );
  if (asks()) return undefined;
  const step: Asked = { facts, ...(atPlace ? { atPlace } : {}) };
  for (let asked = 0; asked < QUESTIONS; asked++) {
    const before = await view();
    // A click at a place needs no control to be found again: they can say yes with nothing read, and
    // the card says so.
    if (before ? !readable(step, before) : !atPlace) return REFUSED.unreadable;
    // The step's own time stands still while the card is open.
    const answer = await forPerson(context.runId, () =>
      local.askOutward(
        context,
        prepared.call,
        (language) => card(language, app, facts, before),
        signal,
      ),
    );
    if (answer !== "allowed") return REFUSED[answer];
    const now = await view();
    if (!before) {
      if (!now) return undefined;
      // There is something to show them after all.
      continue;
    }
    if (!readable(step, now)) return REFUSED.unreadable;
    // The yes is for this step on this content, and for nothing else.
    if (stillShows(step, before, now)) return undefined;
  }
  return REFUSED.changed;
}

function card(
  language: "zh" | "en",
  app: ComputerApp,
  facts: OutwardFacts,
  view: View | undefined,
) {
  const zh = language === "zh";
  const title = view?.window.title;
  const name = oneLine(labelOf(facts), 60);
  const { step } = facts;
  const what =
    step.kind === "keys"
      ? zh
        ? "按键"
        : "press the keys"
      : step.kind === "drag"
        ? zh
          ? `拖到「${name}」`
          : `drag to “${name}”`
        : name
          ? zh
            ? `按「${name}」`
            : `press “${name}”`
          : zh
            ? "按一个没有名称的按钮"
            : "press a button without a name";
  const keys = step.kind === "keys" ? (step.combo ?? ["enter"]).join("+") : undefined;
  const written = writtenIn(view);
  const named = deedOf(facts, step.kind === "keys" ? keyLabel(step) : labelOf(facts));
  // With an amount on the screen a "send" may be a payment.
  const priced =
    AMOUNT.test(title ?? "") ||
    view?.elements.some((e) => AMOUNT.test(e.name ?? "") || AMOUNT.test(e.value ?? ""));
  const deed = named === "send" && priced ? undefined : named;
  const nobody = !!view && deed === "send" && !namesSomebody(title, app.name, written.fields);
  // Only what stands on the card is read out: an amount beside it was not told.
  const told = [title ?? "", ...written.fields.map(({ value }) => value)];
  const noAmount = !!view && deed === "pay" && !told.some((text) => AMOUNT.test(text));
  const unread = !view || !!view.partial || !written.all || nobody || noAmount;
  return {
    outward: {
      ...(deed ? { deed } : {}),
      ...(unread ? { partial: true as const } : {}),
      ...(written.fields.length ? { fields: written.fields } : {}),
    },
    title: zh
      ? `允许在${app.name}里${what}${keys ? ` ${keys}` : ""}？`
      : `Allow Pi Bot to ${what}${keys ? ` ${keys}` : ""} in ${app.name}?`,
    lead: zh
      ? "这个任务不是你本人发起的，这一步可能会发送、提交、购买、删除或丢掉没保存的内容。只允许这一次；不回答就不会执行。"
      : "You did not start this task yourself, and this step may send, submit, buy or delete something, or throw unsaved work away. This allows it once; without an answer it is not done.",
    facts: [
      { kind: "program" as const, label: zh ? "应用" : "App", value: app.name },
      ...(title
        ? [
            {
              kind: "program" as const,
              label: zh ? "窗口" : "Window",
              value: oneLine(title, 120),
            },
          ]
        : []),
      ...(nobody
        ? [
            {
              kind: "program" as const,
              label: zh ? "收件人" : "Recipient",
              value: zh
                ? "没有认出来，请先看一眼窗口。"
                : "Not recognised. Look at the window first.",
            },
          ]
        : []),
      ...(noAmount
        ? [
            {
              kind: "program" as const,
              label: zh ? "金额" : "Amount",
              value: zh
                ? "没有认出来，请先看一眼窗口。"
                : "Not recognised. Look at the window first.",
            },
          ]
        : []),
      ...(view && !view.partial && !written.all
        ? [
            {
              kind: "program" as const,
              label: zh ? "没有列全" : "Not all listed",
              value: zh
                ? "这个窗口里填写的内容没有全部列在这里。请先自己看一眼窗口。"
                : "Not everything filled in in this window is listed here. Look at the window yourself first.",
            },
          ]
        : []),
      ...(!view || view.partial
        ? [
            {
              kind: "program" as const,
              label: zh ? "没有读到" : "Not read",
              value: !view
                ? zh
                  ? "这个窗口的内容完全读不到，也不知道会点到什么。请先自己看一眼窗口。"
                  : "Nothing in this window could be read, and what the click would meet is not known. Look at the window yourself first."
                : zh
                  ? "这个窗口没有全部读到，例如较早的消息或列表里靠后的内容。请先自己看一眼窗口。"
                  : "Not all of this window could be read, for example older messages or later parts of a list. Look at the window yourself first.",
            },
          ]
        : []),
    ],
  };
}

/**
 * What a click at a bare place means. Named by the reading that came with the picture; without a
 * name it only counts when the window has something outward to meet, or nobody can tell.
 */
export function clickFacts(
  picture: Picture | undefined,
  at: { x: number; y: number },
  appId: string,
  wrote: boolean,
  view: View | undefined,
): OutwardFacts | undefined {
  const press = (role: string, name: string | undefined, web: boolean): OutwardFacts => ({
    appId,
    web,
    wrote,
    others: true,
    step: { kind: "press", role, ...(name ? { name } : {}) },
  });
  const met = thingAt(picture, at.x, at.y);
  if (met) return press(met.role, met.name, met.web);
  // Without a name the click is judged by what it could meet at worst.
  if (!view || view.partial) return press("button", undefined, true);
  return thingsOf(view.elements)
    .map((thing) => press(thing.role, thing.name, thing.web))
    .find((facts) => facts.step.kind === "press" && facts.step.name && outward(facts))
    ? press("button", undefined, true)
    : undefined;
}

const written = new WeakMap<object, Set<string>>();

/** The same question for one step of the model's own, outside a plan; and for any click at a place. */
export async function askBeforeStep(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: ComputerInput,
  app: ComputerApp,
  view: OutwardStep["view"],
  signal: AbortSignal,
  inPlan: boolean,
): Promise<string | undefined> {
  const { context, local } = run;
  if (!local.startedByOthers(context)) return undefined;
  const wroteIn = written.get(context) ?? new Set<string>();
  written.set(context, wroteIn);
  const wrote = wroteIn.has(app.id);
  let step: OutwardFacts["step"] | undefined;
  let web = true;
  if (input.tool === "pointer") {
    const { kind, x, y, to, screenshotId } = input.args;
    const picture = pictureOf(context, screenshotId);
    if (/click/i.test(kind)) {
      const at = thingAt(picture, x, y);
      const facts = clickFacts(picture, { x, y }, app.id, wrote, at ? undefined : await view());
      return facts && askOutward(run, prepared, { app, facts, view, atPlace: !at }, signal);
    }
    // A plan asks before it drags one named thing to another.
    if (inPlan || !to) return undefined;
    const name = thingAt(picture, to.x, to.y)?.name;
    step = { kind: "drag", ...(name ? { toName: name } : {}) };
  } else if (inPlan) return undefined;
  else if (input.tool === "ui_action") {
    const { action, elementId, path } = input.args;
    if (action === "setValue" || action === "select") wroteIn.add(app.id);
    if (action === "menu") {
      web = false;
      step = { kind: "menu", path: path ?? [] };
    } else if (action === "press" && elementId !== undefined) {
      const known = shownElement(context, elementId);
      web = known?.web ?? true;
      step = {
        kind: "press",
        role: known?.role ?? "AXButton",
        ...(known?.name ? { name: known.name } : {}),
      };
    }
  } else if (input.tool === "keys") {
    const { elementId, text, combo } = input.args;
    if (text !== undefined) wroteIn.add(app.id);
    const known = elementId === undefined ? undefined : shownElement(context, elementId);
    // Save, open and print go to the app's menu, whatever has the keyboard.
    if (isMenuShortcut(local.deps.platform, { combo, text })) return undefined;
    web = known?.web ?? !isLocalApp(app.id);
    step = {
      kind: "keys",
      ...(combo ? { combo } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(known ? { role: known.role, ...(known.name ? { name: known.name } : {}) } : {}),
    };
  }
  return (
    step &&
    askOutward(run, prepared, { app, facts: { appId: app.id, web, wrote, step }, view }, signal)
  );
}
