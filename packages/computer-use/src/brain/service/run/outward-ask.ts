import { randomUUID } from "node:crypto";
import type { ComputerInput, ComputerPrepared, OutwardAnswer } from "@pibot/brain/kit";
import { laterWords, personWords } from "@pibot/brain/kit";
import type {
  ComputerApp,
  ComputerElement,
  HostComputerParams,
  HostComputerResults,
} from "@pibot/computer-use-contract/full";
import { buttonAction } from "@pibot/computer-use-contract/full";
import { RunRecoveryRepo, RunsRepo } from "@pibot/storage";
import type { ComputerExecutionRun } from "../../context.ts";
import { shownElement, webElements } from "./computer-observe.ts";
import { incomplete } from "./computer-text.ts";
import { BROWSERS } from "./instant-step.ts";
import { onPage, type Picture, pictureOf, thingAt, thingsOf } from "./picture-places.ts";
import {
  addressField,
  breaksMailLine,
  composerField,
  deedOf,
  goesBackTo,
  isLocalApp,
  keyLabel,
  losesWork,
  mailApp,
  mayBeWindowButton,
  messageField,
  messagingApp,
  normalizedKeys,
  type OutwardFacts,
  opensDraft,
  outward,
  outwardId,
  ownOutward,
  searchField,
  sendsLater,
  staysInside,
  webMessenger,
} from "./plan-outward.ts";
import { pastesItem } from "./plan-unfinished.ts";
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
  // A chat can change recipients without changing any of its controls.
  if (before.window.id !== now.window.id || titleOf(before) !== titleOf(now)) return false;
  if (!before.partial && !now.partial) return contents(now.elements) === contents(before.elements);
  const held = (view: View) =>
    contents(
      view.elements.filter((e) => FILLED.test(e.role) || HEADING.test(e.role) || e.selected),
    );
  return (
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
  /** More than texts that only show something: a filled field may be missing too. */
  cut?: boolean;
  /** Texts are there, but the password rule held them back. */
  withheld?: boolean;
};
/** A read as the question needs it; undefined when the window could not be read at all. */
export const viewOf = (seen: Read): View | undefined =>
  seen.ok
    ? {
        window: seen.window,
        elements: seen.elements,
        partial: incomplete(seen) || !!seen.whole?.unlisted,
        cut: incomplete(seen),
        withheld: !!seen.whole?.withheld,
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
const FIELD_ROLE = /text ?(?:field|area|box)|search ?field|^edit$|entry|button|window|menu/i;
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

type Target = { role: string; name?: string | undefined; web?: boolean };
type Draft = {
  text?: string;
  field?: string;
  target?: Target;
  search?: true;
  left?: true;
  /** The keys are in the browser's address bar. */
  address?: boolean;
};
const drafts = new WeakMap<object, Map<string, Draft>>();

/** A menu by the right button may paste through an item nobody can name. */
function pastesByMouse(context: object, appId: string, input: ComputerInput, target?: Target) {
  if (input.tool === "pointer") {
    const { kind, x, y, screenshotId } = input.args;
    return (
      (kind === "rightClick" && messagingApp(appId)) ||
      pastesItem(thingAt(pictureOf(context, screenshotId), x, y)?.name)
    );
  }
  if (input.tool !== "ui_action" || input.args.action !== "press") return false;
  const { elementId } = input.args;
  return pastesItem((target ?? (elementId ? shownElement(context, elementId) : undefined))?.name);
}

const opensAddress = (keys: string[]) =>
  (keys.length === 2 && keys.includes("l") && (keys.includes("cmd") || keys.includes("ctrl"))) ||
  (keys.length === 2 && keys.includes("alt") && keys.includes("d")) ||
  (keys.length === 1 && keys[0] === "f6");
/** Typing without naming a field goes on in the address bar; anything else leaves it. */
function staysInAddress(input: ComputerInput) {
  if (input.tool !== "keys" || input.args.elementId) return false;
  const { combo, text } = input.args;
  return text !== undefined ? !/[\r\n]/.test(text) : opensAddress(normalizedKeys(combo ?? []));
}

export function noteEntry(context: object, appId: string, input: ComputerInput, target?: Target) {
  const key = appId.toLowerCase();
  const bar = drafts.get(context)?.get(key);
  if (bar?.address && !staysInAddress(input)) bar.address = false;
  if (pastesByMouse(context, appId, input, target)) {
    const map = drafts.get(context) ?? new Map<string, Draft>();
    drafts.set(context, map.set(key, { ...map.get(key) }));
    return;
  }
  if (input.tool !== "keys" && input.tool !== "ui_action") return;
  const { elementId } = input.args;
  const field = target ?? (elementId ? shownElement(context, elementId) : undefined);
  const text =
    input.tool === "keys"
      ? input.args.text
      : input.args.action === "setValue"
        ? input.args.value
        : undefined;
  const keys = input.tool === "keys" ? normalizedKeys(input.args.combo ?? []) : [];
  const paste =
    input.tool === "ui_action"
      ? input.args.action === "menu" && pastesItem(input.args.path?.at(-1))
      : (keys.includes("v") && (keys.includes("cmd") || keys.includes("ctrl"))) ||
        (keys.includes("insert") && keys.includes("shift"));
  if (!paste && text === undefined) {
    const held = drafts.get(context)?.get(key);
    // The next key may land on the button beside the field.
    if (held && keys.includes("tab")) held.left = true;
    const line =
      keys.length > 0 && breaksMailLine(appId, { kind: "keys", combo: keys }, field?.role);
    if (held?.text && line) held.text += "\n";
    if (BROWSERS.test(appId) && opensAddress(keys)) {
      const map = drafts.get(context) ?? new Map<string, Draft>();
      drafts.set(context, map.set(key, { ...(held ?? { search: true }), address: true }));
    }
    return;
  }
  const map = drafts.get(context) ?? new Map<string, Draft>();
  drafts.set(context, map);
  const previous = map.get(key);
  // A paste is a write, but we never inspect the clipboard or present a search as the message.
  if (field && searchField(field.role, field.name)) {
    map.set(key, { text: previous?.text, search: true });
    return;
  }
  // An address typed there is no message, and what waits on the page still waits.
  if (previous?.address && !field) return;
  // The message may be written before its recipient.
  if (field && TO.test(field.name ?? "")) {
    map.set(key, previous?.target ? previous : { text: previous?.text, search: true });
    return;
  }
  // The start of a mail may be typed before its field is named.
  const goesOn =
    previous?.field === elementId || (mailApp(appId) && !previous?.target && !previous?.search);
  const prefix = input.tool === "keys" && goesOn ? previous?.text : "";
  map.set(key, {
    field: elementId,
    target: field,
    ...(text ? { text: (prefix ?? "") + text } : {}),
  });
}

// A hint must be a literal, delimited addressee, never text from a tool, a choice or a later task.
function recipient({ local, context }: ComputerExecutionRun) {
  try {
    const { db } = local.deps;
    const words = [
      personWords(db, context.runId, { outward: true }),
      ...laterWords(db, context.runId)
        .filter((w) => w.forTask)
        .map((w) => w.text),
    ];
    for (const line of words.reverse()) {
      const name =
        /(?:发给|發給|给|給|告诉|转告)\s*([\p{L}\d@._+-]{1,40}?)\s*(?=发(?:送|条|个|一|消息|邮件)|说|[，。：,:]|$)/u.exec(
          line,
        )?.[1] ??
        /\b(?:send(?: (?:a |an )?(?:message|e-?mail|text))?(?: to)?|tell|message|text|e-?mail)\s+([\p{L}\d@._+-]+?)(?=\s*(?:[:,，：]|["“]|[.!?]?$|\b(?:saying|that|a message|an email)\b))/iu.exec(
          line,
        )?.[1];
      if (name && !/^(?:it|this|that|them|him|her|me|他|她|他们|她们|我|你)$/i.test(name))
        return name;
    }
  } catch {
    // Without the person's words the card can only ask them to check the window.
  }
  return undefined;
}

type Spoken = { typed?: string | undefined; recipient?: string | undefined };
function messageFields(view: View, app: ComputerApp, spoken: Spoken, zh: boolean) {
  const mail = mailApp(outwardId(app));
  const fields = view.elements.filter(
    (e) =>
      !e.secure &&
      !e.valueUnread &&
      e.value?.trim() &&
      (WRITTEN.test(e.role) || CHOSEN.test(e.role) || /textbox|textarea|multiline/i.test(e.role)) &&
      !searchField(e.role, e.name),
  );
  // Mail shows each recipient as an object in the field; without a letter nobody is named.
  const recipients = fields.some(
    (e) => TO.test(e.name ?? "") && (!mail || /[\p{L}\p{N}]/u.test(e.value ?? "")),
  );
  const body = fields.filter(
    (e) => !TO.test(e.name ?? "") && !/^(?:subject|主题|主旨)$/i.test(e.name ?? ""),
  );
  const nobody =
    !recipients &&
    (mail ||
      !messagingApp(app.id) ||
      !namesSomebody(titleOf(view), app.name, []) ||
      messagingApp(titleOf(view)));
  const read = body.some(
    (e) =>
      (e.value?.length ?? 0) < 500 &&
      (e.value === spoken.typed ||
        /textarea|multiline|^document$/i.test(e.role) ||
        e.role === "text" ||
        /\b(?:body|message|comment|reply)\b|正文|消息|回复|评论/i.test(e.name ?? "") ||
        (messagingApp(app.id) && !e.name && body.length === 1)),
  );
  const shown = fields.map((e) => ({
    ...(e.name ? { label: oneLine(e.name, 80) } : {}),
    value: e.value as string,
  }));
  if (nobody && spoken.recipient)
    shown.unshift({
      label: zh ? "你提到的收件人" : "Recipient you mentioned",
      value: spoken.recipient,
    });
  if (!read)
    shown.push(
      spoken.typed
        ? {
            label: zh ? "本次输入的文字（未读回）" : "Text entered this run (not read back)",
            value: spoken.typed,
          }
        : {
            label: zh ? "正文" : "Message",
            value: zh
              ? "未能读到正文，也没有可核对的输入记录。"
              : "The message could not be read and no typed text is available.",
          },
    );
  // The card has six private rows. Keep the full values out of the persistent facts.
  if (shown.length > 6)
    shown.splice(5, shown.length - 5, {
      label: zh ? "其他内容" : "Other fields",
      value: shown
        .slice(5)
        .map((f) => (f.label ? `${f.label}\n${f.value}` : f.value))
        .join("\n"),
    });
  return {
    fields: shown,
    nobody,
    all:
      read &&
      !nobody &&
      !view.elements.some((e) => e.secure || e.valueUnread || e.value?.length === 500),
  };
}

export function clearEntry(context: object, appId: string) {
  // The app still counts as written in, but a later send must not display the previous message.
  // Also when the person had written it: the yes may only have opened the choice of a time.
  const map = drafts.get(context) ?? new Map<string, Draft>();
  drafts.set(context, map.set(appId.toLowerCase(), {}));
}

export interface SpokenCheck {
  target?: Target;
  early?: boolean;
  approved?: View;
  consumed?: boolean;
  picture?(
    request: NonNullable<HostComputerParams["host.computer.userActivity"]["windowCheck"]>,
  ): Promise<"same" | "different" | "unavailable">;
  reference?: string;
  questions?: number;
}

const sameSpokenView = (before: View, now: View) => {
  const content = (view: View) =>
    JSON.stringify(
      view.elements.map((e) => [
        e.role,
        e.name,
        e.secure ? undefined : e.value,
        e.valueUnread,
        e.selected,
        e.enabled,
      ]),
    );
  return (
    before.window.id === now.window.id &&
    before.window.title === now.window.title &&
    before.partial === now.partial &&
    content(before) === content(now)
  );
};

// The first activation can change the target of the next one. Never split or replay it here.
const SEPARATE =
  "这一步没有执行。先单独填写内容并核对，再一次只按一个键或单击一次 / This step was not run. Fill in and verify the content separately, then use one key press or single click at a time";

const NAME_FIELD =
  "什么都没有按下。换行可能落在别处：先用 ui_tree 读这个窗口，再用正文的 elementId 做同一步，不需要问用户；如果不是在正文里换行，就用要按的那个元素的 elementId / Nothing was pressed. The line break could land elsewhere: read this window with ui_tree, then do the same step with the elementId of the message text; nobody needs to be asked. If it is not for the message text, give the elementId of the element it is for";

export const PERSON_SENDS =
  "没有发送。这个窗口里读不到会话对象，所以最后一步由用户自己做。告诉用户：内容已经填好（没填好就先填），请他核对收件人后自己按回车或点发送。不要换别的方法发送 / Not sent. This window does not show whose chat it is, so the person does the last step. Tell them the text is filled in (fill it in first if it is not) and ask them to check the recipient and press Enter or Send themselves. Do not send it another way";
/** Neither who gets it nor the whole conversation can be read: another chat would look the same. */
function cannotBind(view: View, app: ComputerApp) {
  // A mail's title is its subject and its recipients may not be readable at all. The card says so,
  // and the person who asked for the mail decides.
  if (!messagingApp(outwardId(app)) || mailApp(outwardId(app))) return false;
  // The message itself may be in the part that was not read.
  const filled = view.elements.some(
    (e) => FIELD_ROLE.test(e.role) && !searchField(e.role, e.name) && e.value?.trim(),
  );
  if (view.partial && !filled) return true;
  const named = !messagingApp(titleOf(view)) && namesSomebody(titleOf(view), app.name, []);
  const addressed = view.elements.some((e) => e.value?.trim() && TO.test(e.name ?? ""));
  if (named || addressed) return false;
  return !!view.partial || !view.elements.some((e) => !FIELD_ROLE.test(e.role) && e.name?.trim());
}

/** What an earlier run of the same task filled in is not known here. */
function continued({ local, context }: ComputerExecutionRun) {
  const { db } = local.deps;
  return !!(
    new RunRecoveryRepo(db).get(context.runId)?.resumedFrom ??
    new RunsRepo(db).get(context.runId)?.parentRunId
  );
}

type Origin = "others" | "own" | "routine";
function originOf(run: ComputerExecutionRun): Origin {
  if (run.local.startedByOthers(run.context)) return "others";
  return asksOwn(run) ? "own" : "routine";
}
/** Whether what goes out in this run waits for the person who asked for it. */
export const asksOwn = ({ local, context }: ComputerExecutionRun) =>
  !local.startedByOthers(context) && local.ownRequest(context);

/**
 * The step alone does not say it: a chat may already hold text nobody typed in this task, and
 * Enter without a named field goes wherever the keys are. The window tells more.
 */
async function maySend(
  run: ComputerExecutionRun,
  facts: OutwardFacts,
  draft: Draft | undefined,
  view: OutwardStep["view"],
  atPlace?: boolean,
): Promise<boolean> {
  const { platform } = run.local.deps;
  const { step } = facts;
  if (messagingApp(facts.appId)) {
    if (facts.wrote || !ownOutward({ ...facts, wrote: true }, platform)) return false;
    const seen = await view();
    if (
      seen?.elements.some(
        (e) => FIELD_ROLE.test(e.role) && !searchField(e.role, e.name) && e.value?.trim(),
      )
    )
      return true;
    // A key, or a click on what nobody can name. The person's own text may wait there unread.
    if (
      step.kind === "press" &&
      (step.role === PAGE || WRITTEN.test(step.role) || /[\p{L}\p{N}]/u.test(step.name ?? ""))
    )
      return false;
    if (!seen || seen.cut) return true;
    if (!seen.withheld) return false;
    if (step.kind === "press" && !atPlace && /button/i.test(step.role)) return true;
    return seen.elements.some(({ role, name }) => {
      if (!name || !/button|menu ?item/i.test(role)) return false;
      const other = { ...facts, wrote: false, step: { kind: "press" as const, role, name } };
      return ownOutward(other, platform) && !opensDraft(other, platform);
    });
  }
  // A chat in a browser may give its message box any name; only the window's title tells.
  if (!BROWSERS.test(facts.appId) || (step.kind === "keys" && !step.name && draft?.address))
    return false;
  if (draft?.search && !draft.address) return false;
  if (step.kind === "keys") {
    // Closing a tab or finding the next match sends nothing; Alt+S does in some mail pages.
    const keys = normalizedKeys(step.combo ?? []);
    const sends = ["enter", "space", "spacebar"].some((key) => keys.includes(key));
    if (!sends && !/[\r\n]/.test(step.text ?? "") && keys.toSorted().join("+") !== "alt+s")
      return false;
  }
  const name = labelOf(facts).trim();
  // Any other button with a name was judged by it already; the address bar is not part of the page.
  if (
    step.kind === "keys"
      ? addressField(step.name)
      : name &&
        buttonAction(name) !== "send" &&
        !(step.kind === "press" && sendsLater(step.role, name))
  )
    return false;
  if (!ownOutward({ ...facts, appId: "messages", wrote: true }, platform)) return false;
  const seen = await view();
  if (!webMessenger(facts.appId, seen?.window.title ?? "")) return false;
  // Nothing was typed in this task: a button without a name matters only beside a waiting text.
  if (
    !draft?.text &&
    !draft?.target &&
    !ownOutward({ ...facts, appId: "messages", wrote: false }, platform)
  )
    return !!seen?.elements.some(
      (e) => FIELD_ROLE.test(e.role) && messageField(e.role, e.name) && e.value?.trim(),
    );
  const text = draft?.text?.trim() ?? "";
  // Text typed without naming the field may stand in the search or address field.
  return !seen?.elements.some(
    (e) =>
      (searchField(e.role, e.name) || addressField(e.name)) &&
      e.value?.trim() &&
      text &&
      e.value.includes(text),
  );
}

/** "Reply" beside a text that is already written may send it instead of opening a draft. */
async function besideText({ step }: OutwardFacts, view: OutwardStep["view"]) {
  if (step.kind === "keys") return false;
  const seen = await view();
  return (
    !seen ||
    !!seen.cut ||
    seen.elements.some(
      (e) =>
        WRITTEN.test(e.role) &&
        !searchField(e.role, e.name) &&
        (e.valueUnread || !!e.value?.trim()),
    )
  );
}

/** Words about a task cannot bind a recipient, amount or number of actions. Ask for each step. */
export async function askOutward(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  { app, facts: given, view, atPlace }: OutwardStep,
  signal: AbortSignal,
  check: SpokenCheck = {},
  origin: Origin = originOf(run),
): Promise<string | undefined> {
  const { local, context } = run;
  if (origin === "routine") return undefined;
  const others = origin === "others";
  const draft = drafts.get(context)?.get(app.id.toLowerCase());
  const ownFacts = {
    ...given,
    appId: outwardId(app),
    others: false,
    // What was typed into a search is no message; in a chat app it is not told apart.
    wrote:
      (!!draft && (!draft.search || messagingApp(outwardId(app)))) || given.wrote || continued(run),
    composed: !!draft?.target && composerField(draft.target.role, draft.target.name),
  };
  const facts = others ? { ...given, others } : ownFacts;
  if (!others && opensDraft(facts, local.deps.platform) && !(await besideText(facts, view)))
    return undefined;
  if (
    others
      ? !outward(facts, local.deps.platform)
      : !ownOutward(facts, local.deps.platform) &&
        !(await maySend(run, ownFacts, draft, view, atPlace))
  )
    return undefined;
  // Nobody is asked about a new line in a mail when the text it belongs in can be named. On Windows
  // `Text` only shows something.
  const named = (role: string) => role !== "Text" && breaksMailLine(facts.appId, facts.step, role);
  if (!others && facts.step.kind === "keys" && !facts.step.role && named("AXTextArea"))
    if ((await view())?.elements.some((e) => named(e.role) && !searchField(e.role, e.name)))
      return NAME_FIELD;
  if (!others && check.early) return SEPARATE;
  if (facts.step.kind === "keys") {
    const { combo, text, repeat } = facts.step;
    const plain = normalizedKeys(combo ?? []).filter(
      (key) => !/^(?:cmd|ctrl|shift|alt|option|fn|⌥|⇧)$/.test(key),
    );
    // The card shows the window before typing. A remote card cannot show private pending text.
    if (text !== undefined || (repeat ?? 1) > 1 || plain.length !== 1) return SEPARATE;
  }
  if (others && staysInside(facts)) return undefined;
  if (others && (losesWork(facts) === "look" || mayBeWindowButton(facts))) {
    const seen = await view();
    if (seen) {
      const web = webElements(seen.elements);
      if (goesBackTo(facts, seen, (at) => web.has(seen.elements[at]?.id ?? "")) === "window")
        return undefined;
    }
  }
  const step: Asked = { facts, ...(atPlace ? { atPlace } : {}) };
  const canRead = (seen: View | undefined) => {
    if (others) return seen ? readable(step, seen) : !!atPlace;
    if (!seen?.window.id.trim()) return false;
    if (messagingApp(outwardId(app))) return !!seen.window.title.trim();
    return readable(step, seen);
  };
  const spoken = others ? undefined : { typed: draft?.text, recipient: recipient(run) };
  for (let asked = 0; asked < QUESTIONS; asked++) {
    const before = await view();
    // A click at a place needs no control to be found again: they can say yes with nothing read, and
    // the card says so.
    if (!canRead(before)) return check.reference ? PERSON_SENDS : REFUSED.unreadable;
    // A foreground retry after a known non-delivery can use this step's yes on the same window.
    if (before && check.approved) {
      if (sameSpokenView(check.approved, before)) return undefined;
      check.approved = undefined;
    }
    // Re-entry after a pixel change or foreground retry shares the original question budget.
    if ((check.questions ?? 0) >= QUESTIONS) return REFUSED.changed;
    check.reference = undefined;
    if (!others && before && cannotBind(before, app)) {
      const reference = randomUUID();
      if (
        (await check.picture?.({
          app: app.id,
          window: before.window.id,
          reference,
          mode: "remember",
        })) !== "same"
      )
        return PERSON_SENDS;
      check.reference = reference;
    }
    if (check.reference || check.questions) check.questions = (check.questions ?? asked) + 1;
    // The step's own time stands still while the card is open.
    const answer = await forPerson(context.runId, () =>
      local.askOutward(
        context,
        prepared.call,
        (language) => card(language, app, facts, before, spoken),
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
    if (!now || !canRead(now)) return check.reference ? PERSON_SENDS : REFUSED.unreadable;
    // The yes is for this step on this content, and for nothing else.
    if (others ? stillShows(step, before, now) : sameSpokenView(before, now)) {
      if (!others) check.approved = now;
      return undefined;
    }
  }
  return REFUSED.changed;
}

function card(
  language: "zh" | "en",
  app: ComputerApp,
  facts: OutwardFacts,
  view: View | undefined,
  spoken?: Spoken,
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
  const message = spoken && view ? messageFields(view, app, spoken, zh) : undefined;
  const written = message ?? writtenIn(view);
  const named = deedOf(facts, step.kind === "keys" ? keyLabel(step) : labelOf(facts));
  // With an amount on the screen a "send" may be a payment.
  const priced =
    AMOUNT.test(title ?? "") ||
    view?.elements.some((e) => AMOUNT.test(e.name ?? "") || AMOUNT.test(e.value ?? ""));
  const deed = named === "send" && priced ? undefined : named;
  const nobody =
    message?.nobody ??
    (!!view && deed === "send" && !namesSomebody(title, app.name, written.fields));
  // Only what stands on the card is read out: an amount beside it was not told.
  const told = [title ?? "", ...written.fields.map(({ value }) => value)];
  const noAmount = !!view && deed === "pay" && !told.some((text) => AMOUNT.test(text));
  const unread = !view || !!view.partial || !written.all || nobody || noAmount;
  return {
    outward: {
      ...(deed ? { deed } : {}),
      ...(spoken ? { asked: true as const } : {}),
      ...(unread ? { partial: true as const } : {}),
      ...(written.fields.length ? { fields: written.fields } : {}),
    },
    title: zh
      ? `允许在${app.name}里${what}${keys ? ` ${keys}` : ""}？`
      : `Allow Pi Bot to ${what}${keys ? ` ${keys}` : ""} in ${app.name}?`,
    lead: spoken
      ? zh
        ? "发出去之前请你确认。只允许这一次；不点允许就不会发送。"
        : "Please confirm before this goes out. This allows it once; without a click on Allow it is not sent."
      : zh
        ? "这个任务不是你本人发起的，这一步可能会发送、提交、购买、删除或丢掉没保存的内容。只允许这一次；不回答就不会执行。"
        : "You did not start this task yourself, and this step may send, submit, buy or delete something, or throw unsaved work away. This allows it once; without an answer it is not done.",
    facts: [
      { kind: "program" as const, label: zh ? "应用" : "App", value: app.name },
      ...(title
        ? [
            {
              kind: "program" as const,
              label: zh ? "窗口" : "Window",
              value: spoken ? title : oneLine(title, 120),
            },
          ]
        : []),
      ...(nobody
        ? [
            {
              kind: "program" as const,
              label: zh ? "收件人" : "Recipient",
              value: spoken
                ? zh
                  ? "窗口里没有读到收件人，请先核对"
                  : "The window shows no recipient. Check it first."
                : zh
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
      ...(!spoken && view && !view.partial && !written.all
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
/** The text of a mail, where a click only puts the cursor. */
const PAGE = "page";

/** Plans resolve targets by name before dispatch. Bare clicks only have the screenshot to go by. */
export async function askBeforeStep(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: ComputerInput,
  app: ComputerApp,
  view: OutwardStep["view"],
  signal: AbortSignal,
  inPlan: boolean,
  check: SpokenCheck = {},
  origin: Origin = originOf(run),
): Promise<string | undefined> {
  const { context, local } = run;
  if (origin === "routine") return undefined;
  const others = origin === "others";
  const wroteIn = written.get(context) ?? new Set<string>();
  written.set(context, wroteIn);
  const draft = drafts.get(context)?.get(app.id.toLowerCase());
  const wrote = others ? wroteIn.has(app.id) : !!draft;
  let step: OutwardFacts["step"] | undefined;
  let web = true;
  if (input.tool === "pointer") {
    const { kind, x, y, to, screenshotId } = input.args;
    const picture = pictureOf(context, screenshotId);
    if (/click/i.test(kind)) {
      const at = thingAt(picture, x, y);
      if (!others) {
        const facts = {
          appId: app.id,
          web: at?.web ?? true,
          wrote,
          step: {
            kind: "press" as const,
            role: at?.role ?? (mailApp(outwardId(app)) && onPage(picture, x, y) ? PAGE : "button"),
            ...(at?.name ? { name: at.name } : {}),
          },
        };
        if (kind === "doubleClick") check.early = true;
        return askOutward(run, prepared, { app, facts, view, atPlace: !at }, signal, check, origin);
      }
      const facts = clickFacts(picture, { x, y }, app.id, wrote, at ? undefined : await view());
      if (kind === "doubleClick" && (!at || (facts && outward(facts)))) return SEPARATE;
      return facts && askOutward(run, prepared, { app, facts, view, atPlace: !at }, signal);
    }
    // A plan asks before it drags one named thing to another.
    if ((others && inPlan) || !to) return undefined;
    const name = check.target?.name ?? thingAt(picture, to.x, to.y)?.name;
    step = { kind: "drag", ...(name ? { toName: name } : {}) };
  } else if (others && inPlan) return undefined;
  else if (input.tool === "ui_action") {
    const { action, elementId, path } = input.args;
    if (others && (action === "setValue" || action === "select")) wroteIn.add(app.id);
    if (action === "menu") {
      web = false;
      step = { kind: "menu", path: path ?? [] };
    } else if (action === "press" && elementId !== undefined) {
      const known = check.target ?? shownElement(context, elementId);
      web = known?.web ?? true;
      step = {
        kind: "press",
        role: known?.role ?? "AXButton",
        ...(known?.name ? { name: known.name } : {}),
      };
    }
  } else if (input.tool === "keys") {
    const { elementId, text, combo, repeat } = input.args;
    if (others && text !== undefined) wroteIn.add(app.id);
    // A bare Return after a known composer can still send. Never infer a search exemption.
    const prior =
      !others && !messagingApp(outwardId(app))
        ? draft?.left
          ? undefined
          : draft?.target
        : undefined;
    const known =
      check.target ?? (elementId ? shownElement(context, elementId) : undefined) ?? prior;
    web = known?.web ?? !isLocalApp(app.id);
    step = {
      kind: "keys",
      ...(combo ? { combo } : {}),
      ...(repeat !== undefined ? { repeat } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(known ? { role: known.role, ...(known.name ? { name: known.name } : {}) } : {}),
    };
  }
  return (
    step &&
    askOutward(
      run,
      prepared,
      { app, facts: { appId: app.id, web, wrote, step }, view },
      signal,
      check,
      origin,
    )
  );
}
