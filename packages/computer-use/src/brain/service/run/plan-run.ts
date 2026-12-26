import { setTimeout as sleep } from "node:timers/promises";
import type { LocalToolResult } from "@pibot/agent";
import type { ComputerInput, ComputerPrepared, HostCall } from "@pibot/brain/kit";
import { PLAN_VERBS, personWords } from "@pibot/brain/kit";
import type {
  ComputerElement,
  HostComputerMethods,
  Result,
} from "@pibot/computer-use-contract/full";
import { isValue, sameAppId, tookValue } from "@pibot/computer-use-contract/full";
import { ChatAdditionsRepo, MessagesRepo, RunsRepo } from "@pibot/storage";
import type { ComputerExecutionRun } from "../../context.ts";
import { COMPUTER_NEEDS_CARD, STOPPED_BY_USER } from "../grants/computer-grants.ts";
import type { StepInput } from "../steps/computer-steps.ts";
import {
  type BoxLooked,
  boxesLooked,
  boxesUnreadText,
  boxHolds,
  boxLooked,
  boxNow,
  entryThere,
} from "./box-state.ts";
import { brokenAfterDelivery, noteBrokenAfter } from "./broken-after.ts";
import {
  ALERT_NODES,
  actsElsewhere,
  baselineOf,
  listsWindows,
  loading,
  nameFieldText,
  onePage,
  outsideItsList,
  readsShown,
  shownElement,
  shownInRun,
  treeChanges,
  type Viewed,
  viewedLast,
  viewLines,
  wasThere,
  webElements,
  windowsListed,
} from "./computer-observe.ts";
import {
  type AppDialog,
  AT_END_EN,
  AT_END_ZH,
  fileTypeNote,
  incomplete,
  isFinder,
  isPanel,
  maybeHiddenText,
  OLD_TEXT_EN,
  OLD_TEXT_ZH,
  oldTextNote,
  opensPanel,
  ownWindow,
  PRESS_TAKES_NO_VALUE,
  REPLACES_ALL,
  scrollKeys,
  selectedOnlyText,
  tellDialogs,
  toldDialogs,
  toldPanel,
  toldPanelWindow,
  tookText,
  treeText,
  untrusted,
  windowIdText,
  wrongChoiceText,
} from "./computer-text.ts";
import { dropPoint, gripPoint } from "./drop-point.ts";
import { askOutward, asksOwn, viewOf } from "./outward-ask.ts";
import { dragResult, pictureFrom } from "./picture-places.ts";
import { closingVerdict, renamedItem } from "./plan-closing.ts";
import {
  breaksMailLine,
  isLocalApp,
  isMenuShortcut,
  normalizedKeys,
  type OutwardFacts,
  onlyTells,
  outward,
  outwardRefusal,
  savesByKeys,
} from "./plan-outward.ts";
import { answers, type PadKey, padKey } from "./plan-pad.ts";
import {
  type Entry,
  entryOf,
  isNameOf,
  maybeNameBox,
  type NameBox,
  NOT_SETTABLE,
  nameAfter,
  nameBoxOf,
  nameNow,
  namesBeside,
  RENAME_MENUS,
  renamed as renamedTo,
  TAKES_KEYS,
  taken,
  withoutType,
} from "./plan-rename.ts";
import {
  besideEntry,
  besideEntryText,
  DIALOG_LINE,
  foundByName,
  isEntry,
  matchTarget,
  openDialogs,
  type PlanTarget,
  sinceRead,
  spareValueText,
  stillThere,
} from "./plan-target.ts";
import { pastesItem, unfinishedIn } from "./plan-unfinished.ts";
import {
  afterSave,
  changedSettings,
  keepsBackNow,
  looksUp,
  quietAfterSave,
  SETTING,
  saveSentText,
  savesDocument,
  saysNothingSent,
  type Touched,
  unsavedChange,
} from "./plan-unsaved.ts";
import { notePress, SLOW_APP_MS } from "./slow-press.ts";
import {
  CLOSING_MS,
  countdown,
  forPerson,
  STEP_LEAST_MS,
  STEP_MS,
  TookTooLong,
  within,
} from "./time-limit.ts";

type Host = HostCall<typeof HostComputerMethods>;
type Tree = Extract<Result<typeof HostComputerMethods, "host.computer.uiTree">, { ok: true }>;
type UiActionArgs = Extract<ComputerInput, { tool: "ui_action" }>["args"];
export type PointerArgs = Extract<ComputerInput, { tool: "pointer" }>["args"];
/** `pointer`: a place on a screenshot, only for a pointer call that carries its own check. */
type PlanStep = NonNullable<UiActionArgs["actions"]>[number] & { pointer?: PointerArgs };
type BatchArgs = Omit<UiActionArgs, "actions"> & { actions?: PlanStep[] };
export type PlanArgs = BatchArgs & { actions: PlanStep[] };
type Step = NonNullable<BatchArgs["actions"]>[number];
type View =
  | {
      text: string;
      images?: LocalToolResult["images"];
      tree?: Tree;
      read?: Tree;
      window?: string;
      dialogs?: AppDialog[];
      panels?: AppDialog[];
      from?: string;
      selected?: string;
    }
  | undefined;

/** A plan the model is still writing: its steps arrive while earlier ones already run. */
export interface PlanSource {
  /** Grows until `ended()`. */
  readonly steps: Step[];
  /**
   * Whether step `index` may run now. A step waits until a later acting step is known or the call
   * is complete, so the last acting step and everything outward never run before the whole plan
   * is known and passed the call's own gate. False: there is no such step.
   */
  ready(index: number, signal: AbortSignal): Promise<boolean>;
  ended(): boolean;
  closing(): string | undefined;
  unread(): number | undefined;
  /** The reply broke off, or the finished call is not what was read while it was written. */
  failure(): { zh: string; en: string; dropped?: true } | undefined;
  /** Before a step is handed over, and before the window is shown: the model must hear of this plan. */
  tell(): void;
  told(): boolean;
}

/** How a plan follows one of its steps through the ordinary single-step code. */
export interface PlanHooks {
  watch(host: Host): Host;
  /** A target resolved inside the plan may never have been shown to the model by id. */
  target?: { role: string; name?: string | undefined };
  waited?(ms: number): void;
  onSend?(advice: string): void;
  /** The step runs before the model finished writing the plan. */
  early?: boolean;
  label(row: StepInput): StepInput;
  /** A button went out again after the person's yes; what the model has to know about it. */
  repeated?(text: string): void;
}
type RunStep = (
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: ComputerInput,
  signal: AbortSignal,
  /** Absent for a read of its own, which is an ordinary step. */
  plan?: PlanHooks,
) => Promise<LocalToolResult>;

/** Delete or backspace and nothing else: no text, no command key. */
const deletesLetters = (step: { text?: string; combo?: readonly string[] }) =>
  step.text === undefined &&
  !!step.combo?.length &&
  step.combo.every((key) => /^(?:delete|del|backspace|forwarddelete|⌫)$/i.test(key));

/** Acting time of a whole plan; waiting for the person's answer to a card does not count. */
const PLAN_MS = 60_000;
const WAIT_MS = 5_000;
/** How long a named element may take to appear after the step before it. */
const APPEAR_MS = 1_500;
const POLL_MS = 200;
/**
 * A wait ends before its time once the window has been unchanged this long and shows no sign of
 * work: the time a named element gets to appear after a step.
 */
const QUIET_MS = APPEAR_MS;
/** An app that takes longer than this to answer a read is busy, whatever its window shows. */
const BUSY_ANSWER_MS = 1_000;
const AFTER_CHANGE_MS = 100;
/** What a page puts up in answer to a change is there by then, a bar with its save button too. */
const ANSWERS_MS = 700;
const DRAG_SHOWS_MS = 1000;
/** How long pasted text may take to show before a step that builds on it is held back. */
const PASTE_SHOWS_MS = 1_500;
/** Values are cut here in a read: what was added behind it does not show. */
const VALUE_CUT = 500;
/** How long a window has to stand still for a wait that names nothing. */
const STILL_MS = 400;
/** The same for a window without a page that already shows what the step before the wait did. */
const REST_MS = 150;
/** A timer can end a little early, and a rest that is a hair too short costs one more read. */
const REST_SPARE_MS = 10;
/** A question answered faster than this left the person no time to touch the app. */
const ANSWERED_MS = 1_000;
const WHOLE_NODES = 1_000;
/** A read answers for the window this long, and only while nothing was done. */
const FRESH_MS = 1_000;
const READ_MAX = 5;
/** Each saved look can be switched off on its own, to compare with and without it. */
const saves = (name: string) => process.env[`PIBOT_COMPUTER_${name}`] !== "0";
/** One whole read finds an element and is also the picture from before the step. */
const SHARED_LOOK = saves("SHARED_LOOK");
/** No second rest after a press whose effect was already seen. */
const ONE_REST = saves("ONE_REST");
/** The look after the last press, once at rest, also serves the end of the plan. */
const LAST_LOOK = saves("LAST_LOOK");
/** How long to wait before looking again for something that is about to appear or close. */
const SOON_MS = saves("SHORT_POLL") ? 100 : POLL_MS;
/** Of an element read by id, with what it holds. */
const READ_INSIDE = 40;
const READ_CHARS = 300;

/** The steps that can press a button; the host holds these back for the person. */
const PRESSES = new Set(["host.computer.uiAction", "host.computer.pointer", "host.computer.keys"]);
/** How long a box that was not on gets before a check after a press looks again. */
const BOX_AGAIN_MS = 300;
const PASSIVE = new Set<Step["action"]>(["wait", "check", "read"]);
const CHANGES_WINDOW = new Set<Step["action"]>([
  "press",
  "select",
  "showMenu",
  "menu",
  "open",
  "drag",
]);
/** The system's own windows for signing in and for calls, which may not say what they are. */
const CODE_APPS =
  /securityagent|authenticationservices|coreauth|loginwindow|credentialui|consent\.exe|logonui|polkit|gcr-prompter|facetime|phone|dialer|linphone/i;
const CHOICE = /pop ?up|combo/i;
const FIELD = /text ?(?:field|area|box)|search ?field|^edit$|entry/i;

const COMMAND_KEY = /^(?:cmd|ctrl|alt|option|opt|⌥|meta|super|win)$/;
/** Copying, pasting, undoing and selecting all stay in their window. */
const EDITS = /^(?:cmd|ctrl)\+(?:shift\+)?[acvxyz]$/;
/** Whether a step can open, close or raise a window: not one that only fills in, selects or moves. */
const movesWindows = (step: Step) =>
  !!step.pointer ||
  /^(?:open|press|menu|showMenu|drag)$/.test(step.action) ||
  (step.action === "keys" &&
    !EDITS.test(normalizedKeys(step.combo ?? []).join("+")) &&
    (/[\n\r]/.test(step.text ?? "") ||
      normalizedKeys(step.combo ?? []).some(
        (key) =>
          COMMAND_KEY.test(key) || /^(?:enter|return|space|spacebar|escape|esc|f\d+)$/.test(key),
      )));

/** Whether a step needs an item to be open: not one that copies or opens the selection, or only looks. */
const needsOpen = (step: Step | undefined) =>
  step !== undefined &&
  step.action !== "check" &&
  step.action !== "read" &&
  !(
    step.action === "keys" &&
    step.text === undefined &&
    step.combo?.length === 2 &&
    /^(?:cmd|command|meta)$/i.test(step.combo[0] ?? "") &&
    /^(?:c|o|down)$/i.test(step.combo[1] ?? "")
  );

/**
 * Whether the steps after a press that only selected mean the selection itself: Return with a new
 * name typed after it renames the selected item. Return alone, a paste, a wait or a named target
 * may have been written for the open folder, and nothing that deletes goes on from here.
 */
const renamesSelected = (
  next: Step | undefined,
  after: Step | undefined,
  then: Step | undefined,
) => {
  if (next?.action !== "keys" || !isReturn(next) || (next.repeat ?? 1) > 1) return false;
  if (next.elementId !== undefined || next.target) return false;
  const typed = after?.action === "keys" && isSelectAll(after) ? then : after;
  return (
    typed?.action === "keys" &&
    !!typed.text?.trim() &&
    typed.elementId === undefined &&
    !typed.target &&
    (typed.combo === undefined || isReturn({ ...typed, text: undefined }))
  );
};
const isSelectAll = (step: Step) =>
  step.text === undefined &&
  step.combo?.length === 2 &&
  /^(?:cmd|command|meta)$/i.test(step.combo[0] ?? "") &&
  /^a$/i.test(step.combo[1] ?? "");
/** A step that puts something somewhere: a paste, a drag, or a click at a place. */
const moves = (step: Step) =>
  step.action === "drag" ||
  !!step.pointer ||
  !!step.combo?.some((k) => k.toLowerCase() === "v") ||
  /^(?:paste|move items?|粘贴|貼上|移动|搬移)/i.test(step.path?.at(-1) ?? "");
/** Rows and what is in them: things a window lists, not texts it displays. */
const ITEM_ROLE =
  /^(?:AX(?:Cell|Row|OutlineRow)|DataItem|ListItem|list item|table cell|table row)$/i;
const LIST_ROLE = /^AX(?:Outline|Table|List|Browser|Grid|CollectionList)$/;

const PASTE_UNSEEN = [
  `（已发出，但窗口没有任何变化：看不出粘贴进了内容，不能当作已粘贴；它可能稍后才出现：先 wait 一两秒，再重新看目标里有没有。确实没有时：知道文字就用 setValue 写入，${REPLACES_ALL.zh}；不知道就先点一下那个输入框再粘贴）`,
  ` (it was sent, but nothing in the window changed: whether anything was pasted cannot be seen, so do not count it as pasted. It may still appear: wait a second or two, then look at the target again. If it is not there even then: write the text with setValue if you know it, else click into that field and paste again; ${REPLACES_ALL.en})`,
] as const;
const isPaste = (step: Step) =>
  step.action === "menu"
    ? pastesItem(step.path?.at(-1))
    : !!step.combo?.some((k) => /^(?:cmd|command|meta|ctrl|control|super)$/i.test(k)) &&
      step.combo.at(-1)?.toLowerCase() === "v";

const isReturn = (step: Step) =>
  step.text === undefined &&
  step.combo?.length === 1 &&
  /^(?:return|enter|↩)$/i.test(step.combo[0] ?? "");

const MOVES_ONLY =
  /^(?:(?:shift\+)?(?:(?:tab|left|right|up|down|page_?up|page_?down|home|end)(?:\+|$))+|(?:cmd|ctrl)\+a)$/;

/**
 * A name as a report shows it. It comes from the page, which could write a line of the report
 * into it ("3/3 ✓ press …"): no line break, and no quote to close the name with.
 */
const shownName = (name: string | undefined) =>
  (name ?? "").replace(/[\s\u0085]+/g, " ").replace(/["“”「」]/g, "'");
const plain = (text: string | undefined) =>
  (text ?? "").normalize("NFC").replace(/\s+/g, " ").trim();

/** Ends the plan; everything before it stands, nothing after it runs. */
/** How long the field for a name may take to open, and the list to show the new name. */
const RENAME_MS = 1_200;

class PlanStop extends Error {
  constructor(
    readonly zh: string,
    readonly en: string,
    /** The host's own word for why it refused. */
    readonly detail?: string,
  ) {
    super(en);
  }
}

/** Clear now, but not in what the plan was written from. */
const NOT_AS_PLANNED = {
  several: [
    "写计划时看到的界面里有不止一个同名元素，现在只剩这一个，不能确定它就是要的那个，所以这一步没有执行。看下面现在的界面，用 elementId，或加 within 说明是哪一项的",
    "the window the plan was written from had more than one element of this name, and only this one is left now; that does not make it the one you meant, so this step was not run. Go by the view below and use elementId, or say with within which item it belongs to",
  ],
  other: [
    "现在叫这个名称的，已经不是写计划时看到的那个元素，所以这一步没有执行。看下面现在的界面，用 elementId 指明",
    "what has this name now is another element than the one the plan was written for, so this step was not run. Go by the view below and name it by elementId",
  ],
} as const;

const NOT_MATCHED = {
  not_found: ["没有找到这个名称的元素", "no element has this exact name"],
  ambiguous: [
    "有多个同名元素，加 within 或 role 区分，或用 elementId",
    "several elements have this name; add within or role, or use elementId",
  ],
  read_incomplete: [
    "界面没读全，不能确定只有一个同名元素；用 elementId",
    "the window was not read completely, so the match may not be the only one; use elementId",
  ],
  secure: ["这是密码框", "it is a password field"],
} as const;
const NOT_OUTWARD = {
  outward_needs_prior_read: [
    "会产生后果的步骤要先读过界面再做",
    "a step with consequences needs the window read first",
  ],
  outward_after_missed_check: ["前面的核对没有通过", "an earlier check did not pass"],
  outward_after_unconfirmed_write: [
    "前面填写的内容没能核对成功；先看一眼界面，字段里确实是写入的内容再单独执行这一步；是空的就重新填",
    "what was filled in before could not be confirmed; look at the window and send this step on its own if the fields hold what was written; fill them in again if they are empty",
  ],
  outward_must_be_last: [
    "发送、购买、提交、删除这类步骤（或认不出的按钮）必须是计划里的最后一个动作",
    "sending, buying, submitting, deleting (or a button that is not recognised) must be the last acting step of a plan",
  ],
} as const;

/**
 * Runs a ui_action batch: several steps from one model call. Every acting step goes through the
 * single-step code (`single`) with its own gate, grant card, foreground question, field guard,
 * password check, takeover check, audit line and step row, all evaluated when that step runs.
 * What this adds is only order: finding named elements, waiting, checking, and stopping. Text read
 * from a page is returned to the model and never decides what a later step does.
 */
export async function executePlan(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  args: BatchArgs,
  signal: AbortSignal,
  single: RunStep,
  view: (
    app: string,
    window: string | undefined,
    whole: {
      nodes?: number;
      have?: Tree;
      sheetNamed?: boolean;
      expected?: (dialog: AppDialog) => boolean;
      opener?: boolean;
      scrolled?: boolean;
      follow?: boolean;
      chosen?: string;
    },
  ) => Promise<View>,
  source?: PlanSource,
): Promise<LocalToolResult> {
  const zh = run.context.language === "zh";
  let end: ReturnType<typeof countdown> | undefined;
  let giveUp: (error: unknown) => void = () => {};
  const late = new Promise<never>((_resolve, reject) => {
    giveUp = reject;
  });
  const trail: Trail = {
    report: [],
    closing() {
      end ??= countdown(run.context.runId, CLOSING_MS, signal);
      end.expired.catch(giveUp);
      return end.signal;
    },
  };
  try {
    return await Promise.race([
      runPlan(trail, run, prepared, args, signal, single, view, source),
      late,
    ]);
  } catch (error) {
    if (end?.over() && !signal.aborted)
      return {
        text: `${zh ? "计划的步骤结果如下，但最后看界面没有等到结果，已经停止等待。打勾的步骤不要重做；先看一次界面再继续" : "The steps went as listed, but the look at the window afterwards did not come back and is no longer waited for. Do not repeat the ticked steps; look at the window once before going on"}\n${untrusted}\n${trail.report.join("\n")}${trail.left?.length ? `\n${zh ? "未执行" : "Not run"}: ${trail.left.join(", ")}` : ""}`,
        isError: true,
      };
    // Its steps are done; only the look at the end failed. A bare error would have them redone.
    if (signal.aborted || trail.sent === undefined) throw error;
    noteBrokenAfter(run, "ui_action", error);
    return {
      text: brokenAfterDelivery(
        run.context.language,
        true,
        `\n${untrusted}\n${trail.report.join("\n")}`,
      ),
      isError: true,
    };
  } finally {
    end?.stop();
  }
}

type Write = { app: string; role: string; name?: string | undefined; text: string };
/** What the plans of a run wrote into fields, for the closing sentence of a later one. */
const wroteInRun = new WeakMap<object, Write[]>();
const WRITES_KEPT = 200;

/** The entry each run selected last on its own, and whether it was told that a select replaces. */
const picks = new WeakMap<object, { app: string; id: string; name?: string; told: boolean }>();
/** A role that stands for something which opens as a whole. */
const PANEL_ROLE = /window|sheet|dialog|panel/i;

/** What a plan has done so far, kept outside it for when it breaks. */
interface Trail {
  report: string[];
  /** Starts the time for the look and the checks at the end. */
  closing(): AbortSignal;
  /** Index of the last step whose input reached the app. */
  sent?: number;
  /** Index of the last step that was handed over, whatever became of it. */
  handed?: number;
  /** The steps that were not run, when the plan stopped before its end. */
  left?: readonly string[];
}

async function runPlan(
  trail: Trail,
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  args: BatchArgs,
  outer: AbortSignal,
  single: RunStep,
  view: (
    app: string,
    window: string | undefined,
    whole: {
      nodes?: number;
      have?: Tree;
      sheetNamed?: boolean;
      expected?: (dialog: AppDialog) => boolean;
      opener?: boolean;
      scrolled?: boolean;
    },
  ) => Promise<View>,
  source?: PlanSource,
): Promise<LocalToolResult> {
  const { local, context } = run;
  const chosen = (app: string) => local.computerGrants.appChoices.boundId(context, app) ?? app;
  args = { ...args, app: chosen(args.app) };
  /** The call's own, narrowed by the time limit of the step that runs. */
  let signal = outer;
  /** A step was given up; if it still goes on somewhere, it sends nothing more. */
  let over = false;
  const zh = context.language === "zh";
  const steps = source?.steps ?? args.actions ?? [];
  const whole = () => !source || source.ended();
  const closingOf = () => (source ? source.closing() : args.closing);
  const { report } = trail;
  /** The window as the model saw it when it wrote the plan. */
  const atStart = baselineOf(context, args.app);
  /** All it had been shown by then, by app: a target has to be clear in that as well. */
  const plannedOn = readsShown(context);
  const windows = new Map<string, string>();
  /**
   * By app, when the plan names no window: the one its steps belong in. That is the one the model
   * looked at last, and later the one the plan itself went on in; `at`: the step that settled it.
   */
  const belongs = new Map<string, Viewed & { openings: number; at: number }>();
  /** The same app can be called by its name and by its id. */
  const placeOf = (app: string) => key(appIdOf(app));
  /** Windows that were there when the plan last looked: no step after that opened them. */
  const there = new Set<string>();
  /** Apps of which the plan got all windows: only then is one it did not see before a new one. */
  const listed = new Set<string>();
  /** How many steps so far can have opened, closed or raised a window. */
  let openings = 0;
  const readBefore = new Map<string, boolean>();
  const meant = new Set<string>();
  /** `whole`: it replaced what the field held, so the field holds this and nothing else. */
  const writes: { app: string; role: string; name?: string; text: string; whole?: boolean }[] = [];
  const sure: { app: string; role: string; name: string | undefined; text: string }[] = [];
  /** A name was put into the box for renaming an entry, and the list has not shown it yet. */
  let nameTyped: { app: string; box: NameBox; field: Found; wanted: string[] } | undefined;
  /** The step whose Return went out together with the name typed before it. */
  let returnSent = -1;
  /** Names a list showed after their box had closed. */
  const namesSeen: string[] = [];
  /** Names typed before the box of another entry was opened: nothing says what became of them. */
  const namesLost: string[] = [];
  // Values set since the last step of any other kind; undefined: set twice, or two elements of one
  // name. Reading one of these back tells the model nothing it did not write itself.
  const setHere = new Map<string, { id: string; value: string } | undefined>();
  const setKey = (app: string, e: { role: string; name?: string }) =>
    JSON.stringify([key(app), e.role, e.name]);
  let wrote = false;
  // The field the last step focused: keys that name none go there, and are checked as if they did.
  let focused: { app: string; field: Found } | undefined;
  // Text went to a place that cannot be read back afterwards; nothing outward follows it.
  let unprovable = false;
  /** The step that typed the only such text, when the focused field was read back holding it. */
  let readBackAt: number | undefined;
  // For the closing sentence: what is known to be true after the last acting step.
  const onRunner = !!context.runWorkplace?.boundary.location?.target.startsWith("runner:");
  const lastActing = () => steps.findLastIndex((step) => !PASSIVE.has(step.action));
  const evidence = {
    checked: [] as string[],
    /** What checks since the last acting step showed. */
    results: [] as string[],
    acted: [] as string[],
    places: new Set<string>([args.app]),
    unproven: [] as string[],
    /** Boxes no read could tell the state of when a form went out. Nothing seen later settles it. */
    boxesUnread: [] as string[],
    movedUnchecked: false,
    keyUnseen: false,
    /** The same for the last acting step, which the last look at the window can still show. */
    lastKeyUnseen: false,
    counted: false,
    readForModel: false,
    /** A read looked again at what was set. It vouches only until something else is done. */
    reread: false,
    outward: false,
    checkAfter: false,
  };
  /** Text fields that were filled before the step that sends the form. */
  let filledBefore: { name: string; value: string }[] = [];
  /** What earlier plans of this run wrote. */
  const wroteEarlier = wroteInRun.get(context) ?? [];
  /** The form as it was read right before it was sent. */
  let sentForm: Tree | undefined;
  let beforeLast: { app: string; view: Awaited<ReturnType<typeof snapshot>> } | undefined;
  let unseen:
    | {
        index: number;
        app: string;
        id: string;
        what: string;
        at: number;
        before: Awaited<ReturnType<typeof snapshot>>;
      }
    | undefined;
  /** The app's own Save, which most apps answer with nothing at all, and the window before it. */
  let saveGiven:
    | { index: number; app: string; before: NonNullable<Awaited<ReturnType<typeof snapshot>>> }
    | undefined;
  /** A paste whose result this window does not let anybody read, until something shows it. */
  let unreadPaste:
    | {
        index: number;
        app: string;
        before: NonNullable<Awaited<ReturnType<typeof snapshot>>>;
        at: number;
      }
    | undefined;
  /** The step whose keys were the shortcut that saves, and which no open sheet took. */
  let saveSent = -1;
  let waited = 0;
  /** The step being run may buy, send or submit. */
  let sending = false;
  let acted = args.app;
  /** A paste after which a complete read of the window showed nothing new. */
  let unseenPaste:
    | {
        index: number;
        app: string;
        before: NonNullable<Awaited<ReturnType<typeof snapshot>>>;
        at: number;
      }
    | undefined;
  /** The last step that pasted, dragged or clicked at a place. */
  let movedAt: number | undefined;
  // What the last acting step's own tool said about it.
  let told = "";
  /** What the last drag was seen to do. */
  let dragSaid = "";
  /** What to say about a button that went out again after the person's yes. */
  let repeat: { text: string; index: number } | undefined;
  let sendAdvice: string | undefined;
  /** The step just carried out was seen to have done nothing of what it was for. */
  let failed = false;
  /** The last read of each app, for the dialogs in it. */
  const looked = new Map<string, { from: string; dialogs: readonly AppDialog[]; tree?: Tree }>();
  const noteLooked = (app: string, seen: Tree) =>
    looked.set(key(app), { from: seen.window.id, dialogs: seen.dialogs ?? [], tree: seen });
  /** The sheet that is open was named in the plan's own report. */
  let sheetNamed = false;
  /** Windows of their own the model was told of before this plan: it was written knowing them. */
  const toldBefore = toldDialogs(context);
  /** The plan itself speaks of it: waits for it, checks it or presses one of its buttons. */
  const planned = (d: AppDialog) =>
    steps.some((s) =>
      [s.title, s.contains, s.target?.name, s.target?.within].some((name) => {
        const wanted = plain(name).toLowerCase();
        return (
          wanted !== "" &&
          ([d.title, ...d.buttons].some((text) => plain(text).toLowerCase() === wanted) ||
            (wanted.length > 3 && plain(d.text).toLowerCase().includes(wanted)))
        );
      }),
    );
  /** A step so far can have opened a panel to fill in. */
  const opener = () =>
    steps
      .slice(0, next + 1)
      .some((s) => opensPanel(s.combo) || /^(?:press|menu|doubleClick)$/.test(s.action));
  /** A panel the plan opened or the model was told of: no news, though nothing is done while it is open. */
  const ownPanel = (app: string, from: string, d: AppDialog) =>
    isPanel(d) && (opener() || toldPanel(context, app, from, d));
  /** Alerts and dialogs next to the window the plan works in that nobody planned for. */
  const alerts = (app: string, known = false) => {
    const seen = looked.get(key(app));
    return (seen?.dialogs ?? []).filter(
      (d) =>
        ownWindow(d) &&
        d.window !== seen?.from &&
        (known ||
          ((!d.window || !toldBefore.has(d.window)) && !ownPanel(app, seen?.from ?? "", d))) &&
        !planned(d),
    );
  };
  const started = performance.now();
  const say = (z: string, e: string) => (zh ? z : e);
  /**
   * A step that names no app belongs where the plan has moved to: after "focus the note in
   * TextEdit" a cmd+a is meant for TextEdit. An id says itself which app it is from, and a place
   * on a screenshot belongs to that picture.
   */
  const appOf = (step: Step): string => {
    if (step.app !== undefined) return chosen(step.app);
    if (step.elementId !== undefined || step.pointer) return args.app;
    // The last acting step that says where it acts: by naming an app, or by an id of the plan's own.
    const last = steps
      .slice(0, Math.max(steps.indexOf(step), 0))
      .findLast(
        (s: PlanStep) =>
          !PASSIVE.has(s.action) && (s.app !== undefined || s.elementId !== undefined || s.pointer),
      );
    return chosen(last?.app ?? args.app);
  };
  const key = (app: string) => app.toLowerCase();

  const halt = () => {
    const broken = source?.failure();
    if (broken) throw new PlanStop(broken.zh, broken.en);
    signal.throwIfAborted();
    if (over) throw new PlanStop("这一步已经放弃", "this step was given up");
    if (local.computerGrants.stoppedByUser(context.runId))
      throw new PlanStop(STOPPED_BY_USER, STOPPED_BY_USER);
    // "Wait", "hold on": the plan ends here instead of going on by itself once it is lifted.
    // Speech being heard is no such request: a cough must not cost the plan (`talking`).
    const now = local.computerGrants.runs.map.get(context.runId);
    if (now?.paused && !now.pausedByVoice)
      throw new PlanStop(
        "用户让暂停，计划停在这里",
        "the person asked to pause, so the plan stopped here",
      );
  };
  const paused = () => {
    const now = local.computerGrants.runs.map.get(context.runId);
    return !!now && ((now.paused && !now.pausedByVoice) || !!now.pausedBy);
  };
  /** The last thing asked of the host, when that was a read of a whole window; see `onHand`. */
  let lastWhole: { app: string; window?: string; tree: Tree; at: number } | undefined;
  const access = () => {
    lastWhole = undefined;
    const host = local.computerHost(context);
    const token = local.computerGrants.token(context.runId);
    if (!host || !token) throw new PlanStop("操作授权已失效", "the computer grant is gone");
    return { host, token };
  };
  /** The last whole read of each app, and the one before its last action: together, what that did. */
  const latest = new Map<string, { tree: Tree; at: number }>();
  const priors = new Map<string, Tree | undefined>();
  /** The window that took the last step, when that was a shortcut or menu item. */
  let tookIt: string | undefined;
  /** The window the model saw the last step's element in; not for the button of an alert. */
  let meantFor: string | undefined;
  /** The entry of a list the last acting step selected. */
  let choice: string | undefined;
  let picked:
    | { app: string; id: string; name?: string; over?: { id: string; name: string } }
    | undefined;
  /** Settings this plan changed, by app: the window before the first one, and what was pressed since. */
  const settings = new Map<
    string,
    { app: string; before: Tree | undefined; changed: Touched[]; pressed: Touched[]; at: number }
  >();
  const look = async (
    app: string,
    options: { filter?: string; settle?: boolean; naming?: boolean } = {},
  ) => {
    const { host, token } = access();
    const window = windows.get(key(app));
    const at = performance.now();
    const seen = await host.call(
      "host.computer.uiTree",
      {
        token,
        app,
        ...(window ? { window } : {}),
        ...(options.filter ? { filter: options.filter } : { maxNodes: WHOLE_NODES }),
        // Keeps the ids the model already has; the values are read afresh either way.
        settle: { intervalMs: 50, budgetMs: options.settle ? 1_200 : 0 },
        ...(options.naming ? { naming: true as const } : {}),
        ...(options.filter ? {} : { newWindow: true as const }),
      },
      signal,
    );
    if (seen.ok) noteLooked(app, seen);
    if (seen.ok && !options.filter) {
      latest.set(key(app), { tree: seen, at: performance.now() });
      lastWhole = { app: key(app), ...(window ? { window } : {}), tree: seen, at };
    }
    return seen;
  };
  const tree = async (app: string, options?: Parameters<typeof look>[1]): Promise<Tree> => {
    const seen = await look(app, options);
    if (!seen.ok) {
      // As a single call answers: with the windows there are, so that the next call can name one.
      const open = seen.code === "window_not_found" && seen.windows?.length ? seen.windows : [];
      const listed = open.length ? local.deps.redactor.redact(JSON.stringify(open)) : "";
      throw new PlanStop(
        `读不到界面（${seen.code}）${listed && `。没有找到要操作的窗口；这个应用打开的窗口：${listed}。是其中一个的话，把它的 id 作为 window`}`,
        `the window could not be read (${seen.code})${listed && `. The window it was for was not found; the app's open windows: ${listed}. If it is one of these, pass its id as window`}`,
      );
    }
    return seen;
  };
  // Whole reads taken since the last action, one per app: what the window shows after it. Only
  // reads with the same window and limits `look` uses get in, so using one is never less than
  // reading again. Anything done, asked or waited for empties it.
  const reads = new Map<string, { tree: Tree; at: number }>();
  const keep = (app: string, seen: Tree) =>
    reads.set(key(app), { tree: seen, at: performance.now() });
  const kept = (app: string, settled = false) => {
    const held = reads.get(key(app));
    if (!held || performance.now() - held.at >= FRESH_MS) return undefined;
    return settled && !held.tree.settled?.stable ? undefined : held.tree;
  };
  /** The whole window after the last action, for the end of the plan; at rest when asked. */
  const after = async (app: string, settled = false) => {
    const held = kept(app, settled);
    if (held) return held;
    const seen = await look(app, { settle: settled });
    if (seen.ok) keep(app, seen);
    return seen;
  };
  /** The window as text, to tell whether anything changed while a question was open. */
  const snapshot = async (app: string, settle = false) => {
    const seen = await look(app, { settle }).catch(() => undefined);
    signal.throwIfAborted();
    return seen?.ok ? linesOf(seen) : undefined;
  };
  const linesOf = (seen: Tree) => ({
    id: seen.window.id,
    tree: seen,
    lines: treeText(seen.elements).split("\n"),
  });
  /**
   * A whole read that nothing came after: no step, no card, no wait, not even another question to
   * the host. Then reading again could only repeat it. Complete reads only.
   */
  const onHand = (app: string): Tree | undefined => {
    if (!SHARED_LOOK || !lastWhole || lastWhole.app !== key(app) || paused()) return undefined;
    if (lastWhole.window !== windows.get(key(app))) return undefined;
    if (performance.now() - lastWhole.at >= FRESH_MS) return undefined;
    return lastWhole.tree.truncated ? undefined : lastWhole.tree;
  };
  const unchanged = async (app: string, before: Awaited<ReturnType<typeof snapshot>>) => {
    return same(before, await snapshot(app));
  };
  const same = (
    before: Awaited<ReturnType<typeof snapshot>>,
    now: Awaited<ReturnType<typeof snapshot>>,
  ) => {
    if (!before || !now || before.id !== now.id) return false;
    const { added, removed } = treeChanges(before.lines, now.lines);
    return !added.length && !removed.length;
  };

  /**
   * The same, for an answered card about a step on this element of a web page. A browser can list the
   * pages of its other tabs as well, and those change by themselves. So the page with the element and
   * all that is around the pages count, and the element has to be the same one. An element that is
   * not in exactly one page gets no such reading: then every change counts.
   */
  const sameFor = async (
    app: string,
    before: Awaited<ReturnType<typeof snapshot>>,
    elementId: string | undefined,
  ) => {
    const now = await snapshot(app);
    if (same(before, now)) return true;
    if (!before || !now || !elementId || before.tree.window.title !== now.tree.window.title)
      return false;
    const was = onePage(before.tree.elements, elementId);
    const is = onePage(now.tree.elements, elementId);
    if (!was || !is || was.page.id !== is.page.id) return false;
    const alike = (a: ComputerElement, b: ComputerElement) =>
      a.role === b.role && a.name === b.name && a.value === b.value;
    if (!alike(was.page, is.page) || !alike(was.element, is.element)) return false;
    const lines = (elements: ComputerElement[]) => treeText(elements).split("\n");
    const { added, removed, hidden } = treeChanges(lines(was.rest), lines(is.rest));
    // A value that is gone may only be held back, but a form that was emptied looks just the same.
    return !added.length && !removed.length && !hidden;
  };

  /** Something named is no longer there: a sentence saying so needs a look of its own, later. */
  const lostNames = (before: Tree, now: Tree) => {
    const names = new Set(now.elements.map((e) => e.name));
    return before.elements.some((e) => e.name && !names.has(e.name));
  };
  /**
   * A field holds something new, or a list only gained entries. In a window that is not read whole
   * other changes prove nothing: they may be a clock, or parts that were read this time only.
   */
  const gained = (was: Tree, now: Tree) => {
    const had = was.elements.filter((e) => FIELD.test(e.role));
    const same = (a: ComputerElement, b: ComputerElement) =>
      a.id === b.id ||
      (a.name ?? "") === (b.name ?? "") ||
      (!!a.bounds && a.bounds.x === b.bounds?.x && a.bounds.y === b.bounds.y);
    if (
      now.elements.some(
        (e) =>
          FIELD.test(e.role) &&
          !!e.value &&
          had.some((old) => old.role === e.role && same(old, e)) &&
          !had.some((old) => old.role === e.role && old.value === e.value),
      )
    )
      return true;
    const items = (tree: Tree) =>
      new Set(tree.elements.flatMap((e) => (ITEM_ROLE.test(e.role) && e.name ? [e.name] : [])));
    const before = items(was);
    const after = items(now);
    return after.size > before.size && [...before].every((name) => after.has(name));
  };
  /** The same texts with other numbers in them: a clock, a counter or progress, but no paste. */
  const onlyTicked = (was: string[], now: string[]) => {
    const { added, removed } = treeChanges(was, now);
    const bare = (line: string) =>
      line
        .replace(/ ?\[id=[^\]]*\]| ?bounds=\S+/g, "")
        .replace(/\d+/g, "#")
        .trim();
    const roleOf = (line: string) => /^\s*- (\S+)/.exec(line)?.[1] ?? "";
    const changed = [...added, ...removed].map(roleOf);
    return (
      !changed.some((role) => FIELD.test(role) || ITEM_ROLE.test(role)) &&
      added.map(bare).sort().join("\n") === removed.map(bare).sort().join("\n")
    );
  };
  /** Whether a paste shows in the window; only a read that left nothing out can say that it does not. */
  const pasteShowed = async (
    app: string,
    before: NonNullable<Awaited<ReturnType<typeof snapshot>>>,
  ): Promise<"yes" | "no" | "unknown"> => {
    const now = await snapshot(app);
    if (!now) return "unknown";
    const hides = ({ tree }: typeof now) =>
      incomplete(tree) ||
      !!tree.whole?.unlisted ||
      tree.elements.some((e) => (e.value?.length ?? 0) >= VALUE_CUT);
    if (!hides(before) && !hides(now))
      return same(before, now) || (before.id === now.id && onlyTicked(before.lines, now.lines))
        ? "no"
        : "yes";
    return before.id === now.id && gained(before.tree, now.tree) ? "yes" : "unknown";
  };
  /** What the report says about a paste besides that it was sent; empty when it shows. */
  const afterPaste = async (
    index: number,
    app: string,
    before: Awaited<ReturnType<typeof snapshot>>,
  ): Promise<string> => {
    if (!before) return "";
    await sleep(AFTER_CHANGE_MS, undefined, { signal });
    const showed = await pasteShowed(app, before);
    unreadPaste = showed === "unknown" ? { index, app, before, at: performance.now() } : undefined;
    if (showed === "yes") return "";
    if (showed === "unknown")
      return say(
        "（已发出；这个窗口的文字没有全部读到，粘贴的结果在这里看不出来）",
        " (it was sent; not all text of this window could be read, so what was pasted cannot be seen here)",
      );
    unseenPaste = { index, app, before, at: performance.now() };
    return PASTE_UNSEEN[zh ? 0 : 1];
  };
  /** Looks again at a paste that showed nothing, for as long as its text may take to appear. */
  const pasteArrives = async (): Promise<boolean> => {
    if (!unseenPaste) return true;
    const { index, app, before, at } = unseenPaste;
    for (;;) {
      signal.throwIfAborted();
      if ((await pasteShowed(app, before)) === "yes") {
        unseenPaste = undefined;
        report[index] = (report[index] ?? "")
          .replace("⚠", "✓")
          .replace(PASTE_UNSEEN[zh ? 0 : 1], () =>
            say("（内容稍后出现在窗口里）", " (it showed in the window a moment later)"),
          );
        return true;
      }
      if (performance.now() - at > PASTE_SHOWS_MS) return false;
      await sleep(POLL_MS, undefined, { signal });
    }
  };
  /**
   * After a paste nobody saw, only steps that keep everything as it is: looking, moving, choosing,
   * copying. Saving, sending, return, or closing the source would make a lost paste final.
   */
  const keepsAll = (step: PlanStep) => {
    if (step.pointer) return /^(?:scroll|move)$/.test(step.pointer.kind);
    if (step.action === "keys")
      return (
        step.text === undefined &&
        /^(?:cmd|command|meta|ctrl|control)\+[ac]$|^(?:shift\+)?(?:left|right|up|down|page_?up|page_?down|home|end)$/i.test(
          step.combo?.join("+") ?? "",
        )
      );
    return (
      /^(?:focus|scrollTo|open)$/.test(step.action) ||
      (step.action === "select" && step.value === undefined)
    );
  };

  /** The step's own gate, on what it is about to do; a card the person must answer pauses here. */
  const allow = async (input: ComputerInput, app: string) => {
    lastWhole = undefined;
    halt();
    await talking(app);
    const wasPaused = paused();
    const call = { id: prepared.call.id, tool: input.tool, input: input.args };
    let decision = await local.computerGrants.authorize(
      context,
      { ...call, standingOnly: true },
      signal,
    );
    if (!decision.allow && decision.reasonCode === COMPUTER_NEEDS_CARD) {
      const held = local.computerGrants
        .grantedApps(context.runId)
        .some((item) => sameAppId(item.id, app) || key(item.name) === key(app));
      const before = held ? await snapshot(app) : undefined;
      const asked = performance.now();
      reads.clear();
      decision = await local.computerGrants.authorize(context, call, signal);
      waited += performance.now() - asked;
      halt();
      if (decision.allow && before && !(await unchanged(app, before))) throw touched();
    }
    halt();
    if (!decision.allow)
      throw new PlanStop(decision.reason ?? "不允许", decision.reason ?? "not allowed");
    // The person paused it or used the computer: what the plan was written for may be gone.
    if (wasPaused) throw touched();
  };
  /**
   * The person is talking: no step starts until it is known what they said. A cough or our own
   * voice lets the plan go on in the same window; "wait" ends it (`halt`), and anything else they
   * said is found by the step's gate, which refuses the step.
   */
  const talking = async (app: string) => {
    const held = () => {
      const now = local.computerGrants.runs.map.get(context.runId);
      return !!now && !now.closed && now.paused && now.pausedByVoice;
    };
    if (!held()) return;
    const since = performance.now();
    reads.clear();
    // A plan that has no permission yet has nothing it could compare.
    const before = local.computerGrants.token(context.runId) ? await snapshot(app) : undefined;
    await forPerson(context.runId, async () => {
      while (held()) await sleep(50, undefined, { signal });
    });
    waited += performance.now() - since;
    halt();
    if (before && !(await unchanged(app, before))) throw touched();
  };
  const touched = () =>
    new PlanStop(
      "等待期间界面有变化（可能是用户动过），没有继续；按下面现在的界面决定剩余步骤",
      "the window changed while waiting (the person may have used it), so the plan did not go on; decide the remaining steps from the view below",
    );

  /** Follows one step's host calls: its last answer, and the window around a foreground question. */
  const hooks = (app: string, label: string) => {
    let card = 0;
    let last: { ok: boolean; [field: string]: unknown } | undefined;
    let asked:
      | { at: number; before: Awaited<ReturnType<typeof snapshot>>; elementId?: string }
      | undefined;
    const plan: PlanHooks = {
      watch: (host) => ({
        async call(method, params, active) {
          if (method === "host.computer.bringToFront" && asked) {
            const gone = performance.now() - asked.at;
            waited += gone;
            if (gone > ANSWERED_MS && !(await sameFor(app, asked.before, asked.elementId)))
              return {
                ok: false,
                code: "target_moved",
                detail: "plan_window_changed_while_waiting",
                disposition: { delivered: "no", retry: "safe" },
              } as never;
            asked = undefined;
          }
          // The answer to a card came with this call: that wait is not the plan's time.
          if (card) waited += performance.now() - card;
          card = 0;
          // The press's own read of the window tells whether the person is at the form.
          const held =
            sending && !(method === "host.computer.uiAction" && !(params && "elementId" in params))
              ? { ...params, personSince: Math.ceil(performance.now() - started) }
              : params;
          const result = await host.call(
            method,
            PRESSES.has(method) ? (held as typeof params) : params,
            active,
          );
          if (result && typeof result === "object" && "sentBefore" in result)
            card = performance.now();
          if (method !== "host.computer.bringToFront" && result && typeof result === "object")
            last = result as unknown as typeof last;
          if (last && !last.ok && last.code === "needs_foreground") {
            const before = await snapshot(app);
            const elementId =
              params && "elementId" in params && typeof params.elementId === "string"
                ? params.elementId
                : undefined;
            asked = { at: performance.now(), before, ...(elementId ? { elementId } : {}) };
          }
          return result;
        },
      }),
      // "x,y" targets of pointer steps are parsed by the step view and stay as they are.
      early: !whole(),
      waited: (ms) => {
        waited += ms;
      },
      onSend: (advice) => {
        sendAdvice = advice;
        evidence.outward = true;
      },
      repeated: (text) => {
        repeat = { text, index: next - 1 };
      },
      label: (row) =>
        row.method === "coordinates"
          ? row
          : { ...row, target: `${label} ${row.target}`.slice(0, 500) },
    };
    return { plan, last: () => last };
  };
  const act = async (
    input: ComputerInput,
    app: string,
    label: string,
    target?: PlanHooks["target"],
  ) => {
    const field = target?.name;
    // It may say that the step before failed, and this one was planned as if that had worked. What
    // lies over the window itself needs no stop: the app takes nothing from the window under it.
    const alert = input.tool === "open_app" ? undefined : alerts(app)[0];
    if (alert) {
      const says = [alert.title, alert.text].filter(Boolean).map((t) => JSON.stringify(t));
      throw new PlanStop(
        `这一步没有发出，因为应用里出现了一个之前没有的提示：${says.join("：")}`,
        `this step was not sent, because a message that was not there before is open in the app: ${says.join(": ")}`,
      );
    }
    await allow(input, app);
    // From here on it may have gone out, whatever becomes of the answer.
    source?.tell();
    trail.handed = next - 1;
    priors.set(key(app), latest.get(key(app))?.tree);
    const { plan, last } = hooks(app, label);
    if (target) plan.target = target;
    const result = await single(
      run,
      { ...prepared, call: { ...prepared.call, tool: input.tool, input: input.args } },
      input,
      signal,
      plan,
    );
    // A read made while the step was on its way may show the window before it.
    latest.clear();
    lastWhole = undefined;
    if (last()?.ok) trail.sent = next - 1;
    // A step that went out counts as done, also when a pause fell into it: reported as not done, it
    // was sent again. The next step stops the plan.
    else halt();
    signal.throwIfAborted();
    acted = app;
    const id = "elementId" in input.args ? input.args.elementId : undefined;
    const aimed = id === undefined ? undefined : shownElement(context, id);
    meantFor = aimed?.window ? undefined : aimed?.seenIn;
    const answer = last();
    const went = answer?.ok ? (answer.took as Parameters<typeof tookText>[0]) : undefined;
    // With another main window by now, the one that took it may be closed.
    tookIt = went && !went.now ? (went as { id?: string }).id : undefined;
    // Never step seven of a plan: replacing what the person typed takes a write of its own.
    if (answer && !answer.ok && String(answer.detail).startsWith("field_changed_by_person"))
      throw new PlanStop(
        `${field ? `「${shownName(field)}」` : "当前输入框"}的内容在上次读取之后变了，计划停在这里，没有写入。保留现在的值，继续其余步骤；原来的任务要求不是改它的理由`,
        `${field ? `"${shownName(field)}"` : "the focused field"} changed since the last read, so the plan stopped here and nothing was written. Keep the value it has now and go on with the rest; the original task is no reason to change it`,
      );
    if (answer && !answer.ok && answer.detail === "choice_changed_unexplained")
      throw new PlanStop(result.text, result.text);
    if (answer && !answer.ok && answer.detail === "person_changed_form") {
      const name = shownName((answer.heldField as { name?: string } | undefined)?.name);
      throw new PlanStop(
        `用户刚刚改了${name ? `「${name}」` : "这个表单"}，可能还在填，所以没有按下，什么都没有发出去。保留他们的值，看下面的界面再决定剩余步骤；和任务要求不同，就在回答里说明`,
        `the person has just changed ${name ? `"${name}"` : "this form"} and may still be filling it in, so the button was not pressed and nothing was sent. Keep their value and decide the remaining step from the view below; if it differs from what the task asked for, say so in your answer`,
      );
    }
    if (result.isError)
      throw new PlanStop(
        result.text,
        result.text,
        answer && !answer.ok && answer.detail ? String(answer.detail) : undefined,
      );
    told = result.text;
    return last();
  };

  interface Found {
    id: string;
    role: string;
    name?: string;
    web: boolean;
    /** Its value in the read that found it; absent for an element the model named by id. */
    now?: string;
    element?: ComputerElement;
    /** Found in a read that also serves something else. */
    shared?: true;
    /** A button of an alert the model was told of: the alert's own window. */
    window?: string;
  }
  const foundIn = (seen: Tree, element: ComputerElement): Found => ({
    id: element.id,
    role: element.role,
    ...(element.name ? { name: element.name } : {}),
    web: webElements(seen.elements).has(element.id),
    now: element.value ?? "",
    element,
  });
  /** A whole read of an alert. It says nothing about the window the plan works in. */
  const readAlert = async (app: string, window: string, maxNodes = ALERT_NODES) => {
    const { host, token } = access();
    const settle = { intervalMs: 50, budgetMs: 0 };
    const seen = await host.call(
      "host.computer.uiTree",
      { token, app, window, maxNodes, settle, onlyWindow: true },
      signal,
    );
    signal.throwIfAborted();
    // A panel hanging on a window is answered with that window, and so is, by an older runner, a
    // window that is gone. Neither says that the alert has closed.
    return seen.ok && seen.window.id !== window ? undefined : seen;
  };
  /**
   * The button of this name in an alert the model knew of when it wrote the plan. All those alerts
   * are looked through, and one that is new or cannot be read may have the same button: then the
   * name says nothing.
   */
  const inAlerts = async (app: string, target: PlanTarget, seen: Tree) => {
    const name = plain(target.name);
    const own = (seen.dialogs ?? []).filter((d) => ownWindow(d) && d.window !== seen.window.id);
    if (!own.some((d) => d.buttons.some((button) => plain(button) === name))) return undefined;
    const hits: Found[] = [];
    for (const { window } of own) {
      if (!window || !toldBefore.has(window)) return undefined;
      const alert = await readAlert(app, window);
      if (!alert?.ok) return undefined;
      const hit = matchTarget(alert.elements, target, incomplete(alert));
      if (hit.ok) hits.push({ ...foundIn(alert, hit.element), window });
      else if (hit.reason !== "not_found") {
        const [z, e] = NOT_MATCHED[hit.reason];
        throw new PlanStop(`「${shownName(name)}」：${z}`, `"${shownName(name)}": ${e}`);
      }
    }
    if (hits.length > 1)
      throw new PlanStop(
        `「${shownName(name)}」：开着的几个提示里都有这个按钮，用提示里按钮后面的 id`,
        `"${shownName(name)}": more than one open message has this button; use the id behind the button in the message`,
      );
    return hits[0] && /button/i.test(hits[0].role) ? hits[0] : undefined;
  };
  /**
   * A step without a window goes to the one the host takes for the app's main one. When that is not
   * the one the model looked at, nor one a step of this plan brought up, the same name there is
   * another thing: "Send" in the other of two messages. This only stops a step, and it reads nothing
   * itself: a read renews the host's window list, by which plain keys find their window.
   */
  const staysIn = (app: string, seen: Tree) => {
    if (windows.has(key(app))) return;
    const { id, title } = seen.window;
    const was = belongs.get(placeOf(app));
    const known =
      !was ||
      (was.id !== undefined
        ? was.id === id
        : was.named === undefined ||
          was.named === id ||
          (!/^\d+$/.test(was.named) && title.toLowerCase().includes(was.named.toLowerCase())));
    const place = placeOf(app);
    const all = listsWindows(seen, undefined);
    const isNew =
      !(there.has(id) || wasThere(context, id)) &&
      (listed.has(place) || windowsListed(context, (name) => placeOf(name) === place));
    // A step brought this one up, or closed the one it was in and this one is left.
    const raised =
      !!was &&
      openings > was.openings &&
      (isNew ||
        (all &&
          was.id !== undefined &&
          !seen.otherWindows?.some((w) => w.id === was.id && !w.minimized)));
    // A step since then names this window: waits for its title, or picks it from a menu or list.
    const expected =
      toldBefore.has(id) ||
      toldPanelWindow(context, id) ||
      (!!was &&
        !!plain(title) &&
        plain(title) !== plain(was.title) &&
        steps.slice(was.at, Math.max(next - 1, 0)).some((s) => {
          const names =
            s.action === "wait"
              ? s.target || s.elementId
                ? undefined
                : s.title
              : s.action === "menu"
                ? s.path?.at(-1)
                : s.action === "press"
                  ? s.target?.name
                  : undefined;
          return !!names && placeOf(appOf(s)) === placeOf(app) && plain(names) === plain(title);
        }));
    if (!known && !raised && !expected) {
      // What is shown after the stop is the window this is about.
      acted = app;
      meantFor = id;
      tookIt = undefined;
      const closed =
        all && was?.id !== undefined && !seen.otherWindows?.some((w) => w.id === was.id);
      const back = closed
        ? say("；你上次看的那个已经关闭", "; the one you looked at last has closed")
        : say(
            `；要在你上次看的窗口里操作，把它的 id${was?.id ? ` ${was.id}` : ""} 作为 window`,
            `; to act in the one you looked at, pass its id${was?.id ? ` ${was.id}` : ""} as window`,
          );
      throw new PlanStop(
        `没有执行：没有指定 window，这一步会落到这个应用的另一个窗口「${shownName(title)}」（id ${id}），不是你上次看的那个。要在那个窗口里操作，根据下面的界面重新计划${back}`,
        `not run: without a window this step would go to another window of this app, "${shownName(title)}" (id ${id}), not the one you looked at last. To act there, plan again from the view below${back}`,
      );
    }
    for (const w of seen.otherWindows ?? []) there.add(w.id);
    there.add(id);
    if (all) listed.add(place);
    // Still the old one after a step that may open another: that one can be on its way.
    belongs.set(placeOf(app), {
      id,
      title,
      openings: known && was ? was.openings : openings,
      at: next - 1,
    });
  };
  /**
   * A name that fitted several elements when the plan was written is not clear because one of them
   * is left: after "Rename" the only name field Explorer still listed was that of the other file.
   */
  const asPlanned = async (
    app: string,
    seen: Tree,
    target: PlanTarget,
    element: ComputerElement,
    own?: Tree,
  ) => {
    staysIn(app, seen);
    const id = appIdOf(app);
    const shown = [...plannedOn].findLast(([name]) => sameAppId(appIdOf(name), id))?.[1] ?? [];
    const reads = shown.filter((one) => one.windowId === seen.window.id).map((one) => one.elements);
    // The plan's own last look before this step, for what the model had only seen in part or in a picture.
    if (own?.window.id === seen.window.id) reads.push(own.elements);
    for (const before of reads) {
      let since = sinceRead(before, seen.elements, target, element);
      if (since === "gone") {
        const now = onHand(app) ?? (await look(app));
        // What it named then has to be gone for good, as when a form went on to its next page.
        const left = !now.ok || incomplete(now) || stillThere(before, now.elements, target);
        since = left ? "other" : "same";
      }
      if (since === "same") continue;
      const [z, e] = NOT_AS_PLANNED[since];
      throw new PlanStop(
        `「${shownName(target.name)}」：${z}`,
        `"${shownName(target.name)}": ${e}`,
      );
    }
  };
  const find = async (
    app: string,
    ref: { action?: string; elementId?: string; target?: PlanTarget },
    /** For keys: an entry whose name is being edited has none to be found by; its field takes them. */
    typing = false,
    /** `held`: a whole read on hand will do. `whole`: take one, since the step needs it anyway. */
    share?: "held" | "whole",
  ): Promise<Found | undefined> => {
    if (ref.elementId !== undefined) {
      if (toldBefore.has(ref.elementId)) throw new PlanStop(windowIdText.zh, windowIdText.en);
      const known = shownElement(context, ref.elementId);
      // It acts where it was seen, and what follows by name is meant for that window too.
      if (known?.seenIn && !known.window && !windows.has(key(app)))
        belongs.set(placeOf(app), { id: known.seenIn, openings, at: next - 1 });
      // An id nobody was shown is judged as a nameless web button; the host refuses it anyway.
      return { id: ref.elementId, role: "AXButton", web: true, ...known };
    }
    if (!ref.target) return undefined;
    const since = performance.now();
    const own = priors.get(key(app)) ?? latest.get(key(app))?.tree;
    if (share && SHARED_LOOK) {
      halt();
      if (share === "whole" && !onHand(app)) await look(app);
      const seen = onHand(app);
      const hit = seen && matchTarget(seen.elements, ref.target, false);
      if (hit?.ok) {
        await asPlanned(app, seen as Tree, ref.target, hit.element, own);
        return { ...foundIn(seen as Tree, hit.element), shared: true };
      }
      // Not there, or not clear which: judged below, on a read that searches for it.
    }
    for (;;) {
      halt();
      const { name } = ref.target;
      const seen = await tree(app, { filter: name, ...(typing ? { naming: true } : {}) });
      const hit = matchTarget(seen.elements, ref.target, incomplete(seen));
      if (!hit.ok && hit.reason === "not_found" && seen.naming?.name !== undefined) {
        const edited = plain(seen.naming.name);
        if (edited === plain(name) || edited.startsWith(`${plain(name)}.`)) return undefined;
      }
      if (hit.ok) {
        await asPlanned(app, seen, ref.target, hit.element, own);
        return foundIn(seen, hit.element);
      }
      const late = performance.now() - since > APPEAR_MS;
      // After a step of this plan the button may be one that is about to show in the window itself.
      if (
        ref.action === "press" &&
        hit.reason === "not_found" &&
        (late || trail.handed === undefined)
      ) {
        const button = await inAlerts(app, ref.target, seen);
        if (button) return button;
      }
      if (hit.reason !== "not_found" || late) {
        const { role, ...named } = ref.target;
        // The name is right and only the role is wrong: said, or the model gives up on names.
        const other =
          role && hit.reason === "not_found"
            ? matchTarget(seen.elements, named, incomplete(seen))
            : undefined;
        const [z, e] = other?.ok
          ? [
              `没有这个角色的同名元素，有一个 ${other.element.role} 叫这个名称；改用这个角色或去掉 role`,
              `no element of this role has the name, but one ${other.element.role} has it; use that role or leave role out`,
            ]
          : NOT_MATCHED[hit.reason];
        const as = role ? ` (${role})` : "";
        throw new PlanStop(
          `「${shownName(ref.target.name)}」${as}：${z}`,
          `"${shownName(ref.target.name)}"${as}: ${e}`,
        );
      }
      await sleep(SOON_MS, undefined, { signal });
    }
  };

  /** The fields the last `confirmed` could not vouch for, by name. */
  const doubted = new Set<string>();
  /** What such a field shows instead: it may be the same value in the form's own way. */
  const showing = new Map<string, string>();
  /** Those of them whose value the read could not get. */
  const unreadable = new Set<string>();
  /** Every field this plan filled holds what was written, in one read per app taken now. */
  const confirmed = async (
    fieldsOnly = false,
    read: (app: string) => ReturnType<typeof look> = look,
  ) => {
    if (unprovable && !fieldsOnly) return false;
    doubted.clear();
    showing.clear();
    unreadable.clear();
    let vouched = true;
    for (const app of new Set(writes.map((w) => w.app))) {
      const seen = await read(app);
      if (!seen.ok) return false;
      for (const write of writes.filter((w) => w.app === app)) {
        const fields = seen.elements.filter((e) => e.role === write.role && e.name === write.name);
        const only = fields.length === 1 ? fields[0] : undefined;
        // A box has no value on Windows and Linux; what it was set to is its state.
        if (only && boxHolds(only, write.text)) continue;
        const value = only?.value;
        // Shown values are cut at 500 characters.
        const holds = write.whole && !looksUp(write.role, write.name) ? isValue : tookValue;
        if (value === undefined || !holds(plain(write.text), plain(value))) {
          doubted.add(write.name ?? "");
          if (value?.trim()) showing.set(write.name ?? "", plain(value).slice(0, 80));
          if (only?.valueUnread) unreadable.add(write.name ?? "");
          vouched = false;
        }
      }
    }
    return vouched;
  };
  const grantedApp = (app: string) =>
    local.computerGrants
      .grantedApps(context.runId)
      .find((item) => sameAppId(item.id, app) || key(item.name) === key(app)) ?? {
      id: app,
      name: app,
    };
  const appIdOf = (app: string) => grantedApp(app).id;
  /** This step may send the form: what its fields hold now counts for the closing sentence. */
  const sends = async (app: string, web: boolean) => {
    sending = true;
    evidence.outward = true;
    if (!closingOf()) return;
    const form = await look(app);
    sentForm = form.ok ? form : undefined;
    filledBefore = !form.ok
      ? []
      : form.elements
          .filter((e) => FIELD.test(e.role) && !e.secure && e.name && e.value?.trim())
          // Filled by the bot itself, in this plan or for an earlier message of the conversation.
          .filter((e) => !form.botFields?.includes(e.id))
          .filter((e) => webElements(form.elements).has(e.id) || !web)
          .map((e) => ({ name: e.name ?? "", value: e.value ?? "" }));
  };
  const shows = (name: string, chinese: boolean) => {
    if (unreadable.has(name))
      return chinese
        ? "（内容读不到，不一定是空的；重新读一次再决定）"
        : " (what it holds could not be read, it may not be empty: read the window again first)";
    const now = showing.get(name);
    if (now === undefined) return "";
    return chinese
      ? `（现在显示 ${JSON.stringify(now)}，可能只是换了写法，由你判断，不要因此重填）`
      : ` (now shows ${JSON.stringify(now)}; that may be the same value written another way: judge for yourself, and do not fill it in again just for that)`;
  };
  const others = local.startedByOthers(context);
  /** For a step whose element is in another window than the reads of this plan: that window. */
  const cardOf = (app: string, id: string | undefined) => {
    const seenIn = id === undefined ? undefined : shownElement(context, id)?.seenIn;
    const window = windows.has(key(app)) ? undefined : actsElsewhere(context, app, seenIn);
    if (!window) return undefined;
    return async () => {
      const shown = await readAlert(app, window, WHOLE_NODES);
      return shown && viewOf(shown);
    };
  };
  /** Fields that lost what they held when this plan typed into them. */
  const wiped: { app: string; id: string; role: string; name?: string | undefined }[] = [];
  const guardOutward = async (
    index: number,
    app: string,
    facts: Omit<OutwardFacts, "appId" | "wrote" | "others">,
    /** The step is in another window than the plan's: what the person is shown on a card. */
    onCard?: () => Promise<ReturnType<typeof viewOf>>,
  ) => {
    const { step } = facts;
    // Only where a person answers for the send that may follow in the same plan.
    if (asksOwn(run) && step.kind === "keys" && breaksMailLine(appIdOf(app), step, step.role))
      return;
    if (!outward({ ...facts, appId: appIdOf(app), wrote, others }, local.deps.platform)) return;
    if (wiped.length) {
      const names = wiped.map(({ name }) => shownName(name)).filter(Boolean);
      throw new PlanStop(
        `前面输入文字后，输入框${names.map((name) => `“${name}”`).join("、")}里原来的内容不完整了，所以没有执行会产生后果的这一步。先看这个输入框；要补回就用 setValue 写入完整内容，确认无误后再单独执行这一步`,
        `after the typing, what the field ${names.map((name) => `"${name}"`).join(", ")} held before is not all there any more, so this step with consequences was not run. Look at the field first; to put it right, write the whole content with setValue, then send this step on its own`,
      );
    }
    if (unreadPaste) {
      const { index: nth, app: into, before, at: since } = unreadPaste;
      // The text may be in view by now, or come in a moment, as in `pasteArrives`.
      while ((await pasteShowed(into, before)) !== "yes") {
        signal.throwIfAborted();
        if (performance.now() - since <= PASTE_SHOWS_MS) {
          await sleep(POLL_MS, undefined, { signal });
          continue;
        }
        throw new PlanStop(
          `第 ${nth + 1} 步粘贴的结果在这个窗口里读不到，所以没有执行会产生后果的这一步。先看目标里的内容（ui_tree 加 filter，或截图），确认后再单独执行这一步；也可以在它前面加一个核对粘贴内容的 check`,
          `what step ${nth + 1} pasted cannot be read in this window, so this step with consequences was not run. Look at the target first (ui_tree with a filter, or a screenshot), then send this step on its own; or put a check for the pasted text before it`,
        );
      }
      unreadPaste = undefined;
    }
    await sends(app, facts.web);
    const rest = {
      actsAfter: steps.slice(index + 1).some((s) => !PASSIVE.has(s.action)),
      checkMissed: false,
      windowRead: readBefore.get(key(app)) === true,
    };
    const refusal =
      outwardRefusal({ ...rest, writesConfirmed: true }) ??
      outwardRefusal({
        ...rest,
        writesConfirmed: await confirmed(
          facts.step.kind === "keys" &&
            facts.step.role === undefined &&
            facts.step.text === undefined &&
            readBackAt === index - 1,
        ),
      });
    if (refusal) {
      const [z, e] = NOT_OUTWARD[refusal];
      const names = [...doubted].filter(Boolean);
      if (refusal !== "outward_after_unconfirmed_write" || !names.length) throw new PlanStop(z, e);
      throw new PlanStop(
        `${z}。没能核对的字段：${names.map((name) => `「${shownName(name)}」${shows(name, true)}`).join("、")}`,
        `${e}. Fields that could not be confirmed: ${names.map((name) => `"${shownName(name)}"${shows(name, false)}`).join(", ")}`,
      );
    }
    // The person's own steps are checked after authorisation, including those outside this plan guard.
    if (!others) return;
    const since = performance.now();
    const refused = await askOutward(
      run,
      prepared,
      {
        app: grantedApp(app),
        facts: { ...facts, appId: appIdOf(app), wrote },
        view: onCard ?? (async () => viewOf(await look(app))),
      },
      local.computerGrants.runs.untilStopped(context.runId, signal),
    ).catch((error: unknown) => {
      halt();
      throw error;
    });
    // The time a card is open is not the plan's.
    waited += performance.now() - since;
    halt();
    if (refused) {
      const [z, e] = refused.split(" / ");
      throw new PlanStop(z ?? refused, e ?? refused);
    }
  };
  /**
   * Presses a button of an alert, in the alert's own window. Whether that worked shows there: the
   * window the plan works in can look the same before and after.
   */
  const pressInAlert = async (
    index: number,
    app: string,
    button: Found,
    window: string,
    label: string,
  ) => {
    const seen = await readAlert(app, window);
    const now = seen?.ok ? seen.elements.find((e) => e.id === button.id) : undefined;
    if (!seen?.ok || !now)
      throw new PlanStop(
        "这个提示已经不在，或读不到这个按钮，所以没有按；先看下面的界面",
        "that message is no longer open, or the button in it cannot be read, so it was not pressed; look at the view below first",
      );
    const facts = {
      web: webElements(seen.elements).has(now.id),
      step: { kind: "press" as const, role: now.role, ...(now.name ? { name: now.name } : {}) },
    };
    // "OK" under a message that only tells something sends nothing. Everything else keeps its
    // checks, and so does every button in a run that somebody else started.
    const tells =
      !facts.web &&
      !incomplete(seen) &&
      !local.startedByOthers(context) &&
      onlyTells(seen.elements, seen.window.title);
    if (!tells)
      await guardOutward(index, app, facts, async () => {
        const shown = await readAlert(app, window);
        return shown && viewOf(shown);
      });
    const answer = await act(
      {
        tool: "ui_action",
        args: { app, window, elementId: now.id, action: "press" },
      } as ComputerInput,
      app,
      label,
      now,
    );
    const since = performance.now();
    const text = treeText(seen.elements);
    for (;;) {
      const after = await readAlert(app, window);
      if (after && !after.ok && after.detail === "no_such_window") return { answer, open: "" };
      if (performance.now() - since > APPEAR_MS) {
        const goesOn = steps.slice(index + 1).some((s) => !PASSIVE.has(s.action));
        if (after?.ok && treeText(after.elements) !== text && !goesOn)
          return {
            answer,
            open: say("（提示还开着，内容变了）", " (the message is still open and has changed)"),
          };
        throw new PlanStop(
          "按钮按过一次，但看不出提示已经关掉。先看这个提示现在的样子，不要直接再按",
          "the button was pressed once, but the message is not seen to have closed. Look at how it is now before anything else; do not just press again",
        );
      }
      await sleep(SOON_MS, undefined, { signal });
    }
  };
  /** A plan that never saw the app may act there only if the person meant it, and never over text. */
  const blind = (app: string) => readBefore.get(key(app)) !== true;
  const guardWrite = (app: string, field: Found | undefined) => {
    if (!field) {
      if (blind(app))
        throw new PlanStop(
          "没读过这个应用，不能往当前焦点里输入",
          "this app was not read, so nothing is typed at its focus",
        );
      return;
    }
    if (field.now === undefined || !field.now.trim()) return;
    const seen = baselineOf(context, app);
    const shown =
      seen?.kind === "tree" &&
      seen.lines.some((l) => l.includes(`value=${JSON.stringify(field.now)}`));
    // A popup always holds its current choice; choosing another is what the step is for.
    if (!blind(app) && (shown || CHOICE.test(field.role))) return;
    throw new PlanStop(
      `「${shownName(field.name)}」里已经有你没看过的内容，没有写入`,
      `"${shownName(field.name)}" already holds something you have not seen; nothing was written`,
    );
  };
  /** Settles, before a step in an app, which window it means and whether the plan may act there. */
  const enter = async (app: string, looksOnly = false, atPlace = false) => {
    if (!readBefore.has(key(app))) {
      readBefore.set(key(app), !!baselineOf(context, app));
      const asked = sameAppId(app, args.app) ? args.window : undefined;
      if (asked) {
        windows.set(key(app), asked);
        // Named by title, the window would be lost as soon as a step changes the title.
        // A place on a screenshot can be clicked in a window whose elements cannot be read.
        const seen = await (atPlace ? look : tree)(app, { filter: asked });
        if (seen.ok) windows.set(key(app), seen.window.id);
      } else if (!belongs.has(placeOf(app))) {
        const id = appIdOf(app);
        const view = viewedLast(context, (name) => sameAppId(appIdOf(name), id));
        // Seen before the plan began: a step so far, also in another app, can have opened one here.
        if (view) belongs.set(placeOf(app), { ...view, openings: 0, at: 0 });
      }
    }
    if (looksOnly || !blind(app) || meant.has(key(app))) return;
    if (await personMeans(app)) {
      meant.add(key(app));
      return;
    }
    throw new PlanStop(
      "还没读过这个应用，用户没有点名它，它也不在最前面；先看下面的界面再计划",
      "this app was not read yet, the person did not name it and it is not in front; plan from the view below",
    );
  };
  const personMeans = async (app: string) => {
    const named = local.computerGrants
      .grantedApps(context.runId)
      .find((item) => sameAppId(item.id, app) || key(item.name) === key(app));
    const names = [app, named?.name].filter((n): n is string => !!n && n.length >= 2);
    const { db } = local.deps;
    const said = [personWords(db, context.runId), ...new ChatAdditionsRepo(db).said(context.runId)];
    if (names.some((n) => said.some((words) => words.toLowerCase().includes(key(n))))) return true;
    const { host, token } = access();
    const front = await host.call("host.computer.frontmostApp", { token }, signal);
    return front.ok && !!front.app && sameAppId(front.app.id, named?.id ?? app);
  };
  const note = (step: Step, label: string, target: string, ok: boolean) => {
    const app = appOf(step);
    const held = local.computerGrants
      .grantedApps(context.runId)
      .find((item) => sameAppId(item.id, app) || key(item.name) === key(app));
    return local.computerSteps.record(context, {
      toolCallId: prepared.call.id,
      app: held ?? { id: app, name: app },
      method: "ui",
      stage: "background",
      target: `${label} ${target}`,
      result: ok ? "done" : "error",
    });
  };

  const wentTo = (answer: { [field: string]: unknown } | undefined) => {
    const took = answer?.took as Parameters<typeof tookText>[0];
    return took ? ` (${tookText(took, (text) => local.deps.redactor.redact(text), zh)})` : "";
  };

  const perform = async (step: Step, index: number, label: string): Promise<string> => {
    const app = appOf(step);
    if (step.action !== "read") reads.clear();
    if (!PASSIVE.has(step.action)) choice = undefined;
    sending = false;
    const window = () => {
      const id = windows.get(key(app));
      return id ? { window: id } : {};
    };
    if (step.action === "open") {
      await act({ tool: "open_app", args: { app } } as ComputerInput, app, label);
      // Its windows are new to everybody: found again by name or by the next read.
      windows.delete(key(app));
      setHere.clear();
      return `open ${app}`;
    }
    if (PASSIVE.has(step.action)) {
      const reading = { tool: "ui_tree", args: { app } } as ComputerInput;
      await allow(reading, app);
      await enter(app, true);
      return passive(step, app, label);
    }
    if (unseenPaste && !keepsAll(step)) {
      const nth = unseenPaste.index + 1;
      if (!(await pasteArrives()))
        throw new PlanStop(
          `第 ${nth} 步粘贴之后窗口没有任何变化，看不出内容进去了，所以这一步没有执行（保存、发送、回车或关闭会让丢失的内容无法挽回）。先看目标里有没有内容；没有就用 setValue 或 text 写入，再继续（${REPLACES_ALL.zh}）`,
          `nothing in the window changed after the paste in step ${nth}, so this step was not run (saving, sending, return or closing would make a lost paste final). Look whether the target holds it; if not, write it with setValue or text, then go on (${REPLACES_ALL.en})`,
        );
    }
    // A streamed plan can be the first thing this run does with the computer: `enter` may read the
    // window, so the permission comes first, as it does for a step that only looks.
    if (!local.computerGrants.token(context.runId))
      await allow(
        (step.pointer
          ? { tool: "pointer", args: step.pointer }
          : { tool: "ui_tree", args: { app } }) as ComputerInput,
        app,
      );
    await enter(app, false, !!step.pointer);
    // A check speaks for the window as it was: the next action makes it history, except that what
    // was checked in a form before sending it cannot be read any more afterwards.
    evidence.checkAfter = false;
    evidence.results = [];
    if (index !== lastActing()) {
      evidence.checked = [];
      evidence.counted = false;
    }
    const before = blind(app) ? await snapshot(app) : undefined;
    if (closingOf() && index === lastActing())
      // What a paste or a drag brings is told by what was there, so that look waits for rest: a
      // folder that is still filling would make its old items look new.
      beforeLast = {
        app,
        view: moves(step) ? await snapshot(app, true) : (before ?? (await snapshot(app))),
      };
    // After a screenshot nothing here was read yet, and the wait that follows could not tell what
    // this step changed. One look costs less than the longer rest it would have to keep.
    const next = steps[index + 1];
    if (
      next?.action === "wait" &&
      next.elementId === undefined &&
      key(appOf(next)) === key(app) &&
      !latest.has(key(app)) &&
      (atStart?.kind !== "tree" || (!next.target && !next.title))
    )
      await snapshot(app);
    let done: string;
    let answer: Awaited<ReturnType<typeof act>>;
    let target: Found | undefined;
    /** The window was given its time and showed what the step did. */
    let rested = false;
    /** What a value that was really the name of a list entry led to. */
    let renaming: string | undefined;
    if (step.pointer) {
      const { kind, x, y } = step.pointer;
      // What is at that place is not known here, so a click may have sent or bought something, and
      // only what the window then says can show that it went through.
      if (/click/i.test(kind)) await sends(app, false);
      answer = await act({ tool: "pointer", args: step.pointer } as ComputerInput, app, label);
      done = `pointer ${kind} ${Math.round(x)},${Math.round(y)}: ${told}`;
    } else if (step.action === "menu") {
      const path = step.path ?? [];
      await guardOutward(index, app, { web: false, step: { kind: "menu", path } });
      const seenBefore = isPaste(step) ? (before ?? (await snapshot(app))) : undefined;
      answer = await act(
        { tool: "ui_action", args: { app, ...window(), action: "menu", path } } as ComputerInput,
        app,
        label,
      );
      const pasteSaid = await afterPaste(index, app, seenBefore);
      done = `menu ${path.join(" › ")}${pasteSaid || wentTo(answer)}`;
    } else if (step.action === "drag") {
      await guardOutward(index, app, {
        web: true,
        step: { kind: "drag", ...(step.to?.target ? { toName: step.to.target.name } : {}) },
      });
      answer = await drag(step, app, label, window(), index);
      wrote = true;
      // The advice on drops that are in doubt would only bury that nothing moved.
      done = `${index === lastActing() && !failed ? `drag: ${told}` : "drag"}${dragSaid}`;
    } else if (
      step.action === "keys" &&
      isReturn(step) &&
      nameTyped?.app === app &&
      (returnSent === index || (await namedAlready()))
    ) {
      // It went out with the name, or the box closed by itself and the list has the name.
      done = "keys enter";
    } else if (step.action === "keys") {
      // A key or a line break may send something: such a step looks for itself.
      const typesOnly = !step.combo && !/[\n\r]/.test(step.text ?? "");
      const named = await find(app, step, true, typesOnly ? "held" : undefined);
      const field = named ?? (focused?.app === key(app) ? focused.field : undefined);
      // Saving goes to the app, not to the field typed in before it, which may have changed since.
      const receiver = named ?? (isMenuShortcut(local.deps.platform, step) ? undefined : field);
      target = field;
      if (step.text !== undefined) guardWrite(app, field);
      else if (!field && blind(app)) guardWrite(app, field);
      const taker =
        !field &&
        !blind(app) &&
        isReturn(step) &&
        isLocalApp(appIdOf(app)) &&
        !commitsText(index, app)
          ? await takesReturn(app)
          : undefined;
      // In a text being edited these take letters away; on a selected row they may delete it.
      const seen = !field && deletesLetters(step) ? await look(app, { naming: true }) : undefined;
      const inText = seen?.ok === true && seen.typing === true;
      await guardOutward(
        index,
        app,
        {
          // Keys without an element go to an unknown place: judged as if it were a page.
          web: field
            ? field.web
            : taker
              ? taker === "unknown"
              : !commitsText(index, app) && baselineHasPage(app),
          step: {
            kind: "keys",
            ...(step.combo ? { combo: step.combo } : {}),
            ...(step.repeat !== undefined ? { repeat: step.repeat } : {}),
            ...(step.text !== undefined ? { text: step.text } : {}),
            ...(field
              ? { role: field.role, ...(field.name ? { name: field.name } : {}) }
              : inText
                ? { role: "AXTextField" }
                : {}),
          },
        },
        cardOf(app, field?.id),
      );
      const seenBefore = isPaste(step) ? (before ?? (await snapshot(app))) : undefined;
      const box = field && step.text?.trim() ? await boxFor(app, field) : undefined;
      answer = await act(
        {
          tool: "keys",
          args: {
            app,
            ...window(),
            ...(receiver ? { elementId: receiver.id } : {}),
            ...(step.text !== undefined ? { text: step.text } : {}),
            ...(step.combo ? { combo: step.combo } : {}),
            ...(step.repeat !== undefined ? { repeat: step.repeat } : {}),
          },
        } as ComputerInput,
        app,
        label,
        receiver,
      );
      if (taker === "sheet" && steps.slice(index + 1).some((s) => !PASSIVE.has(s.action)))
        await sheetCloses(app);
      const pasteSaid = await afterPaste(index, app, seenBefore);
      if (step.text !== undefined) {
        wrote = true;
        if (field) {
          remember(app, field, heldAs(answer, step.text));
          if (box)
            typedName({
              app,
              box,
              field,
              wanted: namesFor(box, step.text, heldAs(answer, step.text)),
            });
        } else {
          // The OS read the field with the keyboard right after the typing. That says what is in
          // it, not which field it is: enough for return in that same field, not for a button.
          if (!unprovable && answer?.focusValue === heldAs(answer, step.text)) readBackAt = index;
          unprovable = true;
          evidence.unproven.push(step.text);
        }
      }
      done = `keys${field?.name ? ` "${shownName(field.name)}"` : ""}${step.combo ? ` ${step.combo.join("+")}` : ""}${pasteSaid}${answer?.toSheet ? (zh ? "（进了窗口上开着的面板，没有进后面的文档）" : " (went to the sheet open over the window, not to the document behind it)") : ""}${pasteSaid ? "" : wentTo(answer)}`;
      const keys = { tool: "keys", args: { app, combo: step.combo, text: step.text } };
      if (!answer?.toSheet && savesByKeys(local.deps.platform, appIdOf(app), keys as ComputerInput))
        saveSent = index;
      if (answer?.oldTextMayStay) done += zh ? `（${OLD_TEXT_ZH}）` : ` (${OLD_TEXT_EN})`;
      const oldSaid = oldTextNote(answer?.oldText, zh);
      if (answer?.oldText === "changed")
        wiped.push({ app, id: field?.id ?? "", role: field?.role ?? "", name: field?.name });
      if (oldSaid) done += zh ? `（${oldSaid}）` : ` (${oldSaid})`;
      if (answer?.addedAtEnd) done += zh ? `（${AT_END_ZH}）` : ` (${AT_END_EN})`;
    } else if (step.targets) {
      const rows: Found[] = [];
      for (const row of step.targets) rows.push((await find(app, { target: row })) as Found);
      const [first, ...others] = rows as [Found, ...Found[]];
      // `also` is no field of the model's own call, only of this step.
      const selection = {
        app,
        ...window(),
        elementId: first.id,
        action: "select" as const,
        ...(others.length ? { also: others.map((row) => row.id) } : {}),
      };
      answer = await act({ tool: "ui_action", args: selection }, app, label);
      // What follows acts on the selection, so a doubtful one ends the plan here.
      if (answer?.effect !== "confirmed")
        throw new PlanStop(
          "不能确认选中的正是这几行；先看界面再继续",
          "it could not be confirmed that exactly these rows are selected; look at the window before going on",
        );
      choice = first.id;
      done = `select ${rows.length} rows`;
    } else {
      const last = steps.slice(index + 1).every((later) => PASSIVE.has(later.action));
      const again = step.action === "press" && steps[index + 1]?.action === "press";
      const presses = step.action === "press";
      const press = (role: string, name?: string) => ({
        kind: "press" as const,
        role,
        ...(name ? { name } : {}),
      });
      // What may send, buy or delete gets a look of its own, by the name in the plan and again by
      // what was found.
      const named = step.target;
      const maySend =
        presses &&
        !!named &&
        outward({
          web: !isLocalApp(appIdOf(app)),
          step: press(named.role ?? "AXButton", named.name),
          appId: appIdOf(app),
          wrote,
          others,
        });
      const share = maySend ? undefined : presses && (last || again) ? "whole" : "held";
      let field = (await find(app, step, false, share)) as Found;
      if (
        presses &&
        field.shared &&
        outward({
          web: field.web,
          step: press(field.role, field.name),
          appId: appIdOf(app),
          wrote,
          others,
        })
      )
        field = (await find(app, step)) as Found;
      target = field;
      // Before anybody is asked, and for the button of an alert too.
      if (presses && step.value?.trim()) {
        if (step.value.trim() !== field.name?.trim())
          throw new PlanStop(PRESS_TAKES_NO_VALUE.zh, PRESS_TAKES_NO_VALUE.en);
        step = { ...step, value: undefined } as Step;
      }
      const inAlert = presses ? field.window : undefined;
      const beside =
        step.action === "select"
          ? besideEntry(
              context.computerElements,
              (id) => shownElement(context, id),
              field.id,
              step.value,
            )
          : undefined;
      if (beside?.means === "unknown") throw new PlanStop(besideEntryText.zh, besideEntryText.en);
      const more = beside?.means === "more" ? beside.ids : undefined;
      const asked = step.value ?? "";
      if (beside) step = { ...step, value: undefined } as Step;
      const writing =
        step.value !== undefined && (step.action === "setValue" || step.action === "select");
      if (writing) guardWrite(app, field);
      const box = step.action === "setValue" ? await boxFor(app, field) : undefined;
      const held =
        lastKey?.index === index - 1 && lastKey.app === key(app) ? lastKey.view : undefined;
      lastKey = undefined;
      const facts = {
        web: field.web,
        step: press(field.role, field.name),
      };
      // Nothing holds this press back anyway.
      const free =
        step.action === "press" && !outward({ ...facts, appId: appIdOf(app), wrote, others });
      const read = free ? onHand(app) : undefined;
      const before =
        step.action === "press" && !inAlert && (last || again || !free)
          ? (held ?? (read ? linesOf(read) : await snapshot(app)))
          : undefined;
      const pad =
        !last && before && !blind(app) && (again || !free)
          ? keyOf(app, field, before.tree)
          : undefined;
      if (pad && before) {
        if (!free) await provenBefore(before.tree, app);
      } else if (step.action === "press" && !inAlert)
        await guardOutward(index, app, facts, cardOf(app, field.id));
      let open = "";
      try {
        if (inAlert) {
          ({ answer, open } = await pressInAlert(index, app, field, inAlert, label));
          unseen = undefined;
          rested = true;
        } else
          answer = await act(
            {
              tool: "ui_action",
              args: {
                app,
                ...window(),
                elementId: field.id,
                action: step.action,
                ...(step.value !== undefined ? { value: step.value } : {}),
                // As for `targets`: no field of the model's own call.
                ...(more ? { also: more } : {}),
              },
            } as ComputerInput,
            app,
            label,
            field,
          );
      } catch (error) {
        if (
          step.action === "setValue" &&
          error instanceof PlanStop &&
          error.detail?.startsWith("name_box_takes_keys")
        ) {
          // Only real keys count in this box, and Return with them: it can close in between.
          const enter = await returnNext(index, app, step);
          // The Return of the next step goes out with this one, so what counts is what comes after it.
          if (enter)
            await guardOutward(
              index + 1,
              app,
              nameKeys(field, step.value, enter),
              cardOf(app, field.id),
            );
          answer = await act(
            {
              tool: "keys",
              args: {
                app,
                ...window(),
                elementId: field.id,
                text: step.value ?? "",
                ...(enter ? { combo: enter } : {}),
              },
            } as ComputerInput,
            app,
            label,
            field,
          );
          if (enter) returnSent = index + 1;
        } else if (
          step.action === "setValue" &&
          error instanceof PlanStop &&
          TAKES_KEYS.test(error.detail ?? "")
        ) {
          // Typed part by part and read back by the host; anything short of that ends the plan.
          answer = await act(
            {
              tool: "keys",
              args: { app, ...window(), elementId: field.id, text: step.value ?? "" },
            } as ComputerInput,
            app,
            label,
            field,
          );
        } else {
          const entry =
            step.action === "setValue"
              ? await entryFor(app, field, step.value ?? "", error)
              : undefined;
          if (!entry) throw error;
          renaming = await rename(app, entry, step.value ?? "", label, window(), error);
        }
      }
      // The rest was planned for the option asked for; the page has acted on this one. Heard also
      // when the value was left out of the step as padding.
      if (answer?.choiceNow !== undefined) {
        wrote ||= writing;
        const { zh, en } = wrongChoiceText(String(answer.choiceNow), asked, local.deps.redactor);
        throw new PlanStop(zh, en);
      }
      // What follows acts on the selection, as after selecting several rows.
      if (beside && answer?.effect !== "confirmed")
        throw new PlanStop(
          "不能确认选中的正是要选的；先看界面再继续",
          "it could not be confirmed that exactly what was asked for is selected; look at the window before going on",
        );
      // The list was read again: the name is there, and the field it was typed in is gone.
      if (renaming !== undefined) wrote = true;
      else if (writing) {
        wrote = true;
        const again = wiped.findIndex((one) => one.app === app && isSame(one, field));
        if (again >= 0) wiped.splice(again, 1);
        // The driver read it back itself.
        if (answer?.effect !== "confirmed")
          remember(app, field, heldAs(answer, step.value ?? ""), true);
        else if (!box)
          sure.push({ app, role: field.role, name: field.name, text: step.value ?? "" });
        if (box)
          typedName({
            app,
            box,
            field,
            wanted: namesFor(box, step.value ?? "", heldAs(answer, step.value ?? "")),
          });
      }
      if (step.action === "select" && !writing && isEntry(field.role)) choice = field.id;
      if (step.action === "select" && !writing && !more) {
        const earlier = picks.get(context);
        const before = priors.get(key(app));
        picked = {
          app: key(app),
          id: field.id,
          ...(field.name ? { name: field.name } : {}),
          ...(earlier?.app === key(app) &&
          earlier.id !== field.id &&
          before?.elements.some((e) => e.id === earlier.id && e.selected)
            ? { over: { id: earlier.id, name: earlier.name ?? "" } }
            : {}),
        };
        picks.set(context, { ...picked, told: earlier?.told ?? false });
      }
      done =
        renaming ??
        `${step.action}${field.name ? ` "${shownName(field.name)}"` : ""}${more ? say(`（一起选中了 ${more.length + 1} 项）`, ` (${more.length + 1} entries selected)`) : ""}${open}`;
      if (answer?.selectedOnly) {
        const said = selectedOnlyText(isFinder(appIdOf(app)), field.name && shownName(field.name));
        done += say(`（${said.zh}）`, ` (${said.en})`);
        // The rest was written for an open folder: a paste would land in the wrong one, and a wait
        // ran its full five seconds.
        // A plan still being written: what follows Return says what it was meant for.
        const first = steps[index + 1];
        if (first && isReturn(first)) await source?.ready(index + 2, signal);
        const [next, after, then] = steps.slice(index + 1);
        const goesOn =
          renamesSelected(next, after, then) &&
          [next, after].every((s) => !s || key(appOf(s)) === key(app)) &&
          (await onlySelected(app, field));
        if (isFinder(appIdOf(app)) && needsOpen(next) && !goesOn)
          throw new PlanStop(said.zh, said.en);
      }
      if (beside?.means === "nothing")
        done += say(`（${spareValueText.zh}）`, ` (${spareValueText.en})`);
      if (step.action === "scrollTo") {
        const at = covered.findIndex((one) => one.app === key(app) && isSame(one, field));
        if (at >= 0) covered.splice(at, 1);
        if (answer?.effect === "unverified") {
          done += say(`（${maybeHiddenText.zh}）`, ` (${maybeHiddenText.en})`);
          covered.push({ app: key(app), id: field.id, role: field.role, name: field.name });
        }
      }
      if (pad && before) {
        const view = await keyAnswers(pad, app, before, free);
        lastKey = { index, app: key(app), view };
        unseen = undefined;
        rested = true;
      } else if (before) {
        await sleep(AFTER_CHANGE_MS, undefined, { signal });
        // A page may still be loading, and what was sent may be answered later: read at the end.
        const ends = LAST_LOOK && free && !field.web && index === lastActing();
        const seen = await look(app, { settle: ends }).catch(() => undefined);
        signal.throwIfAborted();
        const now = seen?.ok ? linesOf(seen) : undefined;
        const changed = !!now && !same(before, now);
        rested = changed;
        if (
          ends &&
          changed &&
          now.tree.settled?.stable &&
          !incomplete(now.tree) &&
          !(closingOf() && lostNames(before.tree, now.tree))
        )
          keep(app, now.tree);
        const pressed = {
          app,
          index,
          id: field.id,
          what: `${field.role}${field.name ? ` ${field.name}` : ""}`,
        };
        if (!field.web && savesDocument(field)) saveGiven = { index, app, before };
        unseen = same(before, now) ? { ...pressed, at: performance.now(), before } : undefined;
        // The next press may be meant for what this one opens; it must not land on a slow app.
        if (unseen && again) await reacts(unseen);
      }
    }
    const typeSaid = fileTypeNote(answer?.fileType as Parameters<typeof fileTypeNote>[0], zh);
    if (typeSaid) done += zh ? `（${typeSaid}）` : ` (${typeSaid})`;
    if (nameTyped?.app === app && step.action === "keys" && step.combo) {
      const last = step.combo.at(-1) ?? "";
      if (/^(?:return|enter|↩)$/i.test(last)) {
        const from = JSON.stringify(nameTyped.box.was);
        const why = await nameFailed();
        if (why) throw new PlanStop(why.zh, why.en);
        const to = JSON.stringify(namesSeen.at(-1));
        done += say(
          `（已在列表里核对改名：${from} → ${to}）`,
          ` (renamed as read back in the list: ${from} → ${to})`,
        );
      } else if (/^esc(?:ape)?$/i.test(last)) nameTyped = undefined;
    }
    focused =
      target &&
      (step.action === "focus" || step.action === "press" || step.action === "keys") &&
      FIELD.test(target.role) &&
      !step.combo
        ? { app: key(app), field: target }
        : undefined;
    if ((CHANGES_WINDOW.has(step.action) || step.combo) && !(ONE_REST && rested))
      await sleep(AFTER_CHANGE_MS, undefined, { signal });
    if (
      target?.name &&
      renaming === undefined &&
      (step.action === "setValue" || step.action === "select") &&
      step.value
    ) {
      const at = setKey(app, target);
      setHere.set(at, setHere.has(at) ? undefined : { id: target.id, value: step.value });
    } else setHere.clear();
    // Before sending, everything written is read back anyway.
    if (evidence.reread && !evidence.outward) evidence.readForModel = true;
    if (answer?.boxesUnread) {
      const names = (answer.boxesUnread as string[]).map((n) => local.deps.redactor.redact(n));
      const { zh, en } = boxesUnreadText(names);
      done += say(`（${zh}）`, ` (${en})`);
      evidence.boxesUnread.push(...names);
    }
    evidence.places.add(app);
    noteSetting(app, step, target);
    if (target?.name) evidence.acted.push(target.name);
    for (const ref of [step.target, ...(step.targets ?? []), step.to?.target])
      if (ref) evidence.acted.push(ref.name, ref.within ?? "");
    if (moves(step)) {
      evidence.movedUnchecked = true;
      movedAt = index;
    }
    // Moving between fields and selecting before typing show in what is typed next.
    const keyUnseen =
      step.action === "keys" &&
      !!step.combo &&
      // An older runner sends no word about it, which is no sign that anybody saw it work.
      (answer?.effect === "unverified" || (onRunner && !!answer?.ok && !answer.effect)) &&
      !MOVES_ONLY.test(step.combo.join("+").toLowerCase());
    evidence.lastKeyUnseen = keyUnseen && index === lastActing();
    if (keyUnseen && !evidence.lastKeyUnseen) evidence.keyUnseen = true;
    // Written without a look at the window: a step whose effect nobody can see ends the plan. Keys
    // are left to the closing sentence: moving the focus never shows in the tree.
    if (
      before &&
      step.action !== "keys" &&
      answer?.effect === "unverified" &&
      (await unchanged(app, before))
    )
      throw step.action === "scrollTo"
        ? new PlanStop(maybeHiddenText.zh, maybeHiddenText.en)
        : new PlanStop(
            "看不出这一步有没有生效，没有继续",
            "whether this step worked cannot be seen, so the plan did not go on",
          );
    return done;
  };
  /** The window after the last key of a pad: the next key starts from it instead of a new look. */
  let lastKey:
    | { index: number; app: string; view: NonNullable<Awaited<ReturnType<typeof snapshot>>> }
    | undefined;
  /** This button is one of those pressed one after another, in a window read whole just now. */
  /** The entry of a list this field is the name of, when the app would not take a value for it. */
  const entryFor = async (app: string, field: Found, value: string, error: unknown) => {
    if (!(error instanceof PlanStop) || !NOT_SETTABLE.test(error.detail ?? "")) return undefined;
    if (local.deps.platform !== "darwin" || field.web) return undefined;
    if (!value.trim() || /[\n\r\t/]/.test(value)) return undefined;
    const seen = await look(app);
    if (!seen.ok || incomplete(seen) || openDialogs(seen.elements).length) return undefined;
    staysIn(app, seen);
    const alike = seen.elements.filter((e) => e.role === field.role && e.name === field.name);
    const id = seen.elements.some((e) => e.id === field.id)
      ? field.id
      : alike.length === 1
        ? alike[0]?.id
        : undefined;
    return id === undefined ? undefined : entryOf(seen.elements, id);
  };
  /** Selects the entry, opens the field for its name, types the name and reads the list again. */
  const rename = async (
    app: string,
    entry: Entry,
    given: string,
    label: string,
    args: { window?: string },
    refusal: unknown,
  ): Promise<string> => {
    const name = nameAfter(entry.name, given.trim());
    const [was, now] = [JSON.stringify(entry.name), JSON.stringify(name)];
    if (name === entry.name)
      return `rename: ${say(`已经叫 ${now}`, `it is already called ${now}`)}`;
    if (taken(entry, name))
      throw new PlanStop(
        `没有改名：这里已经有一个 ${now}，${was} 保持原样。换个名字或先问用户，不要覆盖`,
        `not renamed: there already is a ${now} here, and ${was} was left as it is. Use another name or ask the person; do not replace it`,
      );
    const chosen = await act(
      {
        tool: "ui_action",
        args: { app, ...args, elementId: entry.id, action: "select" },
      } as ComputerInput,
      app,
      label,
      { role: "row", name: entry.name },
    );
    // The command acts on the selection.
    if (chosen?.effect !== "confirmed") throw refusal;
    let opened = false;
    for (const path of RENAME_MENUS) {
      try {
        await act(
          { tool: "ui_action", args: { app, ...args, action: "menu", path } } as ComputerInput,
          app,
          label,
        );
        opened = true;
        break;
      } catch (error) {
        if (!(error instanceof PlanStop) || !error.detail?.startsWith("menu_item_not_found"))
          throw error;
      }
    }
    // No such command in this app: what it said about the value stands.
    if (!opened) throw refusal;
    const since = performance.now();
    for (;;) {
      halt();
      const seen = await look(app, { naming: true });
      const field = seen.ok ? seen.naming : undefined;
      if (field?.name !== undefined && isNameOf(entry, field.name)) break;
      if (performance.now() - since > RENAME_MS)
        throw new PlanStop(
          `没有改名：${was} 的名字输入框没有打开，什么都没有输入。先看界面`,
          `not renamed: the field for the name of ${was} did not open, and nothing was typed. Look at the window first`,
        );
      await sleep(SOON_MS, undefined, { signal });
    }
    await act(
      { tool: "keys", args: { app, ...args, text: name, combo: ["enter"] } } as ComputerInput,
      app,
      label,
      { role: "row", name: entry.name },
    );
    for (const typed = performance.now(); ; ) {
      halt();
      const seen = await look(app);
      if (seen.ok && !alerts(app, true).length && !openDialogs(seen.elements).length) {
        if (!incomplete(seen) && renamedTo(namesBeside(seen.elements, name), entry.name, name))
          return say(
            `改名 ${was} → ${now}，已在列表里核对`,
            `renamed ${was} to ${now}, seen in the list`,
          );
      } else if (seen.ok) break;
      if (performance.now() - typed > RENAME_MS) break;
      await sleep(SOON_MS, undefined, { signal });
    }
    const asked = alerts(app, true)
      .map((d) => [d.title, d.text].filter(Boolean).join(": "))
      .filter(Boolean);
    throw new PlanStop(
      `${was} 的新名字 ${now} 已输入，但没有确认改成${asked.length ? `，应用提示：${JSON.stringify(asked.join("; "))}` : ""}。不能说已经改名；先看界面，不要直接重复`,
      `the new name ${now} for ${was} was typed, but the change is not confirmed${asked.length ? `; the app says: ${JSON.stringify(asked.join("; "))}` : ""}. Do not call it renamed; look at the window first and do not simply repeat it`,
    );
  };
  /** This field as the box for the name of an entry; costs a look only when no read has it. */
  const boxFor = async (app: string, field: Found) => {
    if (!maybeNameBox(field)) return undefined;
    const has = (seen: Tree | undefined) =>
      seen?.elements.some((e) => e.id === field.id) ? seen : undefined;
    let seen = has(kept(app)) ?? has(latest.get(key(app))?.tree) ?? has(priors.get(key(app)));
    if (!seen) {
      const now = await look(app);
      if (now.ok) seen = now;
    }
    return seen && nameBoxOf(seen.elements, field.id);
  };
  /** Typing leaves the file type standing when the app selected only what is before it. */
  const namesFor = (box: NameBox, text: string, held: string) =>
    held === text ? [text, nameAfter(box.was, text)] : [text, held];
  /** What the box holds after the step: a hidden file type was not typed a second time. */
  const heldAs = (said: { [field: string]: unknown } | undefined, text: string) =>
    said?.fileType === "left_out" ? withoutType(text) : text;
  /** The Return of the next step, when it belongs to the box this step fills. */
  const returnNext = async (index: number, app: string, step: Step) => {
    await source?.ready(index + 1, signal);
    const next = steps[index + 1];
    if (next?.action !== "keys" || !isReturn(next) || (next.repeat ?? 1) > 1) return undefined;
    const same = next.elementId === undefined || next.elementId === step.elementId;
    return key(appOf(next)) === key(app) && same && !next.target ? next.combo : undefined;
  };
  const nameKeys = (field: Found, text: string | undefined, combo: string[]) => ({
    web: field.web,
    step: { kind: "keys" as const, combo, text: text ?? "", role: field.role },
  });
  const namedAlready = async () => {
    if (!nameTyped) return false;
    const seen = await look(nameTyped.app);
    return (
      seen.ok &&
      !incomplete(seen) &&
      nameNow(seen.elements, nameTyped.box, nameTyped.wanted) === "renamed"
    );
  };
  const typedName = (typed: NonNullable<typeof nameTyped>) => {
    const earlier = nameTyped;
    if (earlier && (earlier.app !== typed.app || earlier.box.was !== typed.box.was))
      namesLost.push(earlier.wanted[0] ?? "");
    nameTyped = typed;
  };
  /**
   * What became of a typed name, from the list after its box has closed. Undefined once it is seen
   * there; else why it cannot be called renamed.
   */
  const nameFailed = async (): Promise<{ zh: string; en: string } | undefined> => {
    if (!nameTyped) return undefined;
    const { app, box, field, wanted } = nameTyped;
    const name = JSON.stringify(wanted[0]);
    let found: ReturnType<typeof nameNow> = "unknown";
    for (const since = performance.now(); ; ) {
      halt();
      const seen = await look(app);
      const asks =
        alerts(app, true).length > 0 || (seen.ok && openDialogs(seen.elements).length > 0);
      found =
        seen.ok && !incomplete(seen) && !asks ? nameNow(seen.elements, box, wanted) : "unknown";
      if (found === "renamed") {
        nameTyped = undefined;
        namesSeen.push(wanted[0] ?? "");
        // The box is gone, and what it held is the name in the list now.
        const at = writes.findIndex(
          (w) => w.app === app && w.role === field.role && w.name === field.name,
        );
        if (at >= 0) writes.splice(at, 1);
        return undefined;
      }
      if (asks || performance.now() - since > RENAME_MS) break;
      await sleep(SOON_MS, undefined, { signal });
    }
    // A list that hides file types shows the same name after "plain" became "plain.txt".
    if (found === "unchanged" && withoutType(wanted[0] ?? "") !== box.was)
      return {
        zh: `没有改名：输入框已关闭，列表里仍是 ${JSON.stringify(box.was)}，没有 ${name}。不能说已经改名；先看界面，再决定要不要重试`,
        en: `not renamed: the box has closed and the list still shows ${JSON.stringify(box.was)}, not ${name}. Do not call it renamed; look at the window before trying again`,
      };
    if (found === "open")
      return {
        zh: `名字 ${name} 只输入到了框里，框还开着，还没有改名。不能说已经改名；在这个框里按回车才会生效`,
        en: `the name ${name} is only in the box, which is still open, so nothing is renamed yet. Do not call it renamed; Return in that box makes it count`,
      };
    return {
      zh: `名字 ${name} 已输入，但在列表里没有核对到。不能说已经改名；先看界面，不要直接重复`,
      en: `the name ${name} was typed, but the list could not confirm it. Do not call it renamed; look at the window first and do not simply repeat it`,
    };
  };
  const keyOf = (app: string, field: Found, seen: Tree): PadKey | undefined => {
    if (incomplete(seen) || field.web || CODE_APPS.test(appIdOf(app)) || alerts(app, true).length)
      return undefined;
    // An element found by a filtered read can carry another id than in the whole one.
    const same = seen.elements.filter((e) => e.role === field.role && e.name === field.name);
    const id = seen.elements.some((e) => e.id === field.id)
      ? field.id
      : same.length === 1
        ? same[0]?.id
        : undefined;
    return id ? padKey(seen.elements, id) : undefined;
  };
  /** What was written before still has to be there, as before any press that may do something. */
  const provenBefore = async (seen: Tree, app: string) => {
    if (!wrote) return;
    sending = true;
    const read: typeof look = (other) =>
      key(other) === key(app) ? Promise.resolve(seen) : look(other);
    if (await confirmed(false, read)) return;
    const [z, e] = NOT_OUTWARD.outward_after_unconfirmed_write;
    throw new PlanStop(z, e);
  };
  /** Every key has to show what it did before the next one is pressed. */
  const keyAnswers = async (
    pad: PadKey,
    app: string,
    before: NonNullable<Awaited<ReturnType<typeof snapshot>>>,
    free: boolean,
  ) => {
    const since = performance.now();
    for (let pause = AFTER_CHANGE_MS; ; pause = POLL_MS) {
      await sleep(pause, undefined, { signal });
      halt();
      const now = await snapshot(app);
      const whole = !!now && now.id === before.id && !incomplete(now.tree);
      const said =
        whole && !alerts(app, true).length
          ? answers(pad, before.tree.elements, now.tree.elements)
          : "other";
      if (now && said === "fits") return now;
      // Held back by nothing before this rule: there any change in the same pad is enough.
      if (free && whole && !same(before, now) && padKey(now.tree.elements, pad.id)) return now;
      // A display may still be on its way; a slow app gets the time it gets elsewhere.
      if (performance.now() - since < (said === "none" ? SLOW_APP_MS : APPEAR_MS / 3)) continue;
      throw new PlanStop(
        said === "none"
          ? "按下之后几秒内显示的数没有变，没有再按别的"
          : "按下之后窗口的变化和这个键对不上，没有再按别的；先看下面的界面",
        said === "none"
          ? "the number shown did not change for several seconds after the press, so nothing more was pressed"
          : "what changed in the window after the press does not fit that key, so nothing more was pressed; look at the view below first",
      );
    }
  };
  /** A press without a visible effect gets the time a slow app needs before anything else is pressed. */
  const reacts = async (press: NonNullable<typeof unseen>) => {
    while (performance.now() - press.at < SLOW_APP_MS) {
      halt();
      await sleep(POLL_MS * 2, undefined, { signal });
      if (!(await unchanged(press.app, press.before))) {
        unseen = undefined;
        return;
      }
    }
    throw new PlanStop(
      "按下之后几秒内窗口没有变化，没有再按别的；应用可能反应慢",
      "nothing changed for several seconds after the press, so nothing more was pressed; the app may be slow",
    );
  };
  /**
   * Return right after text typed by this plan, in an app that shows no web pages: it closes a file
   * name or a path, which can be looked at and changed back. After a screenshot nobody knows
   * whether the window holds a page, and Finder's return was held back in every rename for it.
   */
  const commitsText = (index: number, app: string) => {
    // Text and return in one step type first and then press.
    const typed = steps[index]?.text !== undefined ? steps[index] : steps[index - 1];
    return (
      isLocalApp(appIdOf(app)) &&
      typed?.action === "keys" &&
      typed.text !== undefined &&
      (typed === steps[index] || !typed.combo) &&
      key(appOf(typed)) === key(app)
    );
  };
  /**
   * What return without a named element goes to in a local app, from a look taken now: a sheet that
   * only asks where to go, or the window itself with nothing open over it. Any other dialog may
   * replace, delete or send, and so may what could not be read whole.
   */
  const takesReturn = async (app: string): Promise<"sheet" | "window" | "unknown"> => {
    const seen = await look(app);
    if (!seen.ok || incomplete(seen) || webElements(seen.elements).size) return "unknown";
    const open = openDialogs(seen.elements);
    if (!open.length) return "window";
    return open.length === 1 && open[0]?.onlyFinds ? "sheet" : "unknown";
  };
  /** The next step is meant for the place the sheet leads to, not for the sheet. */
  const sheetCloses = async (app: string) => {
    const since = performance.now();
    for (;;) {
      halt();
      const seen = await look(app);
      if (seen.ok && !openDialogs(seen.elements).length) return;
      if (performance.now() - since > APPEAR_MS)
        throw new PlanStop(
          "按了 return，但那个框还开着（路径可能不对），后面的步骤没有执行",
          "return was sent but the sheet is still open (the path may be wrong), so nothing after it was run",
        );
      await sleep(SOON_MS, undefined, { signal });
    }
  };
  const baselineHasPage = (app: string) => {
    const seen = baselineOf(context, app);
    return (
      seen?.kind !== "tree" ||
      seen.lines.some((l) => /^\s*- (?:AXWebArea|Document|document web)\b/.test(l))
    );
  };
  /** Whether that step changed a setting or filled in a field, which may still have to be saved. */
  const noteSetting = (app: string, step: Step & { pointer?: PointerArgs }, target?: Found) => {
    const role = target?.role ?? "";
    const typed = step.text !== undefined || step.value !== undefined;
    const pressed = step.action === "press" || (step.action === "keys" && !typed);
    // In an app that shows no pages a text is a document or a name, kept the way that app does.
    const kept = isLocalApp(appIdOf(app)) && !target?.web && !SETTING.test(role);
    const changes =
      !!step.pointer ||
      (typed && !kept && !looksUp(role, target?.name)) ||
      (pressed && SETTING.test(role));
    const known = settings.get(key(app));
    const one = target && { id: target.id, role, name: target.name };
    if (changes)
      settings.set(key(app), {
        app,
        before: known ? known.before : priors.get(key(app)),
        // A click at a place names nothing; what it changed is seen by comparing.
        changed: [...(known?.changed ?? []), ...(one ? [one] : [])],
        pressed: [],
        at: performance.now(),
      });
    else if (known) {
      if (one && pressed) known.pressed.push(one);
      known.at = performance.now();
    }
  };
  /** Why the plan cannot say that what it changed is kept; undefined when nothing speaks against it. */
  const unsaved = async (
    said: readonly string[],
    sentence: string,
  ): Promise<{ zh: string; en: string } | undefined> => {
    const heldBack = !evidence.outward && keepsBackNow(said) && saysNothingSent(sentence);
    for (const { app, before: known, changed, pressed, at } of settings.values()) {
      const before = known ?? (beforeLast?.app === app ? beforeLast.view?.tree : undefined);
      const inLocalApp = isLocalApp(appIdOf(app));
      for (;;) {
        const now = await after(app, true);
        const readAt = reads.get(key(app))?.at ?? 0;
        if (!now.ok || incomplete(now) || !now.settled?.stable) {
          if (!changed.length) break;
          return {
            zh: "改过设置或填过内容之后，窗口没能完整读到，看不出是否还要保存",
            en: "after the change the window could not be read whole, so whether it still has to be saved is not known",
          };
        }
        const seen = before?.window.id === now.window.id ? before.elements : undefined;
        const all = [...changed, ...(seen ? changedSettings(seen, now.elements) : [])];
        if (!all.length) break;
        const open = unsavedChange(now.elements, seen, all, pressed, heldBack);
        if (open && "control" in open) {
          const { role, name, id } = open.control;
          const what = `${role}${name ? ` ${JSON.stringify(name.slice(0, 80))}` : ""} [id=${id}]`;
          return {
            zh: `改动可能还没保存：窗口里有还没按过的 ${what}。看过界面再决定要不要按`,
            en: `the change may not be saved yet: ${what} is there and was not pressed. Look at the window and decide whether to press it`,
          };
        }
        if (open)
          return {
            zh: `窗口里出现了未保存的提示：${JSON.stringify(open.notice.slice(0, 120))}`,
            en: `the window now says that something is not saved: ${JSON.stringify(open.notice.slice(0, 120))}`,
          };
        if (seen && same(linesOf(before as Tree), linesOf(now)))
          return {
            zh: "改过设置或填过内容之后，窗口和之前没有不同，看不出改动生效了",
            en: "the window looks the same as before the change, so nothing shows that it took effect",
          };
        // A bar with the button can come up a moment later. What went out and was confirmed since
        // needs no such wait.
        const due = at + ANSWERS_MS;
        if (inLocalApp || evidence.outward || readAt >= due) break;
        await sleep(Math.max(0, due - performance.now()), undefined, { signal });
        reads.delete(key(app));
      }
    }
    return undefined;
  };
  const remember = (app: string, field: Found, text: string, whole = false) => {
    const { role, name } = field;
    const at = writes.findIndex((w) => w.app === app && w.role === role && w.name === name);
    const entry = { app, role, ...(name !== undefined ? { name } : {}), text, whole };
    if (at >= 0) writes[at] = entry;
    else writes.push(entry);
  };

  /**
   * Elements a scrollTo of this plan could not show to be in view. A press goes to the element
   * itself, a drag to a place, where something else may lie. Only the model's next look settles it,
   * and that comes with the next call.
   */
  const covered: { app: string; id: string; role: string; name?: string | undefined }[] = [];
  /** The same element in another read: ids can differ, so role and name decide when it has one. */
  const isSame = (
    one: { id: string; role: string; name?: string | undefined },
    other: { id: string; role: string; name?: string | undefined },
  ) => one.id === other.id || (!!one.name && one.name === other.name && one.role === other.role);
  const drag = async (
    step: Step,
    app: string,
    label: string,
    window: { window?: string },
    index: number,
  ) => {
    const from = (await find(app, step)) as Found;
    const sourceWindow = belongs.get(placeOf(app))?.id;
    const to = (await find(app, step.to ?? {})) as Found;
    // Both ends in one window, or the other one's item of the same name would be taken.
    if (!windows.has(key(app)) && belongs.get(placeOf(app))?.id !== sourceWindow)
      throw notDragged();
    if (covered.some((one) => one.app === key(app) && (isSame(one, from) || isSame(one, to))))
      throw notDragged();
    if (to.name)
      await guardOutward(index, app, { web: to.web, step: { kind: "drag", toName: to.name } });
    // The screenshot-click gate comes before the picture it needs: its card can take a while.
    const pointer = (shot: string, x: number, y: number, end: { x: number; y: number }) =>
      ({
        tool: "pointer",
        args: { app, ...window, screenshotId: shot, kind: "drag", x, y, to: end },
      }) as ComputerInput;
    await allow(pointer("pending00", 0, 0, { x: 0, y: 0 }), app);
    const { host, token } = access();
    const shot = await host.call(
      "host.computer.screenshot",
      { token, app, ...window, maxEdge: 1568, maxBytes: 1024 * 1024 },
      signal,
    );
    if (!shot.ok)
      throw new PlanStop(
        `截不到窗口（${shot.code}）`,
        `the window could not be captured (${shot.code})`,
      );
    const seen = await tree(app);
    // Looked for again by name below, which has to be in the same window.
    staysIn(app, seen);
    const frame = seen.elements.find((e) => e.depth === 0 && e.bounds)?.bounds;
    // Rows shift when one is added, renamed or sorted, and with it an id can go. Its old place
    // then holds another item, so it is looked for again by name; without it nothing is dragged.
    const nowAt = (found: Found, ref: PlanTarget | undefined) => {
      const same = seen.elements.find((e) => e.id === found.id);
      if (same && plain(same.name) === plain(found.element?.name ?? found.name ?? same.name))
        return same;
      const name = ref?.name ?? found.name;
      const again = name
        ? matchTarget(seen.elements, ref ?? { name, role: found.role }, incomplete(seen))
        : undefined;
      if (!again?.ok)
        throw new PlanStop(
          "没有拖：要拖的东西或放下的位置在拖之前变了，按名称也不能确定是哪一个。看下面现在的界面再拖",
          "not dragged: what to drag, or the place to drop it, changed just before, and its name does not say which one it is now. Go by the view below, then drag",
        );
      return again.element;
    };
    const place = (at: { x: number; y: number } | undefined) => {
      const x = at && frame ? at.x - frame.x : -1;
      const y = at && frame ? at.y - frame.y : -1;
      if (!frame || x < 0 || y < 0 || x >= frame.width || y >= frame.height)
        throw new PlanStop(
          "要拖的位置不在窗口可见范围内，先 scrollTo",
          "a drag end is outside the visible window; use scrollTo first",
        );
      return { x: (x * shot.width) / frame.width, y: (y * shot.height) / frame.height };
    };
    const taken = nowAt(from, step.target as PlanTarget | undefined);
    const target = nowAt(to, step.to?.target as PlanTarget | undefined);
    const source = taken.bounds;
    const goal = target.bounds;
    const inView = (
      element: ComputerElement | undefined,
      at: { x: number; y: number } | undefined,
    ) => {
      if (element && at && outsideItsList(element, seen.elements, at)) throw notDragged();
      return at;
    };
    const start = place(inView(taken, gripPoint(taken, seen.elements, from.web)));
    const hold = gripPoint(target, seen.elements, to.web);
    const end = place(inView(target, goal && dropPoint(source, goal, from.role === to.role, hold)));
    const picture = pictureFrom(seen, { width: shot.width, scope: "window" });
    const answer = await act(pointer(shot.screenshotId, start.x, start.y, end), app, label, target);
    // Said here as well: the view at the end of a plan shows what is there, not what did not move.
    // A move can take a moment to show, and the row is marked before that.
    const since = performance.now();
    let seenAfter: ReturnType<typeof dragResult>;
    let last: Tree | undefined;
    do {
      await sleep(AFTER_CHANGE_MS, undefined, { signal });
      const now = await tree(app);
      last = now;
      seenAfter = incomplete(now) ? undefined : dragResult(picture, { ...start, to: end }, now, zh);
    } while (seenAfter?.still && performance.now() - since < DRAG_SHOWS_MS);
    dragSaid = seenAfter?.text ?? "";
    failed = seenAfter?.still === true;
    // What follows was planned for the moved item. A copy or an upload leaves it where it was, but
    // shows something new; steps that only look go on in any case.
    const shown = (read: Tree) =>
      treeText(read.elements).replace(/ \[id=[^\]]*\]| selected(?= |$)/gm, "");
    const next = steps[index + 1];
    if (failed && last && next && !PASSIVE.has(next.action) && shown(last) === shown(seen))
      throw new PlanStop(
        `拖动已经发出，但「${shownName(from.name)}」还在原处，窗口里也没有别的变化，所以没有继续后面的步骤${dragSaid}`,
        `the drag was sent, but "${shownName(from.name)}" is still where it was and nothing else in the window changed, so the steps after it were not run${dragSaid}`,
      );
    return answer;
  };

  const notDragged = () =>
    new PlanStop(
      "没有拖：要拖的东西或放下的位置可能被它所在的列表或区域遮住，那里显示的可能是别的内容。先看一眼界面，需要时滚动，再拖",
      "not dragged: what to drag, or the place to drop it, may be hidden by its list or the area around it, and something else may be shown there. Look at the window first, scroll if needed, then drag",
    );

  /**
   * Our own look after a press that only selected: this very element is selected and nothing else
   * in its list is. An unfinished read, another id or a second selected row is no confirmation.
   */
  const onlySelected = async (app: string, field: Found) => {
    const seen = await look(app).catch(() => undefined);
    signal.throwIfAborted();
    if (!seen?.ok || incomplete(seen) || paused()) return false;
    const byId = new Map(seen.elements.map((e) => [e.id, e]));
    const above = (e: ComputerElement | undefined) => {
      const line: ComputerElement[] = [];
      for (let at = e; at && line.length < 64; at = at.parent ? byId.get(at.parent) : undefined)
        line.push(at);
      return line;
    };
    const own = above(byId.get(field.id));
    const list = own.findIndex((e) => LIST_ROLE.test(e.role));
    if (list < 1 || (field.name && plain(own[0]?.name) !== plain(field.name))) return false;
    const mine = own.slice(0, list);
    if (!mine.some((e) => e.selected)) return false;
    return seen.elements.every((e) => {
      if (!e.selected || mine.includes(e)) return true;
      const line = above(e);
      // Another list, such as the sidebar, keeps its own selection.
      return !line.includes(own[list] as ComputerElement) || line.some((up) => mine.includes(up));
    });
  };

  /** Names only: a cell and the text in it are one item, so elements inside a hit are skipped. */
  const countOf = (seen: Tree, text: string) => {
    const part = plain(text).toLowerCase();
    const hits = seen.elements.filter((e) => plain(e.name).toLowerCase().includes(part));
    const ids = new Set(hits.map((e) => e.id));
    return hits.filter((e) => !e.parent || !ids.has(e.parent)).length;
  };
  /** Whether this check would have passed before the last acting step, or that cannot be told. */
  const alreadySo = (step: Step, app: string, hitNow?: ComputerElement) => {
    // Only the window before the last acting step is known.
    if (movedAt !== lastActing() || !beforeLast || beforeLast.app !== app) return false;
    const was = beforeLast.view?.tree;
    if (!was) return true;
    const cut = incomplete(was) || !!was.whole?.unlisted;
    if (step.count !== undefined && step.contains !== undefined)
      return cut || countOf(was, step.contains) === step.count;
    const hit = matchTarget(was.elements, step.target as PlanTarget, false);
    // Texts a window only displays are no elements. A read at rest that nothing cut short lists
    // every row and control, so one that is found now and was not among them is new.
    if (
      !step.absent &&
      !hit.ok &&
      hit.reason === "not_found" &&
      hitNow &&
      ITEM_ROLE.test(hitNow.role) &&
      !incomplete(was) &&
      was.settled?.stable
    )
      return was.elements.some((e) => plain(e.name) === plain(hitNow.name));
    if (step.absent) return hit.ok ? false : cut || hit.reason === "not_found";
    if (!hit.ok) return cut;
    return step.value === undefined || plain(hit.element.value) === plain(step.value);
  };
  /** A check that passed vouches for what it names, also for text typed where it could not be read. */
  const checked = (step: Step, app: string, hitNow?: ComputerElement) => {
    const said = [step.contains, step.target?.name, step.target?.within, step.value]
      .filter((name): name is string => !!name)
      .map(plain);
    evidence.checked.push(...said);
    // A text that was not in the window before the paste and is found now is what was pasted.
    if (unreadPaste && key(unreadPaste.app) === key(app) && !step.absent) {
      const were = unreadPaste.before.tree.elements.flatMap((e) => [plain(e.name), plain(e.value)]);
      const text = plain(step.contains ?? step.value ?? step.target?.name);
      if (text && !were.some((was) => was.includes(text))) unreadPaste = undefined;
    }
    if (
      !/^(?:AXWindow|AXWebArea|Document|Window|document web|frame)$/i.test(step.target?.role ?? "")
    )
      evidence.results.push(...said);
    // What was so before the paste, drag or click is no result of it.
    if (!alreadySo(step, app, hitNow)) evidence.movedUnchecked = false;
    evidence.checkAfter = true;
    evidence.keyUnseen = false;
    evidence.unproven = evidence.unproven.filter((text) => {
      const typed = plain(text);
      const last = typed.split("/").filter(Boolean).at(-1) ?? typed;
      return !said.some((name) => name === typed || name === last || name.startsWith(`${typed}.`));
    });
  };
  /**
   * A read that only looks again at what this plan just set, and found it so, tells the model
   * nothing it did not write itself. The element is the one written to (the same id, which stands
   * for its role, name and place; that holds in an incomplete read too), or, in a complete read,
   * the only one of its name. It must hold exactly the value written, and whatever else the read
   * returned may say nothing beyond that name and value. Any doubt counts as text for the model.
   */
  const rereads = (step: Step, app: string, seen: Tree, texts: readonly string[]) => {
    if (step.contains !== undefined) return false;
    let element: ComputerElement | undefined;
    if (step.elementId !== undefined) element = seen.elements.find((e) => e.id === step.elementId);
    else if (step.target) {
      const { name, role } = step.target;
      // Without `within`: a second element of this name anywhere could be the one that was set.
      const alone = matchTarget(seen.elements, { name, ...(role ? { role } : {}) }, false);
      if (alone.ok && matchTarget(seen.elements, step.target, false).ok) element = alone.element;
    }
    if (!element?.name || element.secure) return false;
    const set = setHere.get(setKey(app, element));
    if (!set || (set.id !== element.id && (step.elementId !== undefined || incomplete(seen))))
      return false;
    const name = plain(element.name);
    const wanted = plain(set.value);
    const held = plain(element.value);
    // Shown values are cut at 500 characters.
    if (!wanted || held !== wanted || held.length >= 500) return false;
    return texts.every((text) => {
      if (text === wanted) return true;
      const rest = text.replace(name, () => "").replace(/^[\s=:：]+|[\s=:：]+$/g, "");
      return text.includes(name) && (rest === "" || rest === wanted);
    });
  };
  /** The element a read names by id, and everything inside it, in the order of the window. */
  const subtree = (seen: Tree, id: string) => {
    const inside = new Set([id]);
    // A parent comes before what it holds.
    const found = seen.elements.filter((e) => {
      if (e.id !== id && !(e.parent && inside.has(e.parent))) return false;
      inside.add(e.id);
      return true;
    });
    if (found.length) return found;
    const more = seen.elements.length >= WHOLE_NODES;
    throw new PlanStop(
      more
        ? "这个元素不在读到的部分里（窗口太大），用 ui_tree 加 filter 找它"
        : "这个元素已经不在了，或者它的文字变了；按下面的界面用新的 id",
      more
        ? "this element is not in the part that was read (the window is too large); find it with ui_tree and filter"
        : "this element is gone, or its text changed; use the new id from the view below",
    );
  };
  /**
   * What a check or read looks at. Read steps in a row share one read of the whole window: always
   * when they name elements by id, which needs the whole window anyway, and by name only when that
   * read was complete, since a filter looks further into a large window than it does.
   */
  const readFor = async (step: Step, app: string, byId: string | undefined) => {
    const filter = byId ? undefined : (step.target?.name ?? step.contains);
    if (step.action === "read") {
      const held = kept(app, true);
      if (held && (!filter || !incomplete(held))) return held;
    }
    const read = () => tree(app, { ...(filter ? { filter } : {}), settle: true });
    let seen = await read();
    // Cut short only by a window that was still changing: a check gets one more look at it.
    if (step.action === "check" && incomplete(seen) && seen.settled?.stable === false) {
      halt();
      seen = await read();
    }
    if (!filter) keep(app, seen);
    return seen;
  };
  /**
   * Whether the last thing this plan did was a step in this app other than opening it. Only then is
   * a still window an answer: an app that is starting, or that another app hands something to, can
   * stand still first.
   */
  const promptedBy = (step: Step, app: string) => {
    const last = steps
      .slice(0, Math.max(0, steps.indexOf(step)))
      .findLast((s) => !PASSIVE.has(s.action));
    return !!last && last.action !== "open" && key(appOf(last)) === key(app);
  };
  /**
   * Whether this read could show that something is still coming, and shows that nothing is. A web
   * page never qualifies: it can fetch for seconds without any sign of it.
   */
  const idle = (seen: Tree, lines: string[], answeredMs: number) =>
    !incomplete(seen) &&
    !seen.busy &&
    !loading(lines) &&
    webElements(seen.elements).size === 0 &&
    // A window that holds nothing yet.
    seen.elements.length > 1 &&
    answeredMs < BUSY_ANSWER_MS;
  /** What is open over the window, for a wait that did not find its title. The names are quoted data. */
  const overWindow = (seen: Tree): [string, string] => {
    const open = openDialogs(seen.elements).at(-1);
    if (!open) return ["", ""];
    sheetNamed = true;
    const name = JSON.stringify(open.name.slice(0, 100));
    const fields = open.fields.length;
    const names = open.fields
      .filter(Boolean)
      .slice(0, 5)
      .map((field) => field.slice(0, 100));
    const named = names.length ? JSON.stringify(names) : "";
    return [
      `；窗口上开着一个${open.name ? `名为 ${name} 的` : "没有名称的"}对话框，里面有 ${fields} 个输入框${named && `：${named}`}`,
      `; a dialog ${open.name ? `called ${name}` : "without a name"} is open over the window, with ${fields} text field${fields === 1 ? "" : "s"}${named && `: ${named}`}`,
    ];
  };
  /**
   * The dialog the last action brought up, if there was none before it. Undefined when no read from
   * before it can tell: then what is open may be what the step before was meant to close.
   */
  const openedSince = (app: string, seen: Tree) => {
    const open = openDialogs(seen.elements);
    if (open.length !== 1) return undefined;
    const before = priors.get(key(app));
    if (before) return openDialogs(before.elements).length ? undefined : open[0];
    const start = trail.sent === 0 && atStart?.kind === "tree" ? atStart : undefined;
    return start?.windowId === seen.window.id && !start.lines.some((line) => DIALOG_LINE.test(line))
      ? open[0]
      : undefined;
  };
  /** Said once per run, and only of what the window shows: the entry selected before is not any more. */
  const replacedText = (elements: Tree["elements"] | undefined) => {
    const last = picks.get(context);
    const over = picked?.over;
    if (!elements || !picked || !over || !last || last.told || picked.app !== key(acted)) return "";
    const isSelected = (id: string) => elements.find((e) => e.id === id)?.selected === true;
    if (!isSelected(picked.id) || !elements.some((e) => e.id === over.id) || isSelected(over.id))
      return "";
    last.told = true;
    const [now, was] = [picked.name ?? "", over.name].map((t) => JSON.stringify(t.slice(0, 80)));
    return say(
      `现在只选中了 ${now}：每次 select 都会取代之前的选择，${was} 已经不再选中。要同时选中几项，用一个 select，在 targets 里把它们全部列出`,
      `Only ${now} is selected now: each select replaces the selection before it, and ${was} is no longer selected. To have several selected, use one select with all of them in targets`,
    );
  };
  /** Nothing appeared, went, moved or changed between two reads, as far as they show it. */
  const still = (a: ReturnType<typeof linesOf>, b: ReturnType<typeof linesOf>) =>
    a.tree.window.title === b.tree.window.title &&
    a.tree.whole?.unlisted === b.tree.whole?.unlisted &&
    same(a, b) &&
    treeChanges(a.lines, b.lines).moved === 0;
  /**
   * Whether exactly one line of the documents in the window reads like this. A text editor shows
   * its lines as one value, and no element is called like any of them.
   */
  const isLine = (seen: Tree, name: string) => {
    const wanted = plain(name);
    let hits = 0;
    for (const { role, value, secure } of seen.elements) {
      if (secure || !value?.includes("\n") || !FIELD.test(role)) continue;
      const lines = value.split("\n");
      // Shown values are cut at 500 characters, and the last line with them.
      if (value.length >= 500) lines.pop();
      hits += lines.filter((line) => wanted !== "" && plain(line) === wanted).length;
    }
    return hits === 1;
  };
  const wroteHere = (app: string, text: string | undefined) => {
    const wanted = plain(text).toLowerCase();
    return (
      wanted !== "" &&
      [...wroteEarlier, ...writes, ...sure].some(
        (write) => key(write.app) === key(app) && plain(write.text).toLowerCase() === wanted,
      )
    );
  };
  /**
   * Whether a check for this text asks if an entry is there that this run wrote into this app: in a
   * list of tasks a new one is itself a box that is not ticked. Only as the end of a plan: before
   * another step it may be a consent of the same words.
   */
  const ownEntry = async (app: string, text: string | undefined) => {
    if (!wroteHere(app, text)) return false;
    // Known already: no waiting for the rest of a plan that is still being written.
    if (steps.slice(next).some((step) => !PASSIVE.has(step.action))) return false;
    for (let at = next; source ? await source.ready(at, signal) : at < steps.length; at++)
      if (!PASSIVE.has((steps[at] as Step).action)) return false;
    return true;
  };
  /** What a check that names no state found on the box it names; undefined for anything else. */
  const lookedAt = async (
    app: string,
    text: string | undefined,
    first: BoxLooked | undefined,
    again: () => Promise<BoxLooked | undefined>,
  ): Promise<BoxLooked | undefined> => {
    let looked = first;
    // A box pressed a moment ago can show its old state: told to press it, the model would undo it.
    if (looked && !looked.on && trail.sent !== undefined) {
      halt();
      await sleep(BOX_AGAIN_MS, undefined, { signal });
      looked = (await again()) ?? looked;
    }
    return looked && !looked.on && (await ownEntry(app, text)) ? entryThere(looked) : looked;
  };
  /** The same for a text, when nothing but boxes and their labels holds it. */
  const boxOf = (seen: Tree, app: string, text: string) => {
    const wanted = plain(text).toLowerCase();
    // A field this run typed the same words into says nothing about the box.
    return boxesLooked(
      seen.elements.filter(
        (e) =>
          !e.secure &&
          (plain(e.name).toLowerCase().includes(wanted) ||
            (plain(e.value).toLowerCase().includes(wanted) && !wroteHere(app, e.value))),
      ),
      seen.elements,
    );
  };
  const boxOfText = (seen: Tree, app: string, text: string) =>
    lookedAt(app, text, boxOf(seen, app, text), async () =>
      boxOf(await tree(app, { filter: text, settle: true }), app, text),
    );
  const lookedText = (looked: BoxLooked | undefined) =>
    looked ? say(`（${looked.zh}）`, ` (${looked.en})`) : "";
  const holds = (seen: Tree, text: string) => {
    const wanted = plain(text).toLowerCase();
    return seen.elements.some(
      (e) => !e.secure && [e.name, e.value].some((t) => plain(t).toLowerCase().includes(wanted)),
    );
  };
  /** A check for a text anywhere in the window. */
  const holdsText = async (
    { contains: _, ...step }: Step,
    text: string,
    app: string,
    label: string,
    seen: Tree,
  ): Promise<string> => {
    const said = shownName(text);
    const found = holds(seen, text);
    const partial = incomplete(seen) || !!seen.whole?.unlisted;
    const passed = step.absent ? !found && !partial : found;
    const looked = step.absent ? undefined : await boxOfText(seen, app, text);
    await note(step, label, `check "${said}"`, passed && looked?.on !== false);
    if (looked && !looked.on)
      throw new PlanStop(`「${said}」：${looked.zh}`, `"${said}": ${looked.en}`);
    if (!passed)
      throw new PlanStop(
        `核对没有通过：窗口里${step.absent && found ? "还有" : partial ? "没有读到（窗口没有读全）" : "没有"}「${said}」`,
        `check failed: ${step.absent && found ? `"${said}" is still in the window` : `"${said}" was not found in the window${partial ? ", which was not read completely" : ""}`}`,
      );
    // Part of a longer text, or what a field holds, lets the plan go on but proves nothing for the
    // closing sentence: that takes one element of exactly this name, as with `target`.
    const named: Step = { ...step, target: { name: text } };
    const one = matchTarget(seen.elements, { name: text }, incomplete(seen));
    if (step.absent || one.ok) checked(named, app, one.ok ? one.element : undefined);
    return `check "${said}"${lookedText(looked)}`;
  };
  /**
   * A wait that names nothing: until the page has loaded and the window stands still. A window
   * without a page that already shows what the last step did needs only a moment of rest. While it
   * shows nothing of the kind the step may still be on its way, so that takes the longer time.
   */
  const standsStill = async (step: Step, app: string, label: string, about: string) => {
    const since = performance.now();
    const prompted = promptedBy(step, app);
    const before = prompted ? priors.get(key(app)) : undefined;
    const prior = before && linesOf(before);
    // A page can stand still for a while before it goes to the next one: there the time starts now.
    const read = prompted ? latest.get(key(app)) : undefined;
    const known = read && webElements(read.tree.elements).size === 0 ? read : undefined;
    let was = known && linesOf(known.tree);
    let stillSince = known?.at ?? since;
    let sameSince = stillSince;
    for (;;) {
      halt();
      if (paused()) throw touched();
      const asked = performance.now();
      const window = await tree(app);
      const at = performance.now();
      const view = linesOf(window);
      const { lines } = view;
      const shows = !!prior && idle(window, lines, at - asked) && !still(prior, view);
      const calm = !!was && !loading(lines) && !treeChanges(was.lines, lines).added.length;
      const equal = calm && !!was && still(was, view);
      if (calm && (at - stillSince >= STILL_MS || (shows && equal && at - sameSince >= REST_MS))) {
        // Two equal reads in a row: the end of the plan has no need to take them again.
        if (equal)
          keep(app, {
            ...window,
            settled: { stable: true, reads: 2, ms: Math.round(at - since) },
          });
        break;
      }
      // Measured from the last change: against the first read alone, whatever arrived after it
      // kept such a wait going to its end.
      if (!calm) stillSince = at;
      if (!equal) sameSince = at;
      was = view;
      if (at - since > WAIT_MS) {
        await note(step, label, `wait "${about}"`, false);
        throw new PlanStop(
          loading(lines)
            ? "等了 5 秒，页面还在加载"
            : "等了 5 秒，窗口还在变化；前面的步骤已经发出，按下面的界面继续",
          loading(lines)
            ? "the page was still loading after 5 s"
            : "the window was still changing after 5 s; the steps before this were sent, go on from the view below",
        );
      }
      // The next read takes time as well, and the window has to stand still only until its end.
      const until = shows ? sameSince + REST_MS : stillSince + STILL_MS;
      const left = until - at - (at - asked) + REST_SPARE_MS;
      await sleep(Math.min(POLL_MS, Math.max(20, left)), undefined, { signal });
    }
    await note(step, label, `wait "${about}"`, true);
  };
  const passive = async (step: Step, app: string, label: string): Promise<string> => {
    const byId = step.action === "read" || step.action === "wait" ? step.elementId : undefined;
    const about = shownName(
      step.target?.name ??
        step.title ??
        step.contains ??
        (byId && (shownElement(context, byId)?.name ?? byId)) ??
        say("页面加载", "page load"),
    );
    if (step.action === "wait") {
      const awaited = step.elementId;
      if (awaited !== undefined && !shownInRun(context, awaited))
        throw new PlanStop(
          "wait 的 elementId 不是你读到过的；还没出现的元素用 target 的准确名称等",
          "the elementId of this wait is not one you were shown; wait for an element that is not there yet by its exact name in target",
        );
      const text =
        awaited !== undefined || step.target || step.title || step.absent
          ? undefined
          : step.contains;
      if (awaited === undefined && !step.target && !step.title && text === undefined) {
        await standsStill(step, app, label, about);
        return `wait "${about}"`;
      }
      const since = performance.now();
      const mayEnd = promptedBy(step, app);
      // An item just created is called this only in the field that is open for its name.
      const wanted =
        step.title ?? (step.target?.role || step.target?.within ? undefined : step.target?.name);
      const names = mayEnd && !awaited && wanted !== undefined;
      // A role only says more about what is awaited: another panel is no less the answer for it.
      const looks = mayEnd && !awaited && step.target?.within === undefined;
      const forPanel = names || PANEL_ROLE.test(step.target?.role ?? "");
      let open = false;
      /** What opened since the last action, under another name than the plan expects. */
      let other: string | undefined;
      let quiet: { view: ReturnType<typeof linesOf>; at: number } | undefined;
      for (;;) {
        halt();
        if (paused()) throw touched();
        const asked = performance.now();
        const window = await tree(app, names ? { naming: true } : {});
        const answeredMs = performance.now() - asked;
        const view = linesOf(window);
        const { lines } = view;
        // A filter looks further into a large window than a read of all of it.
        const filter = step.target?.name ?? text;
        const seen = filter && incomplete(window) ? await tree(app, { filter }) : window;
        const there = awaited
          ? seen.elements.some((e) => e.id === awaited)
          : step.target
            ? matchTarget(seen.elements, step.target, false).ok
            : text !== undefined
              ? holds(seen, text) ||
                plain(seen.window.title).toLowerCase().includes(plain(text).toLowerCase())
              : plain(seen.elements[0]?.name ?? seen.window.title) === plain(step.title) ||
                openDialogs(seen.elements).some((d) => d.says(step.title as string));
        if (there) break;
        const opened = looks ? openedSince(app, window) : undefined;
        // Seen twice, so that a sheet still being filled is not judged by its first piece.
        if (forPanel && opened && opened.id === other && opened.onlyFinds) {
          const called = JSON.stringify(opened.name.slice(0, 100));
          await note(step, label, `wait "${about}"`, true);
          return `wait "${about}"${say(
            `（界面里没有这个名称；打开的是只有一个输入框的 ${called}，按它继续）`,
            ` (nothing here has that name; what opened is ${called} with its one text field, and the plan went on with that)`,
          )}`;
        }
        other = opened?.id;
        const field = names ? window.naming : undefined;
        if (field?.name !== undefined && plain(field.name) === plain(wanted)) break;
        // Seen twice: the return that closes such a field may still have been on its way.
        if (field && open) {
          await note(step, label, `wait "${about}"`, false);
          throw new PlanStop(
            `没有看到「${about}」。${nameFieldText(field, true).trim()}`,
            `"${about}" was not seen. ${nameFieldText(field, false).trim()}`,
          );
        }
        open = field !== undefined;
        if (!mayEnd || !idle(window, lines, answeredMs)) quiet = undefined;
        else if (!quiet || !still(quiet.view, view)) quiet = { view, at: performance.now() };
        const over = performance.now() - since > WAIT_MS;
        if (over || (quiet && performance.now() - quiet.at >= (opened ? STILL_MS : QUIET_MS))) {
          await note(step, label, `wait "${about}"`, false);
          const [z, e] = awaited
            ? [
                "，或者它的文字变了、窗口没有读全；用 target 的准确名称等",
                ", or its text changed or the window was too large to read whole; wait for it by its exact name in target",
              ]
            : step.title || opened
              ? overWindow(window)
              : ["", ""];
          if (over)
            throw new PlanStop(
              `等了 5 秒「${about}」没有出现${z}`,
              `"${about}" did not appear within 5 s${e}`,
            );
          const waitedFor = ((performance.now() - since) / 1000).toFixed(1);
          if (opened)
            throw new PlanStop(
              `等了 ${waitedFor} 秒没有看到「${about}」${z}。上一步打开的是它，所以没有再等；按下面现在的界面继续`,
              `"${about}" was not seen in ${waitedFor} s${e}. That is what the step before opened, so the wait ended; go on from the view below`,
            );
          throw new PlanStop(
            `等了 ${waitedFor} 秒没有看到「${about}」${z}。窗口一直没有变化，也没有在加载的迹象，所以没有等满 5 秒；它不会出现还是会晚一点出现，这里看不出来，按下面现在的界面决定`,
            `"${about}" was not seen in ${waitedFor} s${e}. The window did not change and shows no sign of loading, so the wait ended before its 5 s; whether it will still appear cannot be told from here, decide from the view below`,
          );
        }
        await sleep(POLL_MS, undefined, { signal });
      }
      // The page before may have held the text as well.
      if (text !== undefined) await standsStill(step, app, label, about);
      else await note(step, label, `wait "${about}"`, true);
      return `wait "${about}"`;
    }
    const seen = await readFor(step, app, byId);
    if (step.action === "check") {
      if (step.count !== undefined && step.contains !== undefined) {
        const parts = (read: Tree) => ({
          found: countOf(read, step.contains as string),
          partial: incomplete(read) || !!read.whole?.unlisted,
        });
        let { found, partial } = parts(seen);
        // Texts held back because an earlier password scan was reused are shown by a fresh one.
        if (partial && found === step.count) {
          halt();
          const fresh = await tree(app, { filter: step.contains });
          ({ found, partial } = parts(fresh));
        }
        const right = !partial && found === step.count;
        // Counting several boxes asks how many there are; one is as good as named.
        const looked =
          right && step.count === 1 ? await boxOfText(seen, app, step.contains) : undefined;
        await note(step, label, `check "${about}" × ${step.count}`, right && looked?.on !== false);
        if (looked && !looked.on)
          throw new PlanStop(`「${about}」：${looked.zh}`, `"${about}": ${looked.en}`);
        if (!right)
          throw partial && found === step.count
            ? new PlanStop(
                `数量没能确认：读到 ${found} 个名称里有「${about}」的，和计划一致，但窗口没有读全，不能排除还有别的`,
                `the number could not be confirmed: ${found} with "${about}" in their name were read, as planned, but the window was not read completely, so there may be more`,
              )
            : new PlanStop(
                `核对没有通过：名称里有「${about}」的有 ${found} 个${partial ? "以上" : ""}，计划里写的是 ${step.count} 个`,
                `check failed: ${found}${partial ? "+" : ""} elements have "${about}" in their name, the plan expects ${step.count}`,
              );
        checked(step, app);
        evidence.counted = true;
        return `check "${about}" × ${step.count}${lookedText(looked)}`;
      }
      if (step.contains !== undefined && step.target === undefined)
        return holdsText(step, step.contains, app, label, seen);
      // That something is absent takes the texts the window only displays into account too.
      const hit = matchTarget(
        seen.elements,
        step.target as PlanTarget,
        incomplete(seen) ||
          (!!step.absent &&
            !!seen.whole?.unlisted &&
            // A text the window only displays may be the very thing; one held back has its name.
            !(
              seen.whole.unlisted === seen.whole.withheld &&
              foundByName(step.target, context.computerElements?.values() ?? [])
            )),
      );
      const value = hit.ok ? plain(hit.element.value) : undefined;
      if (hit.ok && hit.element.valueUnread && step.value !== undefined)
        throw new PlanStop(
          `核对不了：「${shownName(hit.element.name)}」里的内容读不到，不一定是空的`,
          `not checked: what "${shownName(hit.element.name)}" holds could not be read; it is not known to be empty`,
        );
      const { name = "", role, within } = step.target ?? {};
      const line =
        !hit.ok &&
        hit.reason === "not_found" &&
        !role &&
        !within &&
        step.value === undefined &&
        isLine(seen, name);
      const passed = step.absent
        ? !hit.ok && hit.reason === "not_found" && !line
        : line ||
          (hit.ok &&
            (step.value === undefined ||
              value === plain(step.value) ||
              boxHolds(hit.element, step.value)));
      // One that was found is there, however much of the window was not read.
      const stillThere = !!step.absent && !hit.ok && (hit.count > 0 || line);
      const looked =
        passed && hit.ok && step.value === undefined
          ? await lookedAt(
              app,
              step.target?.name,
              boxLooked(hit.element, seen.elements),
              async () => {
                const now = await readFor(step, app, byId);
                const at = matchTarget(now.elements, step.target as PlanTarget, incomplete(now));
                return at.ok ? boxLooked(at.element, now.elements) : undefined;
              },
            )
          : undefined;
      await note(step, label, `check "${about}"`, passed && looked?.on !== false);
      if (looked && !looked.on)
        throw new PlanStop(`「${about}」：${looked.zh}`, `"${about}": ${looked.en}`);
      if (passed) {
        checked(step, app, hit.ok ? hit.element : undefined);
        return `check "${about}"${lookedText(looked)}`;
      }
      const now = hit.ok && !step.absent ? boxNow(hit.element) : ["", ""];
      throw new PlanStop(
        `核对没有通过：「${about}」${hit.ok || stillThere ? (step.absent ? "还在" : "的值不是计划里写的") : NOT_MATCHED[hit.reason][0]}${now[0] && `：${now[0]}`}`,
        `check failed: "${about}" ${hit.ok || stillThere ? (step.absent ? "is still there" : "does not hold the value the plan expects") : `(${NOT_MATCHED[hit.reason][1]})`}${now[1] && `: ${now[1]}`}`,
      );
    }
    const wanted = plain(step.contains ?? step.target?.name).toLowerCase();
    const texts: string[] = [];
    const states = new Map<string, string>();
    for (const e of byId ? subtree(seen, byId) : seen.elements) {
      if (e.secure) continue;
      const text = [plain(e.name), plain(e.value)].filter(Boolean).join(" = ");
      if (!text) continue;
      if (!text.toLowerCase().includes(wanted)) continue;
      const [zh, en] = boxNow(e);
      // Two boxes of one name can be in two states.
      if (zh) states.set(text, [states.get(text), say(zh, en)].filter(Boolean).join("; "));
      if (!texts.includes(text)) texts.push(text);
    }
    if (rereads(step, app, seen, texts)) {
      evidence.reread = true;
      // The value just set was read again and is the one that was set: as good as a check.
      evidence.results.push(...texts, ...texts.flatMap((text) => text.split(" = ")));
    } else evidence.readForModel = true;
    // An element that is there and empty is an answer; a text that is nowhere is not.
    const answered = texts.length > 0 || (!!byId && !wanted);
    await note(step, label, `read "${about}"`, answered);
    if (!answered)
      throw new PlanStop(`没有读到包含「${about}」的文字`, `no text containing "${about}"`);
    // Quoted as data; the untrusted line above the report covers it.
    const most = byId ? READ_INSIDE : READ_MAX;
    const rest = Math.max(0, texts.length - most);
    return `read "${about}": ${JSON.stringify(texts.slice(0, most).map((t) => t.slice(0, READ_CHARS) + (states.has(t) ? ` (${states.get(t)})` : "")))}${rest ? say(`（另有 ${rest} 条没有列出）`, ` (${rest} more not listed)`) : ""}`;
  };

  /** The island and the overlay show "3/7" next to what is being done. */
  const progress = (plan?: { step: number; of: number }) => {
    const held = local.computerGrants.runs.map.get(context.runId);
    if (!held) return;
    if (plan) held.plan = plan;
    else delete held.plan;
    local.computerGrants.runs.changed(held);
  };
  /**
   * What was written and is known to have arrived: read back before the form was sent (it had to be
   * for the plan to send it), or still in its field now.
   */
  const provenWrites = async () => {
    if (evidence.outward) return [...[...writes, ...sure].map((w) => w.text), ...namesSeen];
    const held: string[] = (await confirmed(true, (app) => after(app)))
      ? writes.map((w) => w.text)
      : [];
    held.push(...namesSeen);
    for (const app of new Set(sure.map((w) => w.app))) {
      const seen = await after(app);
      if (!seen.ok) continue;
      for (const w of sure.filter((item) => item.app === app)) {
        const wanted = plain(w.text);
        if (
          seen.elements.some(
            (e) => e.role === w.role && e.name === w.name && plain(e.value).includes(wanted),
          )
        )
          held.push(w.text);
      }
    }
    return held;
  };
  /**
   * What a read shows of the work of earlier plans, by the host's record of who wrote what: values
   * the bot wrote that are still in their fields, and values the person replaced since. A replaced
   * one is settled only if the sentence tells them the value that is there now.
   */
  const fromBefore = (seen: Tree | undefined, sentence: string) => {
    const bot = new Set(seen?.botFields);
    const person = new Set(seen?.personFields);
    const held: string[] = [];
    const theirs: string[] = [];
    for (const e of seen?.elements ?? []) {
      const now = plain(e.value);
      if (!now || e.secure || !e.name) continue;
      if (bot.has(e.id)) held.push(now);
      // One character is in most sentences by chance.
      if (!person.has(e.id) || now.length < 2 || !plain(sentence).includes(now)) continue;
      const mine = [...wroteEarlier, ...writes, ...sure].filter(
        (w) => w.role === e.role && w.name === e.name,
      );
      if (!mine.length) continue;
      theirs.push(e.name);
      held.push(now, ...mine.map((w) => w.text));
    }
    return { held, theirs };
  };
  /** Judges the closing sentence on a settled read taken after everything was delivered. */
  const verified = async (
    sentence: string,
  ): Promise<{ ok: true; text: string } | { ok: false; zh: string; en: string }> => {
    const last = beforeLast;
    const now = last ? await after(last.app, true) : undefined;
    const lines = now?.ok ? treeText(now.elements).split("\n") : undefined;
    const changes = last?.view && lines ? treeChanges(last.view.lines, lines) : undefined;
    const sameWindow = now?.ok && last?.view?.id === now.window.id;
    const text = (line: string) =>
      [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => {
        try {
          return String(JSON.parse(`"${m[1]}"`));
        } catch {
          return "";
        }
      });
    if (now?.ok) {
      evidence.places.add(now.window.title);
      for (const e of now.elements)
        if (/^(?:AXWindow|AXWebArea|AXHeading|Document|Window)$/.test(e.role) && e.name)
          evidence.places.add(e.name);
    }
    const runs = new RunsRepo(local.deps.db);
    const own = runs.get(context.runId);
    const asked = own?.userMessageId
      ? new MessagesRepo(local.deps.db).get(own.userMessageId)
      : undefined;
    // With what they added or corrected on the way: the task is what they want now.
    const added = asked?.content ? new ChatAdditionsRepo(local.deps.db).said(context.runId) : [];
    const request = asked?.content ? [asked.content, ...added].join("\n") : undefined;
    if (!request)
      return { ok: false, zh: "找不到用户的原话", en: "the person's message could not be read" };
    // A value another Bot named is no reason to pass over what a form already held.
    const mentioned = plain(personWords(local.deps.db, context.runId)).toLowerCase();
    const before = fromBefore(evidence.outward ? sentForm : now?.ok ? now : undefined, sentence);
    const renamed =
      lines &&
      now?.ok &&
      !incomplete(now) &&
      last?.app === args.app &&
      atStart?.kind === "tree" &&
      atStart.windowId === now.window.id
        ? renamedItem(atStart.lines, lines)
        : undefined;
    const open = now?.ok ? openDialogs(now.elements) : [];
    const unsavedFiles: string[] = [];
    for (const app of unfinishedIn(context).wrote) {
      const seen = await after(app).catch(() => undefined);
      signal.throwIfAborted();
      // Only a window that shows a file has something to save; a form or a list has not.
      if (seen?.ok && seen.window.document) unsavedFiles.push(JSON.stringify(seen.window.title));
    }
    const isPlace = (text: string) => [...evidence.places].some((place) => plain(place) === text);
    const verdict = closingVerdict({
      request,
      results: evidence.results.filter((text) => !isPlace(text)),
      wrote: [...[...wroteEarlier, ...writes, ...sure].map((w) => w.text), ...namesSeen],
      copied: unfinishedIn(context).copied,
      panels: open.map((d) => JSON.stringify((d.name || "?").slice(0, 120))),
      unsavedFiles,
      replaced:
        renamed && evidence.checkAfter && evidence.checked.includes(plain(renamed.now))
          ? [renamed.was]
          : [],
      written: [...(await provenWrites()), ...before.held],
      checked: evidence.outward || evidence.checkAfter ? evidence.checked : [],
      acted: evidence.acted.filter(Boolean),
      places: [...evidence.places],
      unproven: evidence.unproven,
      boxesUnread: evidence.boxesUnread,
      lastSeen:
        evidence.checkAfter || !sameWindow || !!changes?.added.length || !!changes?.removed.length,
      movedUnchecked: evidence.movedUnchecked,
      // Without a window to look at now, its change cannot speak for the last key either.
      keyUnseen: evidence.keyUnseen || (evidence.lastKeyUnseen && !evidence.checkAfter && !now?.ok),
      dialogs: unplanned(true).map((d) => JSON.stringify((d.text ?? d.title).slice(0, 120))),
      readForModel: evidence.readForModel,
      counted: evidence.counted && (evidence.outward || evidence.checkAfter),
      outward: evidence.outward,
      appeared: (sameWindow ? (changes?.added ?? []) : (lines ?? []))
        .filter((line) => !/ (?:secure)\b/.test(line))
        .flatMap(text)
        .filter(Boolean),
      leftover: filledBefore
        .filter(
          (field) =>
            ![...writes, ...sure].some((w) => w.name === field.name) &&
            !before.theirs.includes(field.name) &&
            !mentioned.includes(plain(field.value).toLowerCase()),
        )
        .map((field) => field.name),
    });
    if (!verdict.ok && !verdict.unproven) return verdict;
    if (unseenPaste)
      return {
        ok: false,
        zh: "粘贴之后窗口没有任何变化",
        en: "nothing in the window changed after the paste",
      };
    // "Do not send it" lets the plan end beside an unpressed button: only the person can say so.
    const unkept = await unsaved([personWords(local.deps.db, context.runId), ...added], sentence);
    if (unkept) return { ok: false, ...unkept };
    if (!verdict.ok) return verdict;
    return {
      ok: true,
      text: verdict.confirmed
        ? `${sentence}\n${say(`（窗口里显示：${verdict.confirmed}）`, `(The window shows: ${verdict.confirmed})`)}`
        : sentence,
    };
  };
  /**
   * Fields this plan wrote and the person changed since, from the host's record of who wrote what.
   * "✓ setValue" alone made the model put its own value back.
   */
  const takenBack = async () => {
    const mine = [...writes, ...sure];
    const found = new Map<string, { name: string; value?: string }>();
    for (const app of new Set(mine.map((w) => w.app))) {
      const seen = await after(app).catch(() => undefined);
      signal.throwIfAborted();
      if (!seen?.ok || !seen.personFields?.length) continue;
      const theirs = new Set(seen.personFields);
      for (const e of seen.elements)
        if (
          theirs.has(e.id) &&
          mine.some((w) => w.app === app && w.role === e.role && w.name === e.name)
        )
          found.set(`${key(app)}\n${e.role}\n${e.name ?? ""}`, {
            name: e.name ?? e.role,
            // Absent for a password field or a read that withheld values.
            ...(e.value !== undefined && !e.secure ? { value: e.value } : {}),
          });
    }
    return [...found.values()];
  };
  /**
   * The window for a plan that stopped in an app this run has not read: the ids of an earlier
   * message are gone, and the model would only ask for this read next. The read is an ordinary
   * ui_tree step, under a permission that is there already.
   */
  const firstLook = async (app: string): Promise<View> => {
    if (baselineOf(context, app) || source?.failure() || paused()) return undefined;
    const input = { tool: "ui_tree", args: { app, ...windowOf(app) } } as ComputerInput;
    const call = { id: prepared.call.id, tool: input.tool, input: input.args };
    if (!local.computerGrants.token(context.runId)) return undefined;
    const decision = await local.computerGrants.authorize(
      context,
      { ...call, standingOnly: true },
      signal,
    );
    if (!decision.allow) return undefined;
    // As a part of this plan: a call of its own would wait for the plans that wait for this one.
    const own: PlanHooks = { watch: (host) => host, label: (row) => row };
    const seen = await single(run, { ...prepared, call }, input, signal, own);
    return seen.isError ? undefined : { text: seen.text };
  };
  const windowOf = (app: string) => {
    const id = windows.get(key(app));
    return id ? { window: id } : {};
  };
  let stop: { index: number; text: string } | undefined;
  /** The line of the report that says a text had no field, which advises to name one. */
  let withoutField = -1;
  let doubtful = false;
  let next = 0;
  try {
    for (let index = 0; source ? await source.ready(index, outer) : index < steps.length; index++) {
      const step = steps[index] as Step;
      next = index + 1;
      const label = `${index + 1}/${whole() ? steps.length : "…"}`;
      try {
        halt();
        progress({ step: index + 1, of: Math.max(steps.length, index + 1) });
        if (performance.now() - started - waited > PLAN_MS)
          throw new PlanStop(
            "计划超过 60 秒，没有继续",
            "the plan ran past 60 s and did not go on",
          );
        failed = false;
        const left = PLAN_MS - (performance.now() - started - waited);
        const limit = Math.max(STEP_LEAST_MS, Math.min(STEP_MS, left));
        const did = await within(context.runId, limit, outer, (limited) => {
          signal = limited;
          return perform(step, index, label);
        });
        signal = outer;
        if (movesWindows(step)) openings++;
        report.push(`${label} ${failed || unseenPaste?.index === index ? "⚠" : "✓"} ${did}`);
        if (failed) doubtful = true;
      } catch (error) {
        signal = outer;
        signal.throwIfAborted();
        if (error instanceof TookTooLong) {
          over = true;
          const sent = !PASSIVE.has(step.action);
          stop = {
            index,
            text: say(
              `这一步 ${error.seconds} 秒没有结束，已经停止等待${sent ? "；它可能已经发出，先看界面，不要直接重做" : ""}`,
              `this step did not finish within ${error.seconds} s and is no longer waited for${sent ? "; it may have been sent, so look at the window before repeating it" : ""}`,
            ),
          };
        } else if (error instanceof PlanStop) {
          stop = { index, text: zh ? error.zh : error.en };
          if (error.detail === "focus_check_unavailable_use_elementId")
            withoutField = report.length;
          // The reply broke off while this step was under way: its input can be in already.
          if (error.zh === source?.failure()?.zh && trail.handed === index)
            stop.text += say(
              "。这一步当时正在进行，可能已经做了：先看界面，不要直接重做",
              ". This step was under way and may have been done: look at the window first, do not simply repeat it",
            );
        } else if (trail.sent === undefined) throw error;
        else {
          noteBrokenAfter(run, "ui_action", error);
          stop = {
            index,
            text:
              trail.sent === index
                ? brokenAfterDelivery(context.language, true)
                : say(
                    "Pi Bot 自己出了错，这一步没有发出去；前面打勾的步骤已经发出，不要重做",
                    "Pi Bot itself hit an error and this step was not delivered; the steps ticked above were, do not repeat them",
                  ),
          };
        }
        report.push(`${label} ✗ ${step.action}: ${stop.text}`);
        break;
      }
    }
  } finally {
    progress();
    wroteInRun.set(context, [...wroteEarlier, ...writes, ...sure].slice(-WRITES_KEPT));
  }
  signal = trail.closing();
  if (!stop && unseenPaste) await pasteArrives();
  // The box can also have closed without Return, or still be open.
  const unlisted = stop ? undefined : await nameFailed();
  if (unlisted) report.push(`⚠ ${say(unlisted.zh, unlisted.en)}`);
  if (namesLost.length) {
    const names = namesLost.map((name) => JSON.stringify(name)).join(", ");
    report.push(
      say(
        `⚠ ${names} 输入后没有核对列表，不能说已经改名；先看界面`,
        `⚠ ${names}: typed, but the list was not checked afterwards. Do not call it renamed; look at the window first`,
      ),
    );
  }
  const unnamed = !!unlisted || namesLost.length > 0;
  // Not a step that failed: the plan itself ends here.
  const broken = stop ? undefined : source?.failure();
  // Nothing went out and nobody is told: a look now would count as shown what the model never saw.
  const lost = source?.failure();
  if (lost?.dropped && !source?.told()) return { text: zh ? lost.zh : lost.en, isError: true };
  source?.tell();
  const unread = stop || broken ? undefined : source ? source.unread() : args.planUnread;
  if (broken) stop = { index: next, text: zh ? broken.zh : broken.en };
  else if (unread !== undefined)
    stop = {
      index: steps.length,
      text: say(
        `plan 的第 ${unread} 行不是一个步骤，从这一行起都没有执行。每行以这些词之一开头：${PLAN_VERBS}`,
        `line ${unread} of plan is not a step; nothing from that line on was run. A line starts with one of: ${PLAN_VERBS}`,
      ),
    };
  if (stop && stop.index >= next) report.push(`✗ ${stop.text}`);
  if (local.computerGrants.stoppedByUser(context.runId))
    return { text: STOPPED_BY_USER, isError: true };
  // A step that was never tried is still to do.
  const from = stop ? (stop.index >= next ? stop.index : stop.index + 1) : 0;
  const left = stop ? steps.slice(from).map((s, i) => `${from + i + 1} ${s.action}`) : [];
  trail.left = left;
  // One read after the last action is what is shown and what everything below is judged on; an app
  // it does not cover is read on its own.
  const sentence = closingOf();
  const judged = writes.length > 0 || sure.length > 0 || !!unseen || (!stop && !!sentence);
  const mine = windows.get(key(acted));
  // Read in another window than the one looked at last: what the step did shows there.
  const where = mine ?? tookIt ?? actsElsewhere(context, acted, meantFor);
  const kin = kept(acted, true);
  const have = kin && (where === mine || kin.window.id === where) ? kin : undefined;
  const final = steps[lastActing()];
  const wanted = {
    ...(judged ? { nodes: WHOLE_NODES } : {}),
    ...(have ? { have } : {}),
    ...(sheetNamed ? { sheetNamed } : {}),
    expected: planned,
    opener: opener(),
    scrolled: scrollKeys(final?.combo),
    // What such a step opens is a window of its own, and the plan's own window shows nothing of it.
    follow: opensPanel(final?.combo) || /^(?:press|menu)$/.test(final?.action ?? ""),
    ...(choice !== undefined ? { chosen: choice } : {}),
  };
  // Without a name, a look at the app answered with this window so far.
  const usual = mine ?? looked.get(key(acted))?.from;
  let shown = await view(acted, where, wanted);
  // It closed meanwhile.
  if (!shown && where !== mine) shown = await view(acted, mine, wanted);
  const replaced = replacedText(shown?.tree?.elements);
  if (replaced) report.push(replaced);
  else if (shown?.selected) report.push(local.deps.redactor.redact(shown.selected));
  const fresh = stop && !shown ? await firstLook(acted) : undefined;
  if (shown?.tree && (shown.window === mine || shown.tree.window.id === usual))
    keep(acted, shown.tree);
  if (shown?.tree) noteLooked(acted, shown.tree);
  // Without its tree, the view still says what came up.
  else if (shown?.from !== undefined)
    looked.set(key(acted), {
      from: shown.from,
      dialogs: [...(shown.dialogs ?? []), ...(shown.panels ?? [])],
    });
  /** What came up unplanned and is still open: windows of their own, and a sheet since the last action. */
  const unplanned = (known = false) =>
    [...looked].flatMap(([app, seen]) => [
      ...alerts(app, known),
      // The view leaves out a sheet that was there before; a read of the plan's own does not.
      ...(app === key(acted) && (!seen.tree || openedSince(app, seen.tree))
        ? seen.dialogs.filter(
            (d) => !ownWindow(d) && !planned(d) && (known || !ownPanel(app, seen.from, d)),
          )
        : []),
    ]);
  const surprise = stop ? [] : unplanned();
  if (surprise.length) {
    const last = lastActing();
    if (report[last]) report[last] = report[last].replace("✓", "⚠");
    if (!shown?.dialogs?.length) report.push(tellDialogs(context, surprise, zh));
  }
  const proved = !writes.length && !unprovable ? true : await confirmed(false, (app) => after(app));
  const head = stop
    ? say(
        `计划停在第 ${Math.min(stop.index + 1, steps.length)}/${steps.length} 步，已完成 ${Math.min(stop.index, next)} 步。只发剩余步骤，不要重放`,
        `The plan stopped at step ${Math.min(stop.index + 1, steps.length)} of ${steps.length}; ${Math.min(stop.index, next)} done. Send only what remains, do not replay it`,
      )
    : surprise.length || unseenPaste || unnamed || (doubtful && !evidence.checkAfter)
      ? say(
          `计划的 ${steps.length} 步都已发出，但带 ⚠ 的没有做成或还不确定，不能说已经完成`,
          `All ${steps.length} steps of the plan were sent, but what is marked ⚠ did not work or is in doubt; do not call it done`,
        )
      : say(`计划的 ${steps.length} 步都已完成`, `All ${steps.length} steps of the plan are done`);
  const written =
    writes.length || unprovable
      ? `\n${proved ? say("填写的内容已读回，和计划一致", "What was written was read back and matches the plan") : say("填写的内容有的没能读回核对，以界面显示的为准", "Some of what was written could not be read back; go by what the window shows")}`
      : "";
  const theirs = await takenBack();
  if (theirs.length) {
    const list = theirs.map(({ name, value }) => {
      const now = value === undefined ? "" : JSON.stringify(plain(value).slice(0, 80));
      return zh
        ? `「${shownName(name)}」${now && `（现在是 ${now}）`}`
        : `"${shownName(name)}"${now && ` (now ${now})`}`;
    });
    report.push(
      say(
        `计划写入之后，用户自己改了 ${list.join("、")}：这是用户的内容，保持不变，不要改回。继续其余步骤，最后告诉用户保留了他们的值`,
        `After the plan wrote it, the person changed ${list.join(", ")}: it is theirs and stays as it is; do not put your value back. Go on with the rest, and tell them at the end that you kept their value`,
      ),
    );
  }
  // The sentence was written before the person changed something, so the model words the answer.
  const closing =
    stop || !sentence
      ? undefined
      : unnamed
        ? {
            ok: false as const,
            zh: "新名字没有在列表里核对到",
            en: "the list does not show the new name",
          }
        : theirs.length
          ? {
              ok: false as const,
              zh: "用户改了计划写过的内容",
              en: "the person changed something the plan wrote",
            }
          : repeat
            ? {
                ok: false as const,
                zh: "按钮在用户同意后又按了一次",
                en: "a button was pressed again after the person's yes",
              }
            : await verified(sentence);
  // Judged on what the window shows after the last step, not on "the press was sent".
  let lastSeen: Awaited<ReturnType<typeof snapshot>>;
  if (unseen) {
    const now = kept(unseen.app);
    // The shared read can show that it worked. That it did not takes a look as late as possible.
    const changed = !!now && !same(unseen.before, linesOf(now));
    if (!changed) lastSeen = await snapshot(unseen.app);
    if (changed || !same(unseen.before, lastSeen)) unseen = undefined;
  }
  // Read after the press: some apps only take a mark out of the title when they save.
  const saving =
    saveGiven && !stop && !surprise.length && saveGiven.index === lastActing()
      ? saveGiven
      : undefined;
  if (saving) lastSeen ??= await snapshot(saving.app);
  const outcome =
    saving && lastSeen
      ? afterSave(saving.before.tree, lastSeen.tree, !incomplete(lastSeen.tree))
      : undefined;
  if (unseen && outcome !== "saved") {
    const lines = viewLines(context, unseen.app);
    notePress(context, unseen, lines, lines);
  }
  if (outcome === "saved")
    report.push(
      say(
        "应用自己的保存命令已经发出一次，窗口标题里的未保存标记随后消失了：已经保存。窗口里的内容对的话，任务就完成了：直接用一句话告诉用户已经写好并保存，不要再按，也不要问用户。内容不对就先改正再保存",
        "The app's own Save command was given once and the unsaved mark in the window title went away: it is saved. If the window holds what was to be saved, the task is done: tell the person in one plain sentence that it is written and saved. Do not press it again and do not ask them. If the content is wrong, correct it first and save again",
      ),
    );
  else if (outcome === "marked")
    report.push(
      say(
        "应用自己的保存命令已经发出一次，但窗口仍然标着未保存，所以不能说已经保存。先用 ui_tree 再看一次；标记还在，就换一种方式保存（例如快捷键）；还是不行，就如实告诉用户没有保存",
        "The app's own Save command was given once, but the window still marks its document as unsaved, so do not call it saved. Look once more with ui_tree; if the mark is still there, save another way (the shortcut, for example); if that fails too, tell the person plainly that it is not saved",
      ),
    );
  else if (unseen && unseen.index !== repeat?.index) {
    if (outcome === "unknown")
      report.push(
        say(
          "应用自己的保存命令已经发出一次，窗口没有显示错误，也没有显示已经保存；很多应用保存后什么都不显示。不要再按，也不要问用户怎么办。窗口里的内容对的话，用一句话如实告诉用户：已经写好，保存命令已发出，应用没有报错，但没能确认已经保存；不能说「已保存」。内容不对就先改正再保存",
          "The app's own Save command was given once; the window shows no error, and nothing that says it was saved. Many apps show nothing when they save. Do not press it again and do not ask the person what to do. If the window holds what was to be saved, tell them in one plain sentence that it is written, that Save was given and the app showed no error, and that you could not confirm the saving; do not say that it is saved. If the content is wrong, correct it first and save again",
        ),
      );
    else
      report.push(
        say(
          "最后一次按下只发出过一次，算数；但窗口没有任何变化，看不出页面收到了它，不能说已经提交。不要再按，用 ui_tree 再看一次（不要用 wait_for_user 等页面）；还是没有变化，就如实告诉用户「按过一次，页面没有显示确认」，请用户决定怎么办",
          "The last press was sent once and counts, but the window has not changed and nothing shows that the page took it, so do not call it submitted. Do not press it again; look once more with ui_tree (never wait_for_user for a page), and if nothing changed tell the user exactly that: it was pressed once, no confirmation is shown, and ask them what to do",
        ),
      );
  }
  const advice = sendAdvice;
  if (advice && !report.some((line) => line.includes(advice))) report.push(advice);
  const again = repeat?.text;
  if (again && !report.some((line) => line.includes(again))) report.push(again);
  // On Linux a file name typed next has no field when the save dialog can't be seen, and the only
  // field in view is the document's.
  const stoppedAfterSave =
    !!stop &&
    local.deps.platform === "linux" &&
    stop.index > saveSent &&
    steps.slice(saveSent + 1, stop.index).every((step) => PASSIVE.has(step.action));
  if (
    (stop ? stoppedAfterSave : saveSent === lastActing()) &&
    !surprise.length &&
    saveSent >= 0 &&
    shown?.read &&
    quietAfterSave(shown.read)
  ) {
    // The one field in view is the document's, so that advice would put the name there.
    if (stop && withoutField >= 0)
      report[withoutField] = `${stop.index + 1}/${steps.length} ✗ keys: ${say(
        "这一步没有指明写进哪个输入框，所以没有按下任何键，也没有输入任何文字。不要说按过或输入过",
        "this step named no field, so no key was pressed and no text was typed. Do not say that it was",
      )}`;
    report.push(saveSentText(local.deps.platform, zh ? "zh" : "en"));
  }
  signal.throwIfAborted();
  // Written in advance, so it may say "saved" where nothing shows that.
  const unconfirmed = outcome === "marked" || (outcome === "unknown" && !!unseen);
  if (closing?.ok && !unconfirmed && context.sayVerified) {
    context.sayVerified(closing.text);
    return {
      // Kept for the next message of this chat; the model is not asked again for this one.
      text: `${head}${written}\n${untrusted}\n${report.join("\n")}\n${say("已经替你把这句话告诉用户，这一轮结束", "This was shown to the person as your reply and the turn is over")}: ${closing.text}`,
      terminate: true,
    };
  }
  if (closing?.ok && unconfirmed && context.sayVerified)
    report.push(
      say(
        "closing 没有显示（没能确认已经保存）：按上面说的如实回答",
        "closing was not shown (the saving is not confirmed): answer truthfully as said above",
      ),
    );
  if (closing && !closing.ok)
    report.push(
      say(
        `closing 没有显示（${closing.zh}）：核对后由你如实回答`,
        `closing was not shown (${closing.en}): check, then answer truthfully yourself`,
      ),
    );
  return {
    text: `${head}${written}\n${untrusted}\n${report.join("\n")}${left.length ? `\n${say("未执行", "Not run")}: ${left.join(", ")}` : ""}${shown || fresh ? `\n${(shown ?? fresh)?.text}` : `\n${say("这次没有附上界面，需要时用 ui_tree 或 screenshot 看", "No view is attached this time; use ui_tree or screenshot if you need one")}`}`,
    ...(shown?.images ? { images: shown.images } : {}),
    ...(stop ? { isError: true } : {}),
  };
}
