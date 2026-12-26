import {
  type ComputerUiAction,
  type HostComputerParams,
  type HostComputerResults,
  isValue,
  tookValue,
} from "@pibot/protocol-base";
import {
  arrive,
  type Call,
  forgetWindows,
  keysWindow,
  noteActed,
  resolveApp,
  resolveWindow,
  runningApps,
  type ServiceContext,
  type WindowFacts,
  windowKey,
  windowsOf,
} from "../core/context.ts";
import {
  ComputerError,
  defaultDisposition,
  deliveryUnknown,
  keyAfterText,
  notDelivered,
  READ_UNCHANGED,
} from "../core/errors.ts";
import type {
  AppInfo,
  ForegroundBorrow,
  Point,
  RawElement,
  Rect,
  UiEffect,
  WindowInfo,
} from "../core/types.ts";
import { isWindowLayer } from "../core/types.ts";
import { offscreenDetail } from "../core/window-visibility.ts";
import { menuPathRefusal } from "../guard/blocklist.ts";
import {
  assertAppShortcut,
  assertFrontmost,
  isNonTextShortcut,
  normalizedKeys,
} from "../guard/foreground.ts";
import {
  comboEffect,
  editsAfterTab,
  isMovementChord,
  isNavigationCombo,
} from "../guard/key-sequence.ts";
import { assertStillThere, readSince } from "./aimed-at.ts";
import {
  assertNoAutofillPanel,
  assertNotAutofillAt,
  assertNotAutofillFocused,
  refuseAutofill,
} from "./autofill.ts";
import { isEscape, noteCalendar, startStep } from "./calendar-note.ts";
import {
  CARET_UNKNOWN,
  type CaretState,
  caretFor,
  noteCaretClick,
  noteCaretKeys,
  noteCaretWrite,
  stillInFront,
} from "./caret-note.ts";
import { chooseEntry } from "./choose-entry.ts";
import { assertRetry, labelAt, noteClick, onlyPlacesCursor, spendRetry } from "./click-retry.ts";
import { type CommandTarget, commandWindow, forgetMeant } from "./command-window.ts";
import { cutsItem, cutsKeys, watchCut } from "./cut-copy.ts";
import {
  dateDigits,
  datePartOf,
  parseDate,
  readDateField,
  stepDate,
  stepDatePart,
} from "./date-steps.ts";
import {
  earlierId,
  earlierWindow,
  findEarlier,
  forgetEarlierIds,
  sameElement,
} from "./earlier-ids.ts";
import {
  assertFilled,
  assertFocusWritable,
  assertNoneHeld,
  assertNotTheirsSince,
  assertPointWritable,
  assertWritable,
  datesUnread,
  focusTextField,
  forgetFilled,
  hasFilled,
  holdsChoice,
  isHeld,
  noteActing,
  noteConfirmed,
  noteFilled,
  noteRefusedPart,
  noteTyping,
  noteUnreadable,
  noteValue,
  noteWrite,
  untilTheyLeaveForm,
} from "./field-guard.ts";
import { focusValue } from "./focus-value.ts";
import { inside, toGlobal } from "./frames.ts";
import {
  type Begun,
  begin,
  keepWindows,
  lastField,
  noteKeysField,
  takesFreeText,
} from "./last-field.ts";
import { isCommand, listKeepsKeyboard, noteCommand } from "./list-focus.ts";
import { entryNamed, type NameBox, nameBoxIn } from "./name-box.ts";
import {
  keepsOld,
  namedValue,
  nearFrame,
  placeOf,
  selectedHere,
  selectedSomewhere,
  textIn,
} from "./named-text.ts";
import {
  assertClickOnce,
  assertOnce,
  assertPageOnce,
  assertReturnOnce,
  assertSinglePress,
  type Button,
  buttonAt,
  entryOf,
  focusedElement,
  guarded,
  hasSent,
  looksUp,
  noteEntered,
  type PageRead,
  pageOf,
  pressOnce,
  returnSubmits,
  sendsForm,
} from "./once-guard.ts";
import {
  chooseInList,
  closeList,
  listOpen,
  noteList,
  noteListAfter,
  opensList,
  optionsIn,
  sameChoice,
} from "./open-list.ts";
import { awaitOpenedField, beforeOpening, keysOpenField, nameOpensField } from "./opened-field.ts";
import { watchPaste } from "./paste-retry.ts";
import {
  assertNotForRefusedText,
  assertNotListRow,
  assertTakesText,
  noteRefusedText,
} from "./refused-text.ts";
import { type Identified, movedInList, verifyAtActionTime, verifyScrolled } from "./reidentify.ts";
import {
  asksForName,
  assertAllSelected,
  assertNotFileList,
  FINDER,
  fileNameDiffers,
  givesType,
  isBeingNamed,
  nameDiffers,
  nameShown,
  nameWithoutHiddenType,
  noteMayRename,
  renameField,
  textForName,
  withBothTypes,
} from "./rename-field.ts";
import { beforeSaving, isSaveName, keysSave, nameSaves } from "./save-name.ts";
import { assertPartGoesOn, noteScroll } from "./scroll-parts.ts";
import { scrollIntoView } from "./scroll-to.ts";
import {
  confirmUnscannedInput,
  invalidateSecureScans,
  listHasKeyboard,
  near,
  TEXT_ROLE,
} from "./secure-input.ts";
import { actedWindow, aimAt } from "./shown-place.ts";
import { goesThere, inSourceList } from "./source-list.ts";
import { type ElementFacts, identityKey } from "./tree.ts";
import { DEFAULT_TREE_LIMITS, readWindow, widest } from "./tree-read.ts";
import { missingText } from "./typed-text.ts";
import { explainUiFailure, planUiAction } from "./ui-plan.ts";
import {
  checkChoice,
  isWebKitBrowser,
  readBack,
  type SliderTrack,
  sliderTo,
} from "./value-steps.ts";
import {
  calendarByKeys,
  calendarOf,
  type DateValues,
  dateWanted,
  mayOpenAt,
  mayOpenByKeys,
  partsLeft,
  partsOf,
  partWanted,
  readWebDate,
  takesTyping,
  typeWebDate,
  type WebDate,
  webDateOf,
} from "./web-date.ts";

type P<K extends keyof HostComputerParams> = HostComputerParams[K];
type R<K extends keyof HostComputerResults> = HostComputerResults[K];

// Refusals and failed deliveries need the same timing breakdown as successful calls.
async function timed<T>(
  call: Call,
  key: "windowMs" | "focusMs" | "injectMs" | "readbackMs",
  run: () => Promise<T>,
): Promise<T> {
  const timing = call.treeTiming;
  if (!timing) return run();
  const started = performance.now();
  try {
    return await run();
  } finally {
    timing[key] = (timing[key] ?? 0) + (performance.now() - started);
  }
}

export function resolveInputWindow(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: string | undefined,
  elementId?: string,
) {
  const named = window ?? (elementId ? issuingWindow(ctx, call, app, elementId) : undefined);
  return timed(call, "windowMs", () => resolveWindow(ctx, call, app, named));
}

/**
 * The window whose tree read handed out `elementId`, when the call names none. The model read
 * a Safari window by id and then acted on its element naming only the app: the call went to
 * Safari's main window, which never held that token, and answered "element expired" five
 * times in a row. Only a token exactly one window issued decides; otherwise the app's usual
 * window is used, as before.
 */
function issuingWindow(ctx: ServiceContext, call: Call, app: AppInfo, elementId: string) {
  const prefix = `${app.pid}:`;
  const windows = [...ctx.elements]
    .filter(
      ([key, snapshot]) =>
        key.startsWith(prefix) &&
        (snapshot.facts.has(elementId) || snapshot.issued?.has(elementId)),
    )
    .map(([key]) => key.slice(prefix.length));
  if (windows.length) return windows.length === 1 ? windows[0] : undefined;
  return earlierWindow(ctx, call, prefix, elementId);
}

function visibleRefusal(error: unknown, window: WindowInfo): unknown {
  const detail = offscreenDetail(window);
  if (
    detail &&
    error instanceof ComputerError &&
    (!error.disposition || error.disposition.retry === "safe") &&
    !/drain_unconfirmed|client_retired/.test(error.detail ?? "") &&
    (["needs_foreground", "window_not_found", "target_moved", "driver_error"].includes(
      error.code,
    ) ||
      (error.code === "unsupported" &&
        /^(?:focus_check_|password_check_|element_not_visible)/.test(error.detail ?? "")))
  )
    return notDelivered("window_not_found", detail, error.diagnostic);
  return error;
}

function center(rect: Rect): Point {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function contains(rect: Rect, point: Point) {
  return (
    point.x >= rect.x &&
    point.y >= rect.y &&
    point.x < rect.x + rect.width &&
    point.y < rect.y + rect.height
  );
}

/**
 * The element's identity as the model was last shown it: from the newest read when the token is
 * still there, otherwise from the ledger of tokens `ui_tree` issued. A token stays valid until
 * the element itself changes — internal reads must not consume it.
 */
function snapshotted(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  elementId: string,
): (Pick<WindowFacts, "limits"> & { facts: ElementFacts; earlier?: true }) | undefined {
  const snapshot = ctx.elements.get(windowKey(window));
  const issued = snapshot?.issued?.get(elementId);
  const earlier = earlierId(ctx, call, windowKey(window), elementId);
  if (earlier) {
    // Given out again since then, for something else: which one is meant cannot be told.
    if (issued && !sameElement(earlier.facts, issued)) return undefined;
    // A token of a read nobody was shown is no match for an id the model was shown.
    if (!issued) return { ...earlier, earlier: true };
  }
  const facts = snapshot?.facts.get(elementId) ?? issued;
  return facts ? { facts, limits: snapshot?.limits } : undefined;
}

/**
 * The element to act on, checked against a tree read taken right now. Cua resolves a token to
 * whatever occupies that element's place when the action runs, so a list that reordered between
 * the model's read and its click used to click the neighbour. The fresh read
 * re-identifies the element by role, label and ancestors and returns the token it holds now; an
 * element that is gone or cannot be told apart stops the action instead of guessing, which is
 * also how the driver-side check is done (Cua 0.71.1 action receipts carry no
 * element facts, so the comparison has to happen against a read).
 *
 * The read runs through `readWindow`, so the password-field marks and the secure-scan state the
 * action relies on come from the same tree it verified against.
 */
async function factsFor(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  elementId: string,
  /** The step is a press, which may follow an entry of a list that was sorted. */
  pressing = false,
  writes?: Writes,
): Promise<
  Identified & {
    known: Map<string, ElementFacts>;
    /** Its value in that read; `withheld` when an unfinished or reused scan hid all values. */
    current: { value: string | undefined; withheld: boolean; selected: boolean | undefined };
    /** What it holds could not be read, now or when the model saw it: not to be written over. */
    unread: boolean;
    /** A popup button's list was open in that read; undefined when the read was cut short. */
    listOpen: boolean | undefined;
    /** What the page showed in that read; undefined when its values were withheld. */
    page: () => PageRead | undefined;
    /** What the window contained in that read. */
    shows: Contents;
    /** It is the box an entry of a list is renamed in (Windows and Linux). */
    nameBox: NameBox | undefined;
    /** The entry of a list whose name it is (Windows and Linux). */
    entry: ReturnType<typeof entryNamed>;
  }
> {
  if (elementId.startsWith("#")) throw notDelivered("driver_error", "element_not_actionable");
  const found = snapshotted(ctx, call, window, elementId);
  if (!found) {
    forgetEarlierIds(ctx, call, windowKey(window));
    throw new ComputerError("stale_element", "read_ui_tree_again");
  }
  const same = found.earlier ? findEarlier : verifyAtActionTime;
  const limits = found.limits ?? DEFAULT_TREE_LIMITS;
  let fresh = await readWindow(ctx, call, window, limits);
  let verified = same(found.facts, fresh.mapped.facts);
  // Any read since then set the limits for this one, also a small one of a plan's own. If it was
  // cut short, look once more as far as the read that gave out this id.
  const wide = widest(found.facts.limits, limits);
  if (
    !verified &&
    fresh.raw.truncated &&
    !fresh.raw.whole &&
    wide &&
    (wide.maxNodes > limits.maxNodes || wide.maxDepth > limits.maxDepth)
  ) {
    call.signal.throwIfAborted();
    fresh = await readWindow(ctx, call, window, wide);
    verified = same(found.facts, fresh.mapped.facts);
  }
  if (!verified && pressing && !found.earlier)
    verified = movedInList(found.facts, fresh.mapped.facts);
  if (!verified && found.earlier) forgetEarlierIds(ctx, call, windowKey(window));
  // The interface changed while the model was deciding: say so instead of acting on a token that
  // now means another element. Nothing has been sent yet.
  if (!verified) throw new ComputerError("stale_element", "element_changed_read_ui_tree_again");
  if (verified.facts.autofill) throw refuseAutofill();
  const raw = fresh.raw.elements.find((e) => e.token === verified.token);
  const appId =
    ctx.driver.platform === "darwin"
      ? undefined
      : ((await runningApps(ctx, call.signal)).find((app) => app.pid === window.pid)?.id ?? "");
  const entry = raw && appId !== undefined ? entryNamed(fresh.raw.elements, raw, appId) : undefined;
  if (entry && writes) assertOwnEntry(ctx, call, window, entry, writes);
  return {
    ...verified,
    known: fresh.mapped.facts,
    current: {
      value: raw?.value ?? raw?.valueDescription,
      withheld: !fresh.scanned || raw?.valueUnread === true,
      selected: raw?.selected,
    },
    unread: raw?.valueUnread === true || (found.facts.unread === true && !!raw?.value?.trim()),
    listOpen: optionsIn(fresh.raw.elements) ? true : fresh.raw.truncated ? undefined : false,
    page: () => (fresh.scanned ? pageOf(window, fresh.raw.elements) : undefined),
    shows: contentsOf(fresh.raw.elements, fresh.scanned),
    nameBox: raw && nameBoxIn(fresh.raw.elements, raw, verified.facts),
    entry,
  };
}

/**
 * Explorer shows a name written into the box of an icon view and keeps the old one: only real keys
 * count there, and in the background they are lost or added to it. In a list with columns a
 * written name counts.
 */
const takesRealKeys = (ctx: ServiceContext, box: NameBox | undefined) =>
  ctx.driver.platform === "win32" && !!box && !box.columns;

/**
 * The box for a name as it was before Explorer was asked about its file. It has no name of its own,
 * so the box of another file can take its id; and one that holds something else now was typed in.
 */
function sameNameBox<
  T extends {
    nameBox: NameBox | undefined;
    facts: ElementFacts;
    current: { value?: string | undefined };
  },
>(was: T, now: T): T {
  const at = (of: T) =>
    JSON.stringify([of.facts.frame, of.current.value ?? "", of.nameBox?.edited]);
  if (at(was) !== at(now))
    throw notDelivered("stale_element", "element_changed_read_ui_tree_again");
  return now;
}

/** What a step puts into the element it names: a value of setValue, one given to select, or keys. */
type Writes = "value" | "choice" | "text";

/**
 * Whatever puts a text into the name of an entry renames that file there and then, whichever call
 * it came with. So it is checked where every step finds its element: only setValue, and only for
 * the entry this run selected itself, while it is still the one selected and still has that name.
 */
function assertOwnEntry(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  entry: NonNullable<ReturnType<typeof entryNamed>>,
  writes: Writes,
) {
  if (writes !== "value") throw notDelivered("unsupported", "entry_name_takes_set_value");
  if (entry.twice) throw notDelivered("unsupported", "entry_name_twice");
  const own = ctx.chosenEntry;
  if (
    entry.chosen &&
    own?.runId === call.scope.runId &&
    own.window === windowKey(window) &&
    own.name === entry.name
  )
    return;
  throw notDelivered("unsupported", "entry_name_not_chosen");
}

/** Finds an element again in a read taken now, for a step that moved the page under it. */
const relocate = (
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts,
  same = verifyAtActionTime,
) => {
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  return async () => same(facts, (await readWindow(ctx, call, window, limits)).mapped.facts);
};

const PAGE = /^(?:AXWebArea|Document|document web)$/;
/** Whether the element's middle is outside one of the elements around it, or outside its page. */
function outOfSight(window: WindowInfo, { facts }: Identified, known: Map<string, ElementFacts>) {
  if (!facts.frame) return { hidden: false, offPage: false };
  const at = frameCenter(facts.frame);
  let hidden = !contains(window.bounds, at);
  let offPage = hidden;
  let up = facts.parent ? known.get(facts.parent) : undefined;
  for (let i = 0; up && i < 64; i++) {
    if (up.frame && !contains(up.frame, at)) {
      hidden = true;
      if (PAGE.test(up.role)) offPage = true;
    }
    up = up.parent ? known.get(up.parent) : undefined;
  }
  return { hidden, offPage };
}

const REVEAL_READS = 5;
const REVEAL_READ_MS = 80;

/**
 * Brings the element into view when a press would otherwise click at a place on screen where it
 * is not. In Edge a submit button below the fold was "pressed" that way: the click went to a
 * point outside the window, the page saw nothing, and the bot said it had submitted the form.
 */
async function brought(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  target: Identified,
  known: Map<string, ElementFacts>,
): Promise<Identified> {
  const reveal = ctx.driver.revealElement?.bind(ctx.driver);
  const before = target.facts.frame;
  if (!reveal || !before || !outOfSight(window, target, known).hidden) return target;
  const moved = await reveal(window, before, call.signal);
  call.signal.throwIfAborted();
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  let last: Rect | undefined;
  for (let i = 0; i < REVEAL_READS; i++) {
    if (moved) await new Promise((resolve) => setTimeout(resolve, REVEAL_READ_MS));
    const facts = (await readWindow(ctx, call, window, limits)).mapped.facts;
    const now = verifyAtActionTime(target.facts, facts);
    if (!now) throw notDelivered("stale_element", "element_changed_read_ui_tree_again");
    // Where it is while the page still scrolls is not where the click will find it.
    const still = !!last && !!now.facts.frame && near(last, now.facts.frame);
    if (!outOfSight(window, now, facts).offPage && (still || !moved)) return now;
    last = now.facts.frame;
    if (!moved) break;
  }
  throw notDelivered("unsupported", "element_not_visible_scroll_first");
}

/** What the page shows now, for a step that names no element. */
async function pageNow(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  const read = await readWindow(ctx, call, window, limits, undefined, { freshScan: true });
  return read.scanned ? pageOf(window, read.raw.elements) : undefined;
}

async function refuseSecure(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts | undefined,
  options: { requireProof?: boolean; pick?: boolean } = {},
) {
  if (facts?.secure) throw new ComputerError("secure_field");
  // Second opinion from the OS (macOS AX subrole, Windows UIAutomation IsPassword plus the
  // Win32 edit style) in case the driver's role hid the type. The window id lets Windows
  // reject focus that sits in another window of the same app.
  const at = facts?.frame ? center(facts.frame) : undefined;
  const secure = await timed(call, "focusMs", () =>
    ctx.driver.secureFocus(window.pid, at, call.signal, window.id),
  );
  if (secure === true) throw new ComputerError("secure_field");
  // Selecting an item does not type; a point on a non-text control must not block it.
  if (options.pick) return secure;
  if (secure === "occluded") {
    // The point belongs to whatever covers the window, so it can say nothing about the target.
    // Ask about the element itself instead: its own accessibility element and control
    // handle still answer while it is covered, which keeps background input into a plain text
    // box working. A field we cannot prove is not a password field keeps the refusal.
    const byElement = await elementProof(ctx, call, window, facts);
    if (byElement === false) return false;
    throw new ComputerError("unsupported", "focus_check_occluded_bring_window_to_front");
  }
  // Windows' tree reports password edits as plain Edit, so an element target is not evidence
  // there: an inconclusive OS answer must refuse instead of letting the input through.
  if (options.requireProof && secure !== false) {
    // The point said nothing (it lands outside any window, or focus is elsewhere); the element
    // itself may still answer. Telling the model to "use elementId" here was wrong: it already
    // had, and kept retrying the same call.
    const byElement = await elementProof(ctx, call, window, facts);
    if (byElement === false) return false;
    throw new ComputerError("unsupported", "password_check_unavailable_for_element");
  }
  return secure;
}

/**
 * What the element itself says, for a window no point can judge: the driver identifies the
 * control the tree reported (its UIA element, its own HWND) and reads IsPassword and the Win32
 * edit style from that, never from a position on the screen. Anything short of a proven "not a
 * password field" stays "unknown" so the caller refuses.
 */
async function elementProof(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts | undefined,
): Promise<boolean | "unknown"> {
  // Without a frame there is nothing to identify, and only Windows can ask this way.
  if (!ctx.driver.secureElement || !facts?.frame) return "unknown";
  const answer = await ctx.driver.secureElement(window, facts.frame, call.signal);
  if (answer === true) throw new ComputerError("secure_field");
  return answer;
}

/** Whether input may have reached the app before the step failed. */
const maybeSent = (error: unknown) =>
  !(error instanceof ComputerError) ||
  (error.disposition ?? defaultDisposition(error.code)).delivered !== "no";

/** Elements as they are placed now, to find the one that has the focus. */
async function focusFacts(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  return (await readWindow(ctx, call, window, limits)).mapped.facts;
}

const EDIT_MENU = /^(?:edit|编辑|編輯|編集|편집|bearbeiten|édition|edición|modifica|правка)$/i;
const HARMLESS_EDIT =
  /^(?:copy|select all|find|speech|拷贝|复制|全选|查找|朗读|拷貝|全選|尋找|コピー|すべてを選択|検索)/i;
/** Whether a menu path is an Edit command that changes text (paste, cut, delete, undo, …). */
const menuEdits = (path: readonly string[]) =>
  EDIT_MENU.test(path[0]?.trim() ?? "") && !HARMLESS_EDIT.test(path.at(-1)?.trim() ?? "");

type MenuParams = Extract<P<"host.computer.uiAction">, { action: "menu" }>;

/**
 * An app menu item by path. Same app checks as element actions (blocklist, grant, the
 * privacy window) plus the menus that reach beyond the app (menuPathRefusal).
 */
async function menuAction(ctx: ServiceContext, call: Call, p: MenuParams) {
  const app = await resolveApp(ctx, call, p.app);
  const refusal = menuPathRefusal(app, p.path);
  if (refusal) throw new ComputerError(refusal.code, refusal.detail);
  const command = await timed(call, "windowMs", () => commandWindow(ctx, call, app, p.window));
  const { window } = command;
  // Edit menu commands act on the focused field like their shortcuts.
  if (menuEdits(p.path))
    await assertFocusWritable(ctx, call, window, () => focusFacts(ctx, call, window));
  noteActing(ctx, call, window);
  const delivery = p.delivery ?? "auto";
  if (delivery === "foreground" && (await ctx.driver.session(call.signal)).locked)
    throw new ComputerError("screen_locked");
  const opens = nameOpensField(p.path.at(-1))
    ? await beforeOpening(ctx, call, app, window)
    : undefined;
  const saves = nameSaves(p.path.at(-1)) ? await beforeSaving(ctx, call, app, window) : undefined;
  const cut = cutsItem(p.path) ? await watchCut(ctx, call) : undefined;
  const done = await ctx.driver
    .invokeMenu(window, p.path, delivery, call.signal, command.check)
    .catch((error: unknown) => {
      throw visibleRefusal(error, window);
    });
  // A menu command can open or close windows; the next resolution must see that.
  forgetWindows(ctx, window.pid);
  noteMayRename(ctx, app, window);
  noteCommand(ctx, window, true);
  ctx.opening = undefined;
  opens?.();
  saves?.();
  const copied = await cut?.();
  const took = command.took();
  return {
    ok: true,
    ...done,
    ...(copied === undefined ? {} : { effect: copied ? "confirmed" : "unverified" }),
    ...(took ? { took } : {}),
  } satisfies R<"host.computer.uiAction">;
}

const TYPED_IN = /^AX(?:TextField|TextArea|SearchField)$/;

export async function uiAction(
  ctx: ServiceContext,
  call: Call,
  p: Exclude<P<"host.computer.uiAction">, { action: "batch" }>,
  pinned?: WindowInfo,
) {
  invalidateSecureScans(ctx);
  startStep(ctx, call);
  if (p.action === "menu") return menuAction(ctx, call, p);
  ctx.mayRename = undefined;
  ctx.commandSent = undefined;
  const app = await resolveApp(ctx, call, p.app);
  const window = await resolveInputWindow(ctx, call, app, p.window, p.elementId);
  if (
    pinned &&
    (window.id !== pinned.id ||
      window.pid !== pinned.pid ||
      JSON.stringify(window.bounds) !== JSON.stringify(pinned.bounds))
  )
    throw notDelivered("target_moved", "batch_window_changed");
  aimAt(ctx, call, window, snapshotted(ctx, call, window, p.elementId)?.facts.frame);
  const writes =
    p.action === "setValue"
      ? "value"
      : p.action === "select" && p.value !== undefined
        ? "choice"
        : undefined;
  let found = await factsFor(ctx, call, window, p.elementId, p.action === "press", writes);
  if (p.action === "setValue" && /^(?:CheckBox|check box)$/.test(found.facts.role))
    return tick(ctx, call, window, found, p);
  // A popup has no value to write: its option is chosen, as "select" does.
  if (p.action === "setValue" && found.facts.role === "AXPopUpButton")
    p = { ...p, action: "select" };
  // The other way round for a field to type in: "select" with a value would write it unchecked.
  if (p.action === "select" && p.value !== undefined && TYPED_IN.test(found.facts.role))
    p = { ...p, action: "setValue" };
  if (p.action === "setValue" && takesRealKeys(ctx, found.nameBox))
    throw notDelivered("unsupported", "name_box_takes_keys");
  let fileType: "left_out" | "hidden" | undefined;
  if (p.action === "setValue" && p.value !== undefined && (found.nameBox || found.entry)) {
    // The entry itself takes a name too, and is the one selected (assertOwnEntry).
    const box = {
      held: found.current.value || found.entry?.name,
      edited: found.nameBox?.edited === true,
    };
    const name = await nameWithoutHiddenType(ctx, call, app, window, box, p.value);
    fileType = name.fileType;
    p = { ...p, value: name.text };
    if (name.asked)
      found = sameNameBox(found, await factsFor(ctx, call, window, p.elementId, false, writes));
  }
  if (p.action === "setValue" && p.value !== undefined) {
    const dated = await webDate(ctx, call, window, found, p.value, p.replace);
    if (dated && !dated.left.length)
      return { ok: true, effect: "confirmed" } satisfies R<"host.computer.uiAction">;
    if (dated) throw notDelivered("unsupported", "web_date_takes_keys");
  }
  const calendar =
    p.action === "press" && ctx.driver.platform === "win32"
      ? calendarOf(found, found.known)
      : undefined;
  if (calendar) {
    await refuseCalendar(ctx, call, window, calendar);
    // That read replaced the tokens.
    found = await factsFor(ctx, call, window, p.elementId, true);
  }
  const sending = p.action === "press" && sendsForm(app.id, found);
  if (sending) {
    // A press that will be refused anyway is refused at once.
    assertOnce(ctx, call, app.id, found, found.page(), undefined, p.again);
    await assertFilled(ctx, call, window);
    assertNotTheirsSince(ctx, call, window, p.personSince);
    if (await untilTheyLeaveForm(ctx, call, window, () => focusFacts(ctx, call, window)))
      found = await factsFor(ctx, call, window, p.elementId);
  }
  const { token, facts, known, current, page } = found;
  const writesValue = p.action === "setValue" || (p.action === "select" && p.value !== undefined);
  if (writesValue)
    try {
      await refuseSecure(ctx, call, window, facts, {
        requireProof: p.action === "setValue" && !ctx.driver.features.secureTree,
        pick: p.action === "select",
      });
    } catch (error) {
      throw visibleRefusal(error, window);
    }
  if (p.action === "select" && p.value === undefined)
    ctx.chosenEntry =
      found.entry && !p.also
        ? { runId: call.scope.runId, window: windowKey(window), name: found.entry.name }
        : undefined;
  if (p.also) return selectRows(ctx, call, app, window, found, p.also);
  const step = planUiAction(known, token, facts, p.action, p.value);
  // Noted before it is tried: a form goes out as empty after a write that was refused as after one
  // that was lost. A write that gets through is noted again with what is known then.
  if (p.action === "setValue")
    noteFilled(ctx, call, window, facts, {
      ...(looksUp(facts) ? {} : { wrote: p.value }),
      ...(current.value !== undefined ? { before: current.value } : {}),
      echoed: echoes(page(), p.value),
    });
  if (p.action === "setValue" && found.unread) throw notDelivered("unsupported", VALUE_UNREAD);
  assertNotTheirsSince(ctx, call, window, p.personSince);
  const once =
    p.action === "press" && guarded(app.id, { token, facts })
      ? assertOnce(ctx, call, app.id, { token, facts }, page(), undefined, p.again)
      : undefined;
  if (sending) await assertFilled(ctx, call, window);
  const boxes = sending ? unreadBoxes(ctx, call, window) : {};
  let before = current.withheld ? undefined : (current.value ?? "");
  const echoed = writesValue && echoes(page(), p.value);
  // Focusing a field can scroll the page and replace its token.
  let place: Identified = { token: step.token, facts };
  if (holdsChoice(facts) && (p.action === "press" || writesValue))
    assertWritable(ctx, call, window, facts, undefined, p.replace);
  if (p.action === "setValue") {
    await timed(call, "focusMs", () => confirmUnscannedInput(ctx, call, window, token, facts));
    const focused = await timed(call, "focusMs", () =>
      focusTextField(ctx, call, window, { token, facts }, relocate(ctx, call, window, facts)),
    );
    if (focused) place = focused;
    // A value older than the focus step says nothing about the field now: the ledger decides.
    if (focused) before = focused.value;
    assertWritable(
      ctx,
      call,
      window,
      place.facts,
      focused ? focused.value : current.value,
      p.replace,
    );
  }
  if (step.action === "press" || step.action === "focus" || step.action === "showMenu")
    place = await timed(call, "focusMs", () =>
      brought(ctx, call, window, { token: step.token, facts }, known),
    );
  noteActing(ctx, call, window, !["setValue", "focus", "scrollTo"].includes(p.action));
  if (holdsChoice(facts) && (p.action === "press" || writesValue))
    noteWrite(ctx, call, window, facts, {
      typed: undefined,
      ...(p.action === "select" ? { asked: p.value } : { pressed: p.action === "press" }),
    });
  // Noted before it goes out: a change of the person's seen while the write is read back came
  // after it, and noting the write last wiped that out.
  const unsent =
    p.action === "setValue"
      ? noteWrite(ctx, call, window, place.facts, { value: p.value ?? "" })
      : () => {};
  const entry =
    writesValue || (p.action === "press" && holdsChoice(facts))
      ? entryOf(ctx, call, app.id, window, {
          facts: place.facts,
          ...(writesValue
            ? { text: p.value, was: before ?? (current.withheld ? undefined : current.value) }
            : {}),
        })
      : undefined;
  noteActed(ctx, call, {
    ...actedWindow(ctx, window),
    ...(place.facts.frame ? { at: frameCenter(place.facts.frame) } : {}),
    kind: p.action === "setValue" ? "type" : "click",
  });
  // A platform that can select without the pointer answers here. Cua's Windows "pick"
  // click moved the real cursor onto the row and back, which the user sees, so when the element
  // is not selectable that way the step is refused and pointed at press / keys instead of
  // clicking silently.
  // One that counts as chosen already is pressed: a page's own list can mark an entry before it is
  // taken, and selecting it again would do nothing.
  const option =
    p.action === "press" && !!facts.frame && !current.selected && isOption(ctx, facts, known);
  if (((step.action === "select" && p.value === undefined) || option) && ctx.driver.selectElement) {
    if (!facts.frame) {
      const detail = offscreenDetail(window);
      if (detail) throw notDelivered("window_not_found", detail);
      throw new ComputerError("unsupported", "element_not_visible_scroll_first");
    }
    const select = ctx.driver.selectElement.bind(ctx.driver);
    const frame = (option ? place.facts.frame : undefined) ?? facts.frame;
    const answer = await timed(call, "injectMs", () => select(window, frame, call.signal));
    if (option && answer !== "unsupported") ctx.opening = undefined;
    // For a press nothing was read back: the helper only knows that selecting raised no error.
    if (answer === "selected" && !option)
      return { ok: true, effect: "confirmed" } satisfies R<"host.computer.uiAction">;
    if (answer === "selected_unverified")
      return { ok: true, effect: "unverified" } satisfies R<"host.computer.uiAction">;
    // UI Automation's Select on a XAML control activates its window. The row is
    // selected, so this is not a failure — but claiming "confirmed" would hide a visible side
    // effect the model did not ask for, so the result says the app came forward.
    if (answer === "selected_foreground")
      return {
        ok: true,
        effect: "unverified",
        note: "brought_window_to_front",
      } satisfies R<"host.computer.uiAction">;
    // Asked for as a press: what cannot be selected is pressed after all, nothing was done yet.
    if (!option)
      throw new ComputerError(
        "unsupported",
        answer === "unsupported"
          ? "select_needs_pointer_use_press_or_keys"
          : "select_not_verified_use_press_or_keys",
      );
    if (answer !== "unsupported")
      return { ok: true, effect: "unverified" } satisfies R<"host.computer.uiAction">;
  }
  const wanted = Number(p.value);
  const area = datePartOf(facts, known);
  const slider: SliderTrack = {};
  /** The element's token after another read, while nothing has been sent. */
  const refresh = async () => {
    const now = await relocate(ctx, call, window, facts)();
    if (!now) throw notDelivered("stale_element", "element_changed_read_ui_tree_again");
    return now.token;
  };
  let holds = () => {};
  const filled = () => {
    if (writesValue)
      holds = noteFilled(ctx, call, window, place.facts, {
        // Text in a search field looks something up; it is no part of a form.
        ...(looksUp(place.facts) ? {} : { wrote: p.value }),
        ...(before !== undefined ? { before } : {}),
        echoed,
      });
    else if (sending) forgetFilled(ctx, call, window);
  };
  let around = known;
  const special =
    p.action === "scrollTo"
      ? () =>
          scrollIntoView(
            ctx,
            call,
            window,
            { token, facts },
            relocate(ctx, call, window, facts, (was, current) => {
              around = current;
              return verifyScrolled(was, current);
            }),
            (now) => outOfSight(window, now, around).hidden,
          )
      : ctx.driver.platform === "darwin" && p.value !== undefined
        ? p.action === "setValue" && facts.role === "AXDateTimeArea"
          ? () => dateTo(ctx, call, window, { token, facts }, p.value as string, p.replace)
          : p.action === "setValue" && area && DATE_PART.test(p.value)
            ? () => datePartTo(ctx, call, window, { token, facts }, area, Number(p.value))
            : p.action === "setValue" &&
                facts.role === "AXSlider" &&
                p.value.trim() &&
                Number.isFinite(wanted)
              ? () =>
                  sliderTo(
                    ctx,
                    call,
                    window,
                    { token, facts },
                    wanted,
                    isWebKitBrowser(app),
                    slider,
                  )
              : step.action === "select" && facts.role === "AXPopUpButton" && isWebKitBrowser(app)
                ? async () => {
                    if (before !== undefined && sameChoice(before, p.value as string)) {
                      await closeList(ctx, call.scope);
                      return "confirmed" as const;
                    }
                    await chooseInList(ctx, call, window, { token, facts }, p.value as string, {
                      open: found.listOpen,
                      known,
                      refresh,
                    });
                    return "unverified" as const;
                  }
                : undefined
        : undefined;
  const opensOne = p.action === "press" && ctx.driver.platform === "darwin" && opensList(facts);
  let listBefore = found.listOpen;
  if (opensOne && listBefore === undefined) {
    listBefore = await listOpen(ctx, call, window);
    place = { ...place, token: await refresh() };
  }
  if (opensOne && !listBefore) await ctx.driver.readyForList?.(window, call.signal);
  const opens =
    p.action === "press" && nameOpensField(facts.label)
      ? await beforeOpening(ctx, call, app, window)
      : undefined;
  const saves =
    p.action === "press" && nameSaves(facts.label)
      ? await beforeSaving(ctx, call, app, window)
      : undefined;
  const sidebar =
    p.action === "press" && !special && (await inSourceList(ctx, call, window, place.facts));
  let went = false;
  const calendarNote = calendar && noteCalendar(ctx, call, window, true);
  try {
    let effect = await timed(call, "injectMs", () =>
      special
        ? special()
        : pressOnce(
            ctx,
            call,
            once,
            async () =>
              (p.action === "setValue"
                ? await writeText(
                    ctx,
                    call,
                    window,
                    place,
                    before,
                    p.value ?? "",
                    unsent,
                    p.replace,
                  )
                : undefined) ??
              (sidebar
                ? await clickRow(ctx, call, window, place, step.action)
                : ctx.driver.uiAction(window, place.token, step.action, p.value, call.signal)),
          ),
    );
    // Selecting was the whole step for "select"; a press may have been meant to do more, which the
    // model has to hear: a folder "pressed" this way was taken for open and waited for.
    const selectedOnly =
      effect === "selected" &&
      p.action === "press" &&
      (await timed(call, "readbackMs", () => staysAsItWas(ctx, call, window, found.shows)));
    if (effect === "selected") effect = p.action === "select" ? "confirmed" : "unverified";
    if (
      sidebar &&
      (await timed(call, "readbackMs", () =>
        goesThere(call, () => showsOther(ctx, call, window, found.shows)),
      ))
    )
      effect = "confirmed";
    if (entry) noteEntered(ctx, call, entry);
    ctx.opening = undefined;
    opens?.();
    saves?.();
    calendarNote?.sent();
    went = true;
    // Saving can take the mark out of the title, and the list the next read uses still has it.
    if (p.action === "press" && MARKED_TITLE.test(window.title.trim()))
      forgetWindows(ctx, window.pid);
    filled();
    let choiceNow: string | undefined;
    let cameForward = false;
    if (p.action === "select" && p.value !== undefined && effect !== "confirmed") {
      const chosen = await timed(call, "readbackMs", () =>
        checkChoice(ctx, call, window, { token, facts: place.facts }, before, p.value ?? ""),
      );
      effect = chosen.effect;
      choiceNow = chosen.now?.slice(0, 500);
      if (effect !== "confirmed") await closeList(ctx, call.scope);
    } else if (writesValue && effect !== "confirmed") {
      const box = { token, facts: place.facts };
      const check = () => checkValue(ctx, call, window, box, before, p.value ?? "");
      effect = await timed(call, "readbackMs", () =>
        check().catch(async (error: unknown) => {
          // The box still shows what it did: written values are not for it, its entries are.
          const ignored = error instanceof ComputerError && error.detail === "value_not_changed";
          if (!ignored || before === undefined) throw error;
          if (facts.role !== "ComboBox" || !holdsChoice(facts)) throw error;
          const asked = { wanted: p.value ?? "", was: before, personSince: p.personSince };
          const chosen = await chooseEntry(ctx, call, window, box, asked);
          if (chosen === "none") throw error;
          const held = await checkChoice(ctx, call, window, box, before, asked.wanted).catch(
            (failed: unknown) => {
              const same =
                failed instanceof ComputerError && failed.detail === "choice_not_changed";
              throw same ? error : failed;
            },
          );
          choiceNow = held.now?.slice(0, 500);
          cameForward = chosen === "sent_in_front";
          return held.effect;
        }),
      );
    }
    if (effect === "confirmed") holds();
    if (writesValue)
      await noteCaretWrite(ctx, call, app.id, window, place.facts, (ctx.now ?? Date.now)());
    if (opensOne && !listBefore)
      await timed(call, "readbackMs", () => noteList(ctx, call, window, facts));
    if (p.action === "press" && facts.frame)
      noteClick(ctx, call, window, frameCenter(facts.frame), facts.label);
    return {
      ok: true,
      effect: effect === "confirmed" ? effect : "unverified",
      ...(effect === "suspected_noop" ? { suspectedNoop: true } : {}),
      ...(selectedOnly ? { selectedOnly } : {}),
      ...(once?.kind === "once" ? { once: true } : {}),
      ...(effect !== "confirmed" && slider.at !== undefined ? { sliderAt: slider.at } : {}),
      ...(choiceNow !== undefined ? { choiceNow } : {}),
      // An entry that is the wrong one is what has to be heard first.
      ...(cameForward && choiceNow === undefined
        ? { note: "brought_window_to_front" as const }
        : {}),
      ...(fileType ? { fileType } : {}),
      ...boxes,
    } satisfies R<"host.computer.uiAction">;
  } catch (error) {
    if (!maybeSent(error)) unsent();
    else if (!went) filled();
    // Stopped with the beginning in: those characters are the bot's own, as the whole value was.
    const part = p.action === "setValue" && maybeSent(error) ? partCount(error) : 0;
    if (part) noteWrite(ctx, call, window, place.facts, { value: (p.value ?? "").slice(0, part) });
    // The system can answer with an error although the button did its work, so the field counts as
    // asked for all the same.
    if (!went) opens?.();
    if (!maybeSent(error)) calendarNote?.notSent();
    // Remembered, so that it is closed at the end like any other list this run opened.
    if (!went && opensOne && !listBefore) await noteListAfter(error, ctx, call, window, facts);
    // Empty before and after: one that turns each text into a tag or a recipient looks the same as
    // one that took nothing, so neither is said.
    if (
      p.action === "setValue" &&
      error instanceof ComputerError &&
      (error.detail === "value_not_changed" || error.detail === READ_UNCHANGED) &&
      TEXT_ROLE.test(facts.role) &&
      !holdsChoice(facts) &&
      before?.trim() === "" &&
      p.value?.trim()
    )
      throw new ComputerError(
        "unsupported",
        "field_empty_again",
        error.diagnostic,
        undefined,
        undefined,
        { delivered: "yes", retry: "unsafe" },
      );
    // Written once more only where it can be the name of an entry in a list, which holds the old one.
    if (
      p.action === "setValue" &&
      error instanceof ComputerError &&
      error.detail === "value_not_changed" &&
      (!before?.trim() ||
        (facts.chain?.length &&
          CHAIN_END.test(facts.chain.at(-1) ?? "") &&
          ![facts.role, ...facts.chain].some((role) => ENTRY_ROW.test(role))))
    )
      throw new ComputerError(
        error.code,
        "value_not_changed_no_entry",
        error.diagnostic,
        undefined,
        undefined,
        error.disposition,
      );
    throw whereSliderIs(explainUiFailure(visibleRefusal(error, window), facts, step.ax), slider);
  }
}

/** How many characters are in for certain, where that is known ("at least 4 of 10"). */
function partCount(error: unknown): number {
  const count =
    error instanceof ComputerError &&
    /^(?:type_text_incomplete|person_came_during_keys|page_moved_on)/.test(error.detail ?? "")
      ? /at least (\d+) of \d+/.exec(error.detail ?? "")?.[1]
      : undefined;
  return Number(count ?? 0);
}

/** An unsaved document, as window titles show it: a star or dot at the name, or a word after it. */
const MARKED_TITLE = /^[*•●]|[*•●]\s*(?:$|[-–—(])|(?:[-–—]\s*|\()(?:edited|已编辑|已編輯)\)?$/i;

/** Selects several rows of one list in one go, each found again in the read made for this step. */
async function selectRows(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: WindowInfo,
  first: Awaited<ReturnType<typeof factsFor>>,
  others: string[],
) {
  const { known } = first;
  const rowFor = ({ token, facts }: Identified) => {
    const step = planUiAction(known, token, facts, "select", undefined);
    if (step.ax !== "AXSelected") throw notDelivered("unsupported", "select_many_needs_rows");
    return step.token;
  };
  const tokens = new Set([rowFor(first)]);
  for (const id of others) {
    const was = snapshotted(ctx, call, window, id);
    const now = was && (was.earlier ? findEarlier : verifyAtActionTime)(was.facts, known);
    if (!now) throw notDelivered("stale_element", "element_changed_read_ui_tree_again");
    tokens.add(rowFor(now));
  }
  const [row, ...rest] = tokens;
  const select = ctx.driver.selectRows?.bind(ctx.driver);
  if (!row || rest.length !== others.length)
    throw notDelivered("unsupported", "select_many_same_row");
  if (!select) throw notDelivered("unsupported", "select_many_unavailable");
  noteActing(ctx, call, window);
  const effect = await timed(call, "injectMs", () =>
    select(window, [row, ...rest], call.signal),
  ).catch((error: unknown) => {
    throw visibleRefusal(error, window);
  });
  if (!effect) throw notDelivered("unsupported", "select_many_unavailable");
  noteActed(ctx, call, {
    ...actedWindow(ctx, window),
    ...(first.facts.frame ? { at: frameCenter(first.facts.frame) } : {}),
    kind: "click",
  });
  // A row picked in a list is a choice of the bot's, like one picked in a popup.
  noteEntered(ctx, call, entryOf(ctx, call, app.id, window, {}));
  ctx.opening = undefined;
  return {
    ok: true,
    effect: effect === "confirmed" ? effect : "unverified",
  } satisfies R<"host.computer.uiAction">;
}

interface Contents {
  names: string;
  /** Undefined when that read held values back. */
  values: string | undefined;
  texts: Set<string>;
  /** It holds a text or a page, whose change only its value would show. */
  prose: boolean;
}

/** The items and the text of a window. Not its buttons: those follow every selection. */
function contentsOf(elements: RawElement[], valuesShown: boolean): Contents {
  const items = elements.filter((e) =>
    /^AX(?:Window|Sheet|Row|Cell|TextArea|TextField|Image|Heading|Link|WebArea)$/.test(e.role),
  );
  return {
    names: JSON.stringify(items.map((e) => [e.role, e.label ?? ""])),
    values: valuesShown ? JSON.stringify(items.map((e) => e.value ?? "")) : undefined,
    texts: new Set(
      elements
        .filter((e) => e.role === "AXStaticText")
        .map((e) => `${e.label ?? ""}\n${valuesShown ? (e.value ?? "") : ""}`),
    ),
    prose: elements.some((e) => e.role === "AXTextArea" || e.role === "AXWebArea"),
  };
}

async function showsOther(ctx: ServiceContext, call: Call, window: WindowInfo, before: Contents) {
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  const now = await readWindow(ctx, call, window, limits).catch(() => undefined);
  return !!now && contentsOf(now.raw.elements, false).names !== before.names;
}

/** A click at the row's place in the background; the person's pointer and front app stay. */
async function clickRow(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  { token, facts }: Identified,
  action: ComputerUiAction,
): Promise<UiEffect> {
  let effect: UiEffect = "unverified";
  const click = ctx.driver.pointer(
    window,
    {
      kind: "click",
      at: frameCenter(facts.frame as Rect),
      delivery: "auto",
      covered: true,
      inject: (run) => ctx.activity.injecting(call.scope.runId, run),
      suspectedNoop: () => {
        effect = "suspected_noop";
      },
    },
    call.signal,
  );
  try {
    await click;
  } catch (error) {
    call.signal.throwIfAborted();
    if (maybeSent(error)) throw error;
    // Nothing went out: better marked, and said so, than a question about the foreground.
    return ctx.driver.uiAction(window, token, action, undefined, call.signal);
  }
  return effect;
}

/**
 * Whether a press that the driver carried out by selecting left the rest of the window alone. In
 * many lists selecting is what opens the item (a note, a place in Finder's sidebar), and that must
 * never be told as "only selected". Unreadable counts as changed: then nothing is claimed.
 */
async function staysAsItWas(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  before: Contents,
): Promise<boolean> {
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    call.signal.throwIfAborted();
    try {
      const { raw, scanned } = await readWindow(ctx, call, window, limits, undefined, {
        freshScan: before.values !== undefined,
      });
      const now = contentsOf(raw.elements, scanned);
      if (now.names !== before.names) return false;
      if (now.values !== undefined && before.values !== undefined) {
        if (now.values !== before.values) return false;
        // A line such as "1 of 5 selected" follows the selection; a page of text does not.
        const news = [...now.texts].filter((text) => !before.texts.has(text));
        if (news.length > 1) return false;
      } else if (now.prose || before.prose) return false;
    } catch {
      call.signal.throwIfAborted();
      return false;
    }
  }
  return true;
}

const STATE_BOX = /^(?:AXCheckBox|AXSwitch|CheckBox|check box|switch)$/;
/** For a form that is about to go out: its boxes and dates whose state no read could tell. */
function unreadBoxes(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const facts = [...(ctx.elements.get(windowKey(window))?.facts.values() ?? [])];
  const names = facts
    .filter((f) => STATE_BOX.test(f.role) && f.selected === undefined)
    .map((f) => (f.label?.trim() || f.role).slice(0, 100));
  const all = [...datesUnread(ctx, call, window), ...names];
  return all.length ? { boxesUnread: all.slice(0, 5) } : {};
}

/** Whether the page already said this text; unknown counts as yes. */
const echoes = (page: PageRead | undefined, text: string | undefined) =>
  !page || [...page.texts].some((said) => said.includes(text?.trim() ?? ""));

/** A slider step that failed after its keys went in: it moved, and this is where it was last seen. */
function whereSliderIs(error: unknown, slider: SliderTrack) {
  if (!(error instanceof ComputerError) || !slider.pressed) return error;
  const disposition = error.disposition ?? defaultDisposition(error.code);
  return new ComputerError(
    error.code,
    error.detail,
    error.diagnostic,
    error.choices,
    { ...error.recovery, ...(slider.at === undefined ? {} : { sliderAt: slider.at }) },
    disposition.delivered === "no" && error.code !== "needs_foreground"
      ? { delivered: "unknown", retry: "after_check" }
      : disposition,
  );
}

/** Fields whose driver shows every text they hold, so that no value means no text. */
const emptyShown = ({ facts }: Identified) => facts.editor || /^(?:Edit|entry)$/.test(facts.role);
const VALUE_POLLS = 4;
const VALUE_POLL_MS = 80;
/** A number of more digits, an identity card's say, is no longer told from its neighbour. */
const EXACT_DIGITS = 15;
const isNumber = (text: string) =>
  text !== "" && text.replace(/\D/g, "").length <= EXACT_DIGITS && !Number.isNaN(Number(text));
const sameValue = (a: string, b: string) =>
  a.trim() === b.trim() ||
  (isNumber(a.trim()) && isNumber(b.trim()) && Number(a.trim()) === Number(b.trim()));
/** A text field that still shows "123" was not seen to take "0123", equal as the numbers are. */
const unmoved = (facts: ElementFacts, before: string | undefined, now: string, wanted: string) =>
  TEXT_ROLE.test(facts.role) && now.trim() === before?.trim() && now.trim() !== wanted.trim();

/**
 * An option of a box one chooses from (Windows). Browsers give it an "invoke" that answers with
 * success and chooses nothing; selecting it does. One that has only "select" is pressed that way
 * already, and a box that takes text as well may do more with a press than fill itself.
 */
function isOption(ctx: ServiceContext, facts: ElementFacts, known: Map<string, ElementFacts>) {
  if (ctx.driver.platform !== "win32" || facts.role !== "ListItem") return false;
  if (!facts.actions.includes("invoke") || !facts.actions.includes("select")) return false;
  let box = facts.parent ? known.get(facts.parent) : undefined;
  if (box?.role === "List") box = box.parent ? known.get(box.parent) : undefined;
  return !!box && holdsChoice(box);
}

/**
 * What a value write did, read from the control itself. The OS answers a write with success also
 * when the control ignores it: a date field stayed empty while the model was told the date had
 * been sent, and the form went out without it (B1 of a bench batch). A value that cannot be read
 * stays "unverified"; one that still is what it was is a failure, not a success to look into.
 */
async function checkValue(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  element: Identified,
  before: string | undefined,
  wanted: string,
): Promise<"confirmed" | "unverified"> {
  let now: string | undefined;
  for (let i = 0; i < VALUE_POLLS; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, VALUE_POLL_MS));
    call.signal.throwIfAborted();
    try {
      const focus = await ctx.driver.focusedValue?.(window, call.signal);
      now =
        focus && !focus.secure && element.facts.frame && near(focus.frame, element.facts.frame)
          ? focus.value
          : (await readBack(ctx, call, window, element)).value;
    } catch {
      call.signal.throwIfAborted();
      return "unverified";
    }
    // UIA and AT-SPI drivers leave the value out when the field is empty. After writing text into
    // it that is the write not having been taken: Firefox on Linux answers every accessibility
    // write with success and changes nothing, and an empty form went out as filled in.
    if (
      now === undefined &&
      ctx.driver.platform !== "darwin" &&
      wanted.trim() &&
      emptyShown(element)
    )
      now = "";
    if (now === undefined) return "unverified";
    if (sameValue(now, wanted))
      return unmoved(element.facts, before, now, wanted) ? "unverified" : "confirmed";
    if (before === undefined || !sameValue(now, before)) return "unverified";
  }
  throw new ComputerError("unsupported", "value_not_changed", undefined, undefined, undefined, {
    delivered: "yes",
    retry: "unsafe",
  });
}

/**
 * "Set the checkbox to true": UIA and AT-SPI checkboxes have no value to write, and the driver
 * answers such a write with success all the same (a form went out without the consent it was
 * said to have). So it is pressed when it is not in that state yet, and read back. A state that
 * cannot be read is never taken for off.
 */
async function tick(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  { facts, current }: Awaited<ReturnType<typeof factsFor>>,
  p: Exclude<P<"host.computer.uiAction">, { action: "batch" | "menu" }>,
): Promise<{ ok: true; effect: "confirmed" | "unverified" }> {
  const value = p.value?.trim() ?? "";
  const on = /^(?:1|true|on|yes|ticked|checked)$/i.test(value);
  if (!on && !/^(?:0|false|off|no|not ticked|unticked|unchecked)$/i.test(value))
    throw notDelivered("unsupported", "select_needs_pointer_use_press_or_keys");
  if (current.selected === on) return { ok: true, effect: "confirmed" };
  // A press could tick it.
  if (!on && current.selected === undefined) throw notDelivered("unsupported", "box_state_unknown");
  const { value: _value, ...rest } = p;
  await uiAction(ctx, call, { ...rest, action: "press" });
  const again = relocate(ctx, call, window, facts);
  let known = false;
  for (let i = 0; i < VALUE_POLLS; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, VALUE_POLL_MS));
    call.signal.throwIfAborted();
    const now = await again().catch(() => undefined);
    call.signal.throwIfAborted();
    // That the press did something does not say what the box, gone by now, was set to.
    if (!now) return { ok: true, effect: "unverified" };
    if (now.facts.selected === on) return { ok: true, effect: "confirmed" };
    known = now.facts.selected !== undefined;
  }
  if (!known) return { ok: true, effect: "unverified" };
  throw new ComputerError("unsupported", "value_not_changed", undefined, undefined, undefined, {
    delivered: "yes",
    retry: "unsafe",
  });
}

/**
 * Text into a field that can be compared and written in one step. The read before a write is a
 * tenth of a second old when the write goes out, and what the person typed in that time was
 * written over (seen twice in a row with the person's edit 49 and 111 ms earlier). Undefined when
 * the driver or the field has no such step; nothing was sent then.
 */
async function writeText(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  { token, facts }: Identified,
  before: string | undefined,
  value: string,
  unsent: () => void,
  replace: string | undefined,
): Promise<"confirmed" | "unverified" | undefined> {
  if (!ctx.driver.textField || before === undefined || !facts.frame || holdsChoice(facts))
    return undefined;
  const write = { was: before, value, token };
  const done = await ctx.driver.textField(window, facts.frame, write, call.signal);
  call.signal.throwIfAborted();
  if (!done || done.status === "read_only") return undefined;
  if (done.status === "secure") throw new ComputerError("secure_field");
  if (done.status === "changed") {
    unsent();
    assertWritable(ctx, call, window, facts, done.value, replace);
    throw notDelivered("stale_element", "field_changed_since_read");
  }
  return sameValue(done.value, value) && !unmoved(facts, before, done.value, value)
    ? "confirmed"
    : "unverified";
}

/** Where a chain of ancestors has to end to show all of them. */
const CHAIN_END = /^AX(?:Window|Sheet|Dialog)(?![a-z])/;
/** A row of a list, as the start of "role + label". */
const ENTRY_ROW = /^(?:AX(?:Outline)?Row|DataItem|ListItem|TreeItem|table row|list item)(?![a-z])/i;
const DATE_PART = /^\s*\d{1,4}\s*$/;

/** A number into one part of a date field, which takes neither a value write nor typed digits. */
async function datePartTo(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  part: Identified,
  area: Identified,
  wanted: number,
): Promise<"confirmed"> {
  if ((await stepDatePart(ctx, call, window, part, wanted)) === wanted) return "confirmed";
  const now = verifyAtActionTime(
    area.facts,
    ctx.elements.get(windowKey(window))?.facts ?? new Map(),
  );
  throw new ComputerError(
    "unsupported",
    "date_part_not_set",
    undefined,
    undefined,
    now ? { focusTargets: [now.token] } : undefined,
    { delivered: "yes", retry: "after_check" },
  );
}

/** Presses of one arrow key on one control before a better way is named. */
const MANY_ARROWS = 60;
const ARROW = /^(?:up|down|left|right)$/;
const COUNTS = /incrementor|slider|spin/i;

/**
 * A value set by counting: refused once when it gets long, before the presses that would make it
 * so, because a value can be written. Sent again, it runs.
 */
async function assertNotCounting(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  facts: ElementFacts | undefined,
  p: P<"host.computer.keys">,
) {
  const [key, ...more] = normalizedKeys(p.combo ?? []);
  ctx.arrows ??= new Map();
  const { runId } = call.scope;
  if (!key || more.length || p.text !== undefined || !ARROW.test(key))
    return void ctx.arrows.delete(runId);
  const on = [windowKey(window), key, facts ? `${facts.role} ${facts.label ?? ""}` : ""].join(" ");
  const last = ctx.arrows.get(runId);
  const run = last?.on === on ? last : { on, presses: 0, told: false };
  const presses = run.presses + (p.repeat ?? 1);
  if (ctx.arrows.size > 64) ctx.arrows.clear();
  if (presses > MANY_ARROWS && !run.told) {
    const role = facts?.role ?? (await focusedElement(ctx, call, window)).role;
    // Arrow keys also scroll a page and walk through a list, where there is no value to write.
    if (role && COUNTS.test(role)) {
      ctx.arrows.set(runId, { ...run, told: true });
      throw notDelivered("unsupported", "too_many_arrow_presses");
    }
  }
  ctx.arrows.set(runId, { ...run, presses });
}

/** A whole date into a date field: every part must be the bot's to change. */
async function dateTo(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  element: Identified,
  text: string,
  replace?: string,
): Promise<"confirmed"> {
  const field = await readDateField(ctx, call, window, element);
  const date = field && parseDate(text, field.order);
  if (!field) throw notDelivered("unsupported", "date_parts_not_readable");
  if (!date)
    throw notDelivered("unsupported", `date_not_understood order=${field.order.join("-")}`);
  for (const part of field.parts.values()) {
    assertWritable(ctx, call, window, part.facts, undefined, replace);
    noteWrite(ctx, call, window, part.facts, { typed: undefined });
  }
  if (await stepDate(ctx, call, window, element, field, date)) return "confirmed";
  throw new ComputerError(
    "unsupported",
    `date_needs_typing digits=${dateDigits(date, field.order)}`,
    undefined,
    undefined,
    undefined,
    { delivered: "yes", retry: "after_check" },
  );
}

interface WebDateWork {
  box: Identified;
  now: WebDate;
  wanted: DateValues;
  /** The parts that do not show it yet. */
  left: WebDate["parts"];
}

/**
 * A date or time meant for a page's own field for it, or a number for one of its parts, checked
 * before the person is asked for anything: it can be read, the value fits, and no part to be
 * changed is the person's. Undefined for any other element. `replace`: the person agreed on a card
 * that this whole value takes the place of theirs.
 */
async function webDate(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  target: Identified & { known: Map<string, ElementFacts> },
  text: string,
  replace?: string,
): Promise<WebDateWork | undefined> {
  if (ctx.driver.platform === "darwin") return undefined;
  const at = webDateOf(target, target.known);
  if (!at) return undefined;
  // A letter for morning or afternoon is typed into its part as any other key.
  if (at.part && !/^\s*\d+\s*$/.test(text)) return undefined;
  const now = await readWebDate(ctx, call, window, at.box);
  if (typeof now === "string") {
    if (at.part && now === "web_date_parts_unknown") return undefined;
    if (now === "web_date_not_readable")
      for (const facts of partsOf(at.box, target.known))
        noteUnreadable(
          ctx,
          call,
          window,
          facts,
          (at.box.facts.label?.trim() || "date").slice(0, 100),
        );
    throw notDelivered("unsupported", now);
  }
  const part = at.part && verifyAtActionTime(at.part.facts, factsOf(now.parts));
  const wanted = at.part ? part && partWanted(text, now, part.token) : dateWanted(text, now);
  if (!wanted)
    throw notDelivered(
      "unsupported",
      `web_date_value parts=${now.parts.map((p) => p.field).join("-")}`,
    );
  const left = partsLeft(now, wanted);
  const refusals = left.flatMap(({ facts }) => {
    try {
      assertWritable(ctx, call, window, facts, undefined, replace);
      return [];
    } catch (error) {
      return [error];
    }
  });
  // Agreed to for one part held is agreed to for the value: the card showed all of it.
  const held =
    replace === undefined ? 0 : left.filter((p) => isHeld(ctx, call, window, p.facts)).length;
  const agreed =
    held > refusals.length &&
    refusals.every((e) => e instanceof ComputerError && e.recovery?.heldField !== undefined);
  if (refusals.length && !agreed) {
    for (const { facts } of left) noteRefusedPart(ctx, call, window, facts);
    throw refusals[0];
  }
  if (held) for (const { facts } of left) noteWrite(ctx, call, window, facts, { typed: undefined });
  noteDate(ctx, call, window, now, wanted, left);
  return { box: at.box, now, wanted, left };
}

/** Refuses to open the calendar of a field that takes its value as keys. */
async function refuseCalendar(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  box: Identified,
) {
  if (await takesTyping(ctx, call, window, box))
    throw notDelivered("unsupported", "web_date_type_it");
}

/**
 * What a date still owes: the form does not go out before these parts show their numbers, also when
 * the keys for them never come. A part that shows its number owes nothing, however it is written
 * there ("November").
 */
function noteDate(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  { parts }: WebDate,
  wanted: DateValues,
  left: WebDate["parts"],
) {
  for (const part of parts) {
    const number = wanted.get(part.field);
    if (number === undefined) continue;
    const owed = left.includes(part);
    noteFilled(ctx, call, window, part.facts, {
      ...(owed ? { wrote: String(number) } : {}),
      echoed: true,
      exact: true,
    });
  }
}

const factsOf = (parts: Identified[]) => new Map(parts.map((p) => [p.token, p.facts]));

const frameCenter = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** Screenshot pixels → global points, checked against where the window is now. */
async function pointerTarget(ctx: ServiceContext, call: Call, p: P<"host.computer.pointer">) {
  const frame = ctx.frames.get(p.screenshotId, call.grantKey);
  if (!frame) throw notDelivered("stale_screenshot", "take_a_new_screenshot");
  if (!inside(frame, p) || (p.to && !inside(frame, p.to)))
    throw notDelivered("driver_error", "point_outside_screenshot");
  const app = await resolveApp(ctx, call, p.app);
  const at = toGlobal(frame, p);
  const to = p.to && toGlobal(frame, p.to);
  let window: WindowInfo;
  if (frame.kind === "window") {
    if (frame.pid !== app.pid) throw notDelivered("stale_screenshot", "screenshot_of_other_app");
    const now = await timed(call, "windowMs", () => windowsOf(ctx, call.signal, app.pid, true));
    if (!now.some((w) => w.id === frame.windowId))
      throw notDelivered("target_moved", "window_closed");
    window = await resolveInputWindow(ctx, call, app, frame.windowId);
    if (window.id !== frame.windowId) throw notDelivered("target_moved", "window_closed");
  } else {
    // Pointer coordinates are judged against where the window is now, so this list is never
    // reused from the cache.
    const windows = await timed(call, "windowMs", () => windowsOf(ctx, call.signal, app.pid, true));
    const hit = windows.find((w) => isWindowLayer(w) && w.onScreen && contains(w.bounds, at));
    const top = await ctx.driver.windowUnder?.(at, call.signal);
    // A banner or another app's window there: raising ours would click what the picture hid.
    if (top && top.pid !== app.pid) throw notDelivered("target_moved", "point_on_other_app");
    if (!hit) throw notDelivered("target_moved", "point_not_on_app_window");
    window = await resolveInputWindow(ctx, call, app, hit.id);
    // Refused in the background, the step raises this window first and is sent again. Only the one
    // that is on top there, never what lies under a menu.
    frame.aimed =
      top === undefined || top?.windowId === window.id
        ? { pid: app.pid, windowId: window.id }
        : undefined;
  }
  // A window that moved since the screenshot would send the click somewhere else.
  const moved =
    frame.kind === "window" &&
    (Math.abs(window.bounds.x - frame.origin.x) > 2 ||
      Math.abs(window.bounds.y - frame.origin.y) > 2);
  if (moved || !contains(window.bounds, at) || (to && !contains(window.bounds, to))) {
    const detail = offscreenDetail(window);
    if (detail) throw notDelivered("window_not_found", detail);
    throw notDelivered("target_moved", "take_a_new_screenshot");
  }
  return { app, window, at, to, frame };
}

/** The audit line's record of a step run on a borrowed foreground. */
function noteBorrow(call: Call, cost: ForegroundBorrow) {
  if (!call.treeTiming) return;
  call.treeTiming.borrowMs = cost.borrowMs;
  if (cost.returnMs !== undefined) call.treeTiming.returnMs = cost.returnMs;
}

export async function pointer(ctx: ServiceContext, call: Call, p: P<"host.computer.pointer">) {
  const began = begin(ctx).at;
  invalidateSecureScans(ctx);
  startStep(ctx, call);
  if (p.kind !== "move" && p.kind !== "scroll") {
    ctx.mayRename = undefined;
    ctx.commandSent = undefined;
  }
  if (!call.scope.allowCoordinates) throw new ComputerError("coordinates_not_allowed");
  const { app, window, at, to, frame } = await pointerTarget(ctx, call, p);
  const aimed = p.kind === "drag" && readSince(ctx, call, window, frame);
  if (p.kind !== "move" && p.kind !== "scroll" && !aimed)
    await assertStillThere(ctx, call, window, frame, [at, to], p.kind === "drag");
  noteActed(ctx, call, { ...actedWindow(ctx, window), at, kind: "click", aim: true, brisk: true });
  if (p.delivery === "foreground" && (await ctx.driver.session(call.signal)).locked)
    throw new ComputerError("screen_locked");
  if (p.kind !== "scroll" && p.kind !== "move")
    await assertPointWritable(ctx, call, window, at, () => focusFacts(ctx, call, window));
  const clicks = p.kind === "click" || p.kind === "doubleClick" || p.kind === "rightClick";
  if (clicks || p.kind === "drag")
    await assertNotAutofillAt(ctx, call, window, at, p.kind === "doubleClick", () =>
      pageNow(ctx, call, window),
    );
  if (p.kind === "scroll") {
    const dy = p.dy ?? 0;
    await assertPartGoesOn(ctx, call, window, at, p.dx ?? 0, dy, () => pageNow(ctx, call, window));
    noteScroll(ctx, call, window, at, p.dx ?? 0, dy);
  }
  const presses = p.kind === "click" || p.kind === "doubleClick";
  const mayOpen = presses && mayOpenAt(ctx, window, at);
  let onCalendar = false;
  if (mayOpen) {
    const button = buttonAt(ctx, window, at);
    const known = ctx.elements.get(windowKey(window))?.facts;
    const calendar = button && known && calendarOf(button, known);
    onCalendar = !!calendar;
    if (calendar) await refuseCalendar(ctx, call, window, calendar);
  }
  let once: ReturnType<typeof assertOnce>;
  let sending = false;
  if (
    (p.kind === "click" || p.kind === "doubleClick") &&
    (hasSent(ctx, call, app.id) ||
      hasFilled(ctx, call, window) ||
      guarded(app.id, buttonAt(ctx, window, at)))
  ) {
    // The page may have scrolled since the last read: find the button under the point now.
    const page = await pageNow(ctx, call, window);
    const button = buttonAt(ctx, window, at);
    if (button) {
      once = assertOnce(ctx, call, app.id, button, page, undefined, p.again);
      sending = sendsForm(app.id, button);
      if (sending) await assertFilled(ctx, call, window);
    }
    assertSinglePress(once, p.kind === "doubleClick" ? 2 : 1);
    assertNotTheirsSince(ctx, call, window, p.personSince);
    if (
      button &&
      sending &&
      (await untilTheyLeaveForm(ctx, call, window, () => focusFacts(ctx, call, window)))
    ) {
      const now = await pageNow(ctx, call, window);
      const still = buttonAt(ctx, window, at);
      if (!still || still.facts.label !== button.facts.label)
        throw notDelivered("stale_element", "element_changed_read_ui_tree_again");
      once = assertOnce(ctx, call, app.id, still, now, undefined, p.again);
      await assertFilled(ctx, call, window);
    }
  }
  const boxes = sending ? unreadBoxes(ctx, call, window) : {};
  // Named before the click, while the element is still there.
  const label = clicks ? labelAt(ctx, window, at) : undefined;
  const noteSent = () => {
    noteActing(ctx, call, window);
    return noteActed(ctx, call, {
      ...actedWindow(ctx, window),
      at,
      kind: p.kind === "scroll" ? "scroll" : "click",
      brisk: true,
    });
  };
  // Only a click has a rule about the foreground: a drag or a scroll goes there by itself when the
  // background cannot take it, and refusing one that asked for it only cost a turn.
  const retry = clicks ? p.retry : undefined;
  let onFile = false;
  // A retry selects by element first as well: that is another route than the click that failed.
  if (p.kind === "click" && (retry || p.delivery === "auto")) {
    const row = await selectFileRow(ctx, call, app, window, at, noteSent);
    onFile = row !== undefined;
    if (row) noteClick(ctx, call, window, at, label, true);
    if (row === "selected" || (row === "sent" && !retry)) {
      ctx.opening = undefined;
      return {
        ok: true,
        delivery: "background",
        ...(row === "selected" ? { selected: true } : {}),
      } satisfies R<"host.computer.pointer">;
    }
  }
  if (retry) {
    try {
      assertRetry(ctx, call, window, at, retry.freshRead);
    } catch (error) {
      if (!(error instanceof ComputerError) || error.detail !== "foreground_click_read_again_first")
        throw error;
      const now = await readWindow(ctx, call, window, DEFAULT_TREE_LIMITS);
      const complete = !now.raw.truncated || !!now.raw.whole;
      if (!complete || !onlyPlacesCursor(now.mapped.facts, at)) throw error;
    }
    // Judged before the person is asked for the foreground, and again when they agreed.
    if (p.delivery === "auto") throw notDelivered("needs_foreground", "foreground_click_requested");
  }
  let suspectedNoop = false;
  const opens =
    clicks && nameOpensField(label) ? await beforeOpening(ctx, call, app, window) : undefined;
  const saves = clicks && nameSaves(label) ? await beforeSaving(ctx, call, app, window) : undefined;
  let calendarNote: ReturnType<typeof noteCalendar> | undefined;
  await arrive(call, noteSent());
  const delivery = await timed(call, "injectMs", () =>
    pressOnce(ctx, call, once, () => {
      calendarNote = mayOpen ? noteCalendar(ctx, call, window, onCalendar) : undefined;
      return ctx.driver
        .pointer(
          window,
          {
            kind: p.kind,
            at,
            to,
            dx: p.dx,
            dy: p.dy,
            delivery: p.delivery,
            inject: (run) => ctx.activity.injecting(call.scope.runId, run),
            borrowed: (cost) => noteBorrow(call, cost),
            suspectedNoop: () => {
              suspectedNoop = true;
            },
          },
          call.signal,
        )
        .catch((error: unknown) => {
          if (!maybeSent(error)) calendarNote?.notSent();
          if (retry && maybeSent(error)) spendRetry(ctx, call, window, at);
          if (sending && maybeSent(error)) forgetFilled(ctx, call, window);
          throw visibleRefusal(error, window);
        });
    }),
  );
  calendarNote?.sent();
  if (sending) forgetFilled(ctx, call, window);
  if (clicks && !suspectedNoop) ctx.opening = undefined;
  if (clicks || p.kind === "drag")
    await noteCaretClick(ctx, call, app.id, window, to ? [at, to] : [at], began);
  if (p.kind === "drag" || p.kind === "doubleClick")
    ctx.selectedIn = {
      runId: call.scope.runId,
      window: windowKey(window),
      points: to ? [at, to] : [at],
      at: began,
    };
  opens?.();
  saves?.();
  // The thing dragged is there now, and so is the cursor.
  if (to) noteActed(ctx, call, { ...actedWindow(ctx, window), at: to, kind: "click" });
  if (p.kind === "drag") noteEntered(ctx, call, entryOf(ctx, call, app.id, window, {}));
  // A click or drag can move or close this app's windows.
  forgetWindows(ctx, window.pid);
  if (retry) spendRetry(ctx, call, window, at);
  else if (clicks && delivery === "background") noteClick(ctx, call, window, at, label, onFile);
  return {
    ok: true,
    delivery,
    ...(suspectedNoop ? { suspectedNoop } : {}),
    ...(once?.kind === "once" ? { once: true } : {}),
    ...boxes,
  } satisfies R<"host.computer.pointer">;
}

/**
 * A paste of copied files needs no proof that the focus is not a password field: the most a text
 * field could get from it is a file name. Finder's windows never finish the password scan and
 * its file list is no text box, so moving files (Cmd+C, then Cmd+V or Cmd+Option+V) was refused
 * every time (F2, F3 and F4 of a bench batch). Text that comes from anywhere but a Finder copy
 * keeps the check, and so does an unreadable clipboard.
 */
async function pastesFiles(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  combo: readonly string[] | undefined,
) {
  if (ctx.driver.platform !== "darwin" || !ctx.driver.clipboardKinds) return false;
  const keys = normalizedKeys(combo ?? [])
    .sort()
    .join("+");
  if (keys !== "cmd+v" && keys !== "alt+cmd+v") return false;
  const kinds = await ctx.driver.clipboardKinds(call.signal).catch(() => null);
  call.signal.throwIfAborted();
  if (!kinds?.files) return false;
  return !kinds.text || kinds.finder || app.id.toLowerCase() === "com.apple.finder";
}

/**
 * A click on a file in a Finder list selects its row through accessibility: the same click sent to
 * the point in the background reached the window and selected nothing. Undefined when there is no
 * row at the point, false when there is one but nothing was sent and the click should be tried.
 */
async function selectFileRow(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: WindowInfo,
  at: Point,
  sending: () => void,
) {
  if (ctx.driver.platform !== "darwin" || app.id !== FINDER) return undefined;
  const limits = ctx.elements.get(windowKey(window))?.limits ?? DEFAULT_TREE_LIMITS;
  const { facts: known } = (await readWindow(ctx, call, window, limits)).mapped;
  const area = (f: ElementFacts) => (f.frame ? f.frame.width * f.frame.height : 0);
  const [hit] = [...known]
    .filter(([, f]) => f.frame && contains(f.frame, at))
    .sort(([, a], [, b]) => area(a) - area(b));
  // The small triangle that opens a folder in the list, or a button, keeps its own click.
  if (!hit || /button|triangle/i.test(hit[1].role)) return undefined;
  if (await inSourceList(ctx, call, window, hit[1])) return undefined;
  try {
    const step = planUiAction(known, hit[0], hit[1], "select", undefined);
    if (step.ax !== "AXSelected") return undefined;
    sending();
    const effect = await timed(call, "injectMs", () =>
      ctx.driver.uiAction(window, step.token, step.action, undefined, call.signal),
    );
    return effect === "confirmed" || effect === "selected" ? "selected" : "sent";
  } catch (error) {
    call.signal.throwIfAborted();
    if (maybeSent(error)) throw visibleRefusal(error, window);
    return false;
  }
}

/** Return and space press the button they reach, and return in a form's field submits it. */
async function onceForKeys(
  ctx: ServiceContext,
  call: Call,
  app: string,
  window: WindowInfo,
  target: Awaited<ReturnType<typeof factsFor>> | undefined,
  p: P<"host.computer.keys">,
) {
  const names = normalizedKeys(p.combo ?? []);
  const chord = names.some((name) => /^(?:cmd|ctrl)$/.test(name));
  const lineEnd = /[\r\n]\s*$/.test(p.text ?? "");
  const enter = names.some((name) => name === "return" || name === "enter") || lineEnd;
  // A typed space presses a button like the key does.
  const space = (names.includes("space") && !chord) || (!lineEnd && /^\s+$/.test(p.text ?? ""));
  const nothing = { once: [], sends: false };
  if (!enter && !space) {
    if (ctx.driver.platform !== "win32" || !target || !guarded(app, target)) return nothing;
    const inFront = p.delivery === "foreground";
    const clicked = assertClickOnce(ctx, call, app, target, target.page(), inFront);
    return { once: clicked ? [clicked] : [], sends: false };
  }
  const sent = hasSent(ctx, call, app);
  const matters = (at: Button | undefined) =>
    sent ||
    guarded(app, at) ||
    (!!at && hasFilled(ctx, call, window) && sendsForm(app, at)) ||
    (enter && !!at && returnSubmits(app, at.facts, chord));

  let at: Button | undefined = target;
  let role: string | undefined = target?.facts.role;
  // A field that is empty comes without a value in a read that did not hold values back.
  let was = target && !target.current.withheld ? (target.current.value ?? "") : undefined;
  let page: PageRead | undefined;
  if (target) {
    if (!matters(target)) return nothing;
    page = target.page();
  } else {
    if (!matters((await focusedElement(ctx, call, window)).element)) return nothing;
    page = await pageNow(ctx, call, window);
    // That read replaced the tokens.
    ({ role, element: at, value: was } = await focusedElement(ctx, call, window));
  }
  // Text typed and sent in one step is judged like text entered before.
  const entering = p.text?.trim()
    ? entryOf(ctx, call, app, window, { facts: at?.facts, text: p.text, was })
    : undefined;
  let once: ReturnType<typeof assertReturnOnce> = [];
  if (at && guarded(app, at)) {
    const pressed = assertOnce(ctx, call, app, at, page, entering, p.again);
    if (pressed) once = [pressed];
  } else if (at && enter && returnSubmits(app, at.facts, chord))
    once = assertReturnOnce(ctx, call, app, window, at, page, entering, p.again);
  // Return where a message is written, and keys whose receiver is unknown, may send it again.
  else if (
    sent &&
    (at ? enter && TEXT_ROLE.test(at.facts.role) && !looksUp(at.facts) : enter || !role)
  )
    assertPageOnce(ctx, call, app, page, entering, p.again);
  const sends = !!at && (sendsForm(app, at) || (enter && returnSubmits(app, at.facts, chord)));
  if (sends) await assertFilled(ctx, call, window);
  const presses = names.filter((name) => /^(?:return|enter|space)$/.test(name)).length;
  assertSinglePress(once, presses * (p.repeat ?? 1));
  return { once, sends };
}

const VALUE_UNREAD = "field_value_unread";

/** Enough to tell one entry of a list from the next; each key is a call of its own. */
const LIST_KEYS = /^[a-z0-9]{1,12}$/i;

/** Types on a list key by key, each only while the list still has the keyboard. */
async function keysOnList(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  text: string,
  press: (key: string) => ReturnType<ServiceContext["driver"]["keys"]>,
) {
  const [first = "", ...rest] = text.toLowerCase();
  let delivery = await press(first);
  // Some of it is in by now, so a failure must not have the whole of it typed again.
  const partly = { delivered: "yes", retry: "after_check" } as const;
  for (const key of rest) {
    // A password field that took the keyboard in between must not get the rest.
    if (!(await listHasKeyboard(ctx, call, window)))
      throw new ComputerError(
        "driver_error",
        "list_lost_keyboard",
        undefined,
        undefined,
        undefined,
        partly,
      );
    try {
      delivery = await press(key);
    } catch (error) {
      if (!(error instanceof ComputerError)) throw error;
      throw new ComputerError(
        "driver_error",
        "list_lost_keyboard",
        error.diagnostic,
        undefined,
        undefined,
        partly,
      );
    }
  }
  return delivery;
}

export async function keys(ctx: ServiceContext, call: Call, p: P<"host.computer.keys">) {
  // Refused in front too, so the person is not asked for the front first.
  const { platform } = ctx.driver;
  if (platform !== "darwin" && normalizedKeys(p.combo ?? []).includes("cmd"))
    assertAppShortcut(platform, p.combo);
  const from = begin(ctx);
  const on: KeysTarget = { from };
  try {
    const done = await sendOrToWindow(ctx, call, p, on);
    if (on.window) noteKeysField(ctx, call, on.window, on.elementId, p, from);
    noteCaretKeys(ctx, on.caret, p, on.held, from.at);
    if (on.settles) ctx.refusedText = undefined;
    return done;
  } catch (error) {
    if (maybeSent(error)) {
      ctx.lastField = undefined;
      noteCaretKeys(ctx, on.caret, p, on.held, from.at);
    }
    if (p.text !== undefined && on.window && !maybeSent(error))
      noteRefusedText(
        ctx,
        on.window,
        error instanceof ComputerError && error.detail === "list_takes_no_text",
        error instanceof ComputerError && error.detail === "element_takes_no_text",
      );
    throw on.follows && wantsFront(error) ? forField(error, on.elementId) : error;
  }
}

/** What acts on the window wherever its focus is. Nothing that depends on text or a selection. */
const FOR_THE_WINDOW = /^(?:ctrl\+s|esc(?:ape)?)$/;

/** The keys once more, for the window's own element; `why` it cannot be tried. */
type Instead = { keys: P<"host.computer.keys">; borrows: boolean } | { why: string };

/**
 * The window's own element, for keys its field could not get. While a menu of the app is open on
 * Linux (GNOME Text Editor) no field takes the focus: the driver sends nothing, and in the very
 * same window a save works. `undefined` for keys that are never sent there.
 */
async function windowInstead(
  ctx: ServiceContext,
  call: Call,
  p: P<"host.computer.keys">,
  on: KeysTarget,
  error: unknown,
  started: number,
): Promise<Instead | undefined> {
  const { window } = on;
  if (ctx.driver.platform !== "linux" || p.delivery !== "foreground" || !window) return undefined;
  if (p.text !== undefined || (p.repeat ?? 1) !== 1 || on.elementId === undefined) return undefined;
  if (!FOR_THE_WINDOW.test(normalizedKeys(p.combo ?? []).join("+"))) return undefined;
  if (!wantsFront(error) || error.detail !== "target_focus_unconfirmed") return undefined;
  const roots = [...(ctx.elements.get(windowKey(window))?.facts ?? [])].filter(
    ([, facts]) => facts.parent === undefined && /^(?:window|frame)$/.test(facts.role),
  );
  // The read can hold other windows of the app; then only its title tells which one is meant.
  const own =
    roots.length === 1
      ? roots
      : roots.filter(([, facts]) => facts.label && facts.label.trim() === window.title.trim());
  const [root] = own;
  if (root?.[0] === on.elementId) return undefined;
  if (own.length !== 1 || !root) return { why: `${roots.length} windows in the read` };
  const keys = { ...p, window: window.id, elementId: root[0] };
  if (await namedInFront(ctx, call, window)) return { keys, borrows: false };
  // A step that borrows the foreground has given it back by now. It may borrow it for this very
  // window once more: the person allowed this step, unless they have gone to work since.
  if (!(await ctx.driver.borrowsForeground?.(window, call.signal))) return { why: "not in front" };
  const session = await ctx.driver.session(call.signal).catch(() => undefined);
  call.signal.throwIfAborted();
  if (!session || session.locked) return { why: "locked or unknown session" };
  const quiet = ctx.activity.observe(call.scope.runId, session.hidIdleSeconds);
  if (quiet * 1000 < performance.now() - started) return { why: "the person is at work" };
  return { keys, borrows: true };
}

/** The refusal of the field, which also says whether the window itself was tried. */
const fieldRefused = (error: ComputerError, tried: boolean, why: string) => {
  const said = `window ${tried ? "tried" : "not tried"}: ${why}`;
  return new ComputerError(
    error.code,
    `target_focus_unconfirmed_window_${tried ? "tried" : "not_tried"}`,
    error.diagnostic ? `${said}; ${error.diagnostic}` : said,
    error.choices,
    error.recovery,
    error.disposition,
  );
};

/** One step of keys, and at most once more to the window when its field could not get them. */
async function sendOrToWindow(
  ctx: ServiceContext,
  call: Call,
  p: P<"host.computer.keys">,
  on: KeysTarget,
) {
  const started = performance.now();
  try {
    return await sendKeys(ctx, call, p, on);
  } catch (error) {
    const instead = await windowInstead(ctx, call, p, on, error, started);
    if (!instead || !(error instanceof ComputerError)) throw error;
    if ("why" in instead) throw fieldRefused(error, false, instead.why);
    const again: KeysTarget = { from: on.from, ...(instead.borrows ? {} : { inFront: true }) };
    try {
      const done = await sendKeys(ctx, call, instead.keys, again);
      Object.assign(on, { elementId: again.elementId, settles: again.settles });
      return done;
    } catch (failed) {
      call.signal.throwIfAborted();
      if (maybeSent(failed)) throw failed;
      // Refused as well: the first reason is the one that helps, the other goes to the log.
      const why = failed instanceof ComputerError ? (failed.detail ?? failed.code) : "failed";
      // Stopped for any other reason, it never came to asking the window for the keyboard.
      throw fieldRefused(error, why.startsWith("target_focus_unconfirmed"), why);
    }
  }
}

/** The window manager itself says that this very window is in front. A guess is not enough here. */
async function namedInFront(ctx: ServiceContext, call: Call, window: WindowInfo) {
  const front = await ctx.driver.frontWindow?.(call.signal).catch(() => undefined);
  call.signal.throwIfAborted();
  return !!front?.named && front.windowId === window.id;
}

/** Refused before anything went out, and only for want of the foreground. */
const wantsFront = (error: unknown): error is ComputerError =>
  error instanceof ComputerError && error.code === "needs_foreground" && !maybeSent(error);

/**
 * Keys that followed the last field and need the foreground. The caller asks the person and sends
 * them again, and that is input after the field was used: so the refusal names the field, and the
 * second step names it too, like any other.
 */
const forField = (error: ComputerError, elementId: string | undefined) =>
  elementId === undefined
    ? error
    : new ComputerError(
        error.code,
        error.detail,
        error.diagnostic,
        error.choices,
        { ...error.recovery, focusTargets: [elementId] },
        error.disposition,
      );

/** Real keys for a page's date or time field, part by part, each read back before the next. */
async function typeDate(
  ctx: ServiceContext,
  call: Call,
  app: string,
  window: WindowInfo,
  facts: ElementFacts,
  { box, now, wanted, left }: WebDateWork,
  p: P<"host.computer.keys">,
) {
  const text = p.text ?? "";
  let delivery: "background" | "foreground" = "background";
  if (left.length) {
    if (p.delivery !== "foreground") throw notDelivered("needs_foreground", "web_date_takes_keys");
    if ((await ctx.driver.session(call.signal)).locked) throw new ComputerError("screen_locked");
    noteActing(ctx, call, window);
    noteActed(ctx, call, {
      ...actedWindow(ctx, window),
      ...(facts.frame ? { at: frameCenter(facts.frame) } : {}),
      kind: "type",
    });
    let sent = false;
    const unconfirmed = (error?: unknown) =>
      new ComputerError(
        "unsupported",
        "web_date_unconfirmed",
        error instanceof ComputerError ? (error.detail ?? error.code) : undefined,
        undefined,
        undefined,
        { delivered: "yes", retry: "after_check" },
      );
    const type = async (part: Identified, keys: string) => {
      // The person may have come to this part since the first one was typed.
      assertWritable(ctx, call, window, part.facts, undefined);
      const unsent = [part.facts, box.facts].map((at) =>
        noteWrite(ctx, call, window, at, { typed: undefined }),
      );
      try {
        delivery = await ctx.driver.keys(
          window,
          {
            elementToken: part.token,
            ...(part.facts.frame ? { at: frameCenter(part.facts.frame) } : {}),
            text: keys,
            delivery: p.delivery,
            inject: (run) => ctx.activity.injecting(call.scope.runId, run),
            borrowed: (cost) => noteBorrow(call, cost),
          },
          call.signal,
        );
        sent = true;
      } catch (error) {
        if (maybeSent(error)) sent = true;
        else for (const undo of unsent) undo();
        throw error;
      }
    };
    let done: boolean;
    try {
      done = await timed(call, "injectMs", () =>
        typeWebDate(ctx, call, window, box, now, wanted, type),
      );
    } catch (error) {
      call.signal.throwIfAborted();
      if (!sent) throw error;
      // Some of it is in: sent again as if nothing had happened, it would not be looked at first.
      throw unconfirmed(error);
    } finally {
      if (sent) noteEntered(ctx, call, entryOf(ctx, call, app, window, { facts, text }));
    }
    if (!done) throw unconfirmed();
    noteDate(ctx, call, window, now, wanted, []);
  }
  return {
    ok: true,
    delivery,
    effect: "confirmed",
    focusValue: text.trim(),
  } satisfies R<"host.computer.keys">;
}

/** Which window was meant, also when the step is refused, and whether it makes up for a refused text. */
interface KeysTarget {
  window?: WindowInfo;
  settles?: boolean;
  elementId?: string | undefined;
  /** The call named no element; they go to the field used last. */
  follows?: boolean;
  from?: Begun;
  /** The window was found to be in front already, by its id. */
  inFront?: boolean;
  /** Where the place in the field matters, and what the field held. */
  caret?: CaretState | undefined;
  held?: string | undefined;
}

/** Keys that name no element, for the text field this run used last; undefined when it is not sure. */
async function followsField(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  p: P<"host.computer.keys">,
) {
  const elementId = await lastField(ctx, call, window, p);
  if (!elementId) return undefined;
  try {
    const target = await factsFor(ctx, call, window, elementId);
    if (takesFreeText(target.facts) && !target.nameBox && !target.entry)
      return { elementId, target };
  } catch (error) {
    call.signal.throwIfAborted();
    if (!(error instanceof ComputerError)) throw error;
  }
  ctx.lastField = undefined;
  return undefined;
}

async function sendKeys(
  ctx: ServiceContext,
  call: Call,
  p: P<"host.computer.keys">,
  on: KeysTarget,
) {
  invalidateSecureScans(ctx);
  startStep(ctx, call, isEscape(p.combo));
  if (p.text === undefined && p.combo === undefined)
    throw notDelivered("driver_error", "text_or_combo_required");
  const app = await resolveApp(ctx, call, p.app);
  const command: CommandTarget | undefined = isCommand(p.combo)
    ? await timed(call, "windowMs", () =>
        commandWindow(
          ctx,
          call,
          app,
          p.window ?? (p.elementId ? issuingWindow(ctx, call, app, p.elementId) : undefined),
          p.combo,
          !!p.elementId,
        ),
      )
    : undefined;
  if (!command) forgetMeant(ctx, call, app.pid);
  const meant = command || p.elementId ? p.window : await keysWindow(ctx, call, app, p.window);
  const window = command?.window ?? (await resolveInputWindow(ctx, call, app, meant, p.elementId));
  on.window = window;
  if (p.delivery === "foreground") {
    assertAppShortcut(ctx.driver.platform, p.combo);
    // A driver that borrows the foreground brings the window forward for the step itself (and
    // the foreground step's bringToFront skipped it); it checks the app is in front at each key.
    if (!on.inFront && !(await ctx.driver.borrowsForeground?.(window, call.signal))) {
      if (!ctx.driver.frontWindow) assertFrontmost(await ctx.driver.frontmostApp(call.signal), app);
      else if ((await ctx.driver.frontWindow(call.signal))?.windowId !== window.id)
        throw notDelivered("target_moved", "target_app_not_frontmost");
    }
  }
  // Finder's field for a file name has the keyboard to itself, and a driver that cannot reach it in
  // the background tries for 1.7 s before it refuses. Once this driver has refused, the next key goes
  // to the foreground at once; a driver that delivers is never skipped.
  const follows = p.elementId ? undefined : await followsField(ctx, call, window, p);
  if (follows) p = { ...p, elementId: follows.elementId };
  on.elementId = p.elementId;
  on.follows = !!follows;
  keepWindows(ctx, on.from, window.pid);
  const typing = p.text === undefined ? undefined : "text";
  const aimed = () => factsFor(ctx, call, window, p.elementId as string, false, typing);
  let target = follows?.target ?? (p.elementId ? await aimed() : undefined);
  if (!target) await assertNotAutofillFocused(ctx, call, window);
  const calendar =
    target && p.combo && ctx.driver.platform === "win32"
      ? calendarByKeys(target, target.known, p.combo)
      : undefined;
  if (calendar && p.elementId) {
    await refuseCalendar(ctx, call, window, calendar);
    target = await aimed();
  }
  const mayOpen = !!calendar || (!target && !!p.combo && mayOpenByKeys(ctx, window, p.combo));
  await assertNoAutofillPanel(ctx, call, window, p);
  // A row is no field: a text aimed at one goes wherever the keyboard is.
  let toField = !!target && TEXT_ROLE.test(target.facts.role);
  const inline = await renameField(ctx, call, app, window, p.text !== undefined && !toField);
  // The field for a name lies over its entry and is not in the tree, so the entry is what gets
  // named. The keys belong to the field; aiming them at the entry would end the edit.
  const entryOpen = inline && target ? isBeingNamed(target.facts, inline) : undefined;
  if (entryOpen === "other" && p.text !== undefined)
    throw notDelivered("unsupported", "rename_other_entry_open");
  if (entryOpen === "this") {
    target = undefined;
    toField = false;
  }
  if (p.text !== undefined && !toField) {
    assertNotListRow(ctx, target?.facts);
    if (!inline && target) assertTakesText(target.facts, p.text);
    await awaitOpenedField(ctx, call, app, window);
  }
  const settles = await assertNotForRefusedText(
    ctx,
    call,
    window,
    p,
    toField || !!inline,
    p.elementId !== undefined,
  );
  on.settles = settles && p.text !== undefined;
  const opens = keysOpenField(p.combo) ? await beforeOpening(ctx, call, app, window) : undefined;
  const saves =
    p.text === undefined && keysSave(ctx.driver.platform, p.combo)
      ? await beforeSaving(ctx, call, app, window)
      : undefined;
  if (inline && p.delivery !== "foreground" && ctx.inlineEditorRefused)
    throw notDelivered("needs_foreground", "inline_editor_has_keyboard");
  const nameBox = takesRealKeys(ctx, target?.nameBox) ? target?.nameBox : undefined;
  const leaves =
    p.text === undefined && normalizedKeys(p.combo ?? []).every((key) => /^esc(?:ape)?$/.test(key));
  if (nameBox && p.delivery !== "foreground" && !leaves)
    throw notDelivered("needs_foreground", "name_box_takes_keys");
  let fileType: "left_out" | "hidden" | undefined;
  if (target?.nameBox && p.text !== undefined) {
    const box = { held: target.current.value, edited: target.nameBox.edited };
    const name = await nameWithoutHiddenType(ctx, call, app, window, box, p.text);
    fileType = name.fileType;
    p = { ...p, text: name.text };
    if (name.asked) target = sameNameBox(target, await aimed());
  }
  let press = await onceForKeys(ctx, call, app.id, window, target, p);
  assertNotTheirsSince(ctx, call, window, p.personSince);
  if (
    press.sends &&
    (await untilTheyLeaveForm(ctx, call, window, () => focusFacts(ctx, call, window)))
  ) {
    if (p.elementId && entryOpen !== "this") target = await aimed();
    press = await onceForKeys(ctx, call, app.id, window, target, p);
  }
  const { once, sends } = press;
  const boxes = sends ? unreadBoxes(ctx, call, window) : {};
  const facts = target?.facts;
  if (
    target?.unread &&
    (p.text !== undefined || comboEffect(ctx.driver.platform, p.combo) === "edit")
  ) {
    // A form is not sent as if this field had been filled in.
    if (p.text?.trim())
      noteFilled(ctx, call, window, target.facts, {
        ...(looksUp(target.facts) ? {} : { wrote: p.text }),
        echoed: echoes(target.page(), p.text),
      });
    throw notDelivered("unsupported", VALUE_UNREAD);
  }
  await assertNotCounting(ctx, call, window, facts, p);
  const dated =
    target && p.text !== undefined ? await webDate(ctx, call, window, target, p.text) : undefined;
  if (target && dated) {
    if (p.combo) throw notDelivered("unsupported", "web_date_alone");
    return typeDate(ctx, call, app.id, window, target.facts, dated, p);
  }
  // Left out where the field is empty; withheld, it is not known.
  on.held = target && !target.current.withheld ? (target.current.value ?? "") : undefined;
  const caret = target && (await caretFor(ctx, call, app.id, window, target.facts, on.held, p));
  on.caret = caret;
  if (caret?.meant && p.delivery !== "foreground")
    throw notDelivered("needs_foreground", CARET_UNKNOWN);
  if (target && facts && p.text?.trim() && !/[\r\n\t]/.test(p.text) && !p.combo)
    noteFilled(ctx, call, window, facts, {
      ...(looksUp(facts) || facts.role === "AXDateTimeArea" ? {} : { wrote: p.text }),
      echoed: echoes(target.page(), p.text),
    });
  // Keys that type no character (escape, return, tab, arrows, …) need no proof of which text box
  // has the keyboard: the check guards characters landing in a password field.
  const shortcut =
    p.text === undefined &&
    ((!facts && (await pastesFiles(ctx, call, app, p.combo))) ||
      isNonTextShortcut(ctx.driver.platform, p.combo) ||
      isNavigationCombo(p.combo) ||
      isMovementChord(ctx.driver.platform, p.combo));
  if (p.text !== undefined && !toField && !inline)
    await assertNotFileList(ctx, app, () => listHasKeyboard(ctx, call, window));
  // A list takes no text, only single keys: they select the entry whose name starts with them.
  const onList =
    !facts &&
    p.text !== undefined &&
    p.delivery !== "foreground" &&
    (await listKeepsKeyboard(ctx, call, window, !p.combo && LIST_KEYS.test(p.text ?? "")));
  if (onList && (p.combo || !LIST_KEYS.test(p.text ?? "")))
    throw notDelivered("unsupported", "list_takes_no_text");
  let secure: boolean | "unknown" | "occluded";
  try {
    secure = shortcut
      ? false
      : await refuseSecure(ctx, call, window, facts, {
          requireProof: !!facts && !ctx.driver.features.secureTree,
        });
    // Without an element and without an OS focus check we cannot rule out a password field. Only a
    // proven "not a password field" lets free-form text through (a platform that cannot see
    // the real receiver answers "unknown", and its keys used to land in a background password field);
    // an incomplete scan still gets its separate confirmation in confirmUnscannedInput.
    if (
      !facts &&
      secure === "unknown" &&
      !ctx.elements.get(windowKey(window))?.secureScanIncomplete &&
      !onList
    )
      throw new ComputerError("unsupported", "focus_check_unavailable_use_elementId");
  } catch (error) {
    throw visibleRefusal(error, window);
  }
  if (p.delivery === "foreground" && (await ctx.driver.session(call.signal)).locked)
    throw new ComputerError("screen_locked");
  if (!shortcut)
    await timed(call, "focusMs", () =>
      confirmUnscannedInput(ctx, call, window, target?.token, facts),
    );
  // Text and editing keys aimed at a field change its value just as a value write does.
  const moves =
    p.text === undefined &&
    (isNavigationCombo(p.combo) || isMovementChord(ctx.driver.platform, p.combo));
  const effect = comboEffect(ctx.driver.platform, p.combo);
  // Arrows and space change a choice; they only move or press elsewhere.
  const chooses =
    !!facts &&
    holdsChoice(facts) &&
    !normalizedKeys(p.combo ?? []).every((key) => /^(?:tab|esc|return|enter)$/.test(key));
  const writes = p.text !== undefined || effect !== "none" || chooses;
  let text = p.text;
  if (text !== undefined && target && facts?.role === "AXDateTimeArea") {
    const field = await readDateField(ctx, call, window, target);
    const date = field && parseDate(text, field.order);
    if (field && date) {
      for (const part of field.parts.values())
        assertWritable(ctx, call, window, part.facts, undefined);
      // Without separators the page's own parts take the digits one after another.
      text = dateDigits(date, field.order);
      noteActing(ctx, call, window);
      if (
        p.combo === undefined &&
        p.delivery === "auto" &&
        (await timed(call, "injectMs", () => stepDate(ctx, call, window, target, field, date)))
      )
        return { ok: true, delivery: "background" } satisfies R<"host.computer.keys">;
    }
  }
  const area = target && datePartOf(target.facts, target.known);
  const digits = area && !p.combo && DATE_PART.test(p.text ?? "") ? Number(p.text) : undefined;
  if (target && area && digits !== undefined && p.delivery === "auto") {
    assertWritable(ctx, call, window, target.facts, undefined);
    noteActing(ctx, call, window);
    noteWrite(ctx, call, window, target.facts, { typed: undefined });
    await timed(call, "injectMs", () => datePartTo(ctx, call, window, target, area, digits));
    noteFilled(ctx, call, window, target.facts, { wrote: p.text, echoed: true })();
    noteEntered(
      ctx,
      call,
      entryOf(ctx, call, app.id, window, { facts: target.facts, text: p.text }),
    );
    return {
      ok: true,
      delivery: "background",
      focusValue: String(digits),
    } satisfies R<"host.computer.keys">;
  }
  const focused =
    target && facts && !moves
      ? await timed(call, "focusMs", () =>
          focusTextField(ctx, call, window, target, relocate(ctx, call, window, facts)),
        )
      : undefined;
  // Focusing a field can scroll the page and replace its token.
  const place = focused ?? target;
  // Space is a navigation key on a button and a character in a text field.
  if (target && facts && writes)
    assertWritable(
      ctx,
      call,
      window,
      place?.facts ?? facts,
      focused ? focused.value : target.current.value,
    );
  // Without an element the keys go to whatever has the focus.
  const written =
    writes && !target
      ? await timed(call, "focusMs", () =>
          assertFocusWritable(ctx, call, window, () => focusFacts(ctx, call, window)),
        )
      : facts;
  if (!target && written?.unread && (p.text !== undefined || effect === "edit"))
    throw notDelivered("unsupported", VALUE_UNREAD);
  if (editsAfterTab(ctx.driver.platform, p.combo, p.repeat)) assertNoneHeld(ctx, call, window);
  const pasted = await watchPaste(ctx, call, window, p);
  const cut = cutsKeys(ctx.driver.platform, p.combo) ? await watchCut(ctx, call) : undefined;
  noteActing(ctx, call, window, p.combo !== undefined);
  // Noted before anything is sent: a step that fails half way has typed some of it.
  let unsent = () => {};
  if (written && (p.text !== undefined || effect === "edit" || chooses))
    unsent = noteWrite(ctx, call, window, written, {
      typed: effect === "edit" ? undefined : p.text,
    });
  noteActed(ctx, call, {
    ...actedWindow(ctx, window),
    ...(place?.facts.frame ? { at: frameCenter(place.facts.frame) } : {}),
    kind: "type",
  });
  const enters = p.text !== undefined || chooses || effect === "edit";
  const receiver =
    enters && !target && hasSent(ctx, call, app.id)
      ? await focusedElement(ctx, call, window)
      : undefined;
  const entry = enters
    ? entryOf(ctx, call, app.id, window, {
        facts: place?.facts ?? written ?? receiver?.element?.facts,
        ...(p.text !== undefined ? { text: p.text } : {}),
        was: target
          ? (focused?.value ?? (target.current.withheld ? undefined : (target.current.value ?? "")))
          : receiver?.value,
        // What a paste brought in is not known here; the other edits only take text away.
        cleared: p.text === undefined && !chooses && !normalizedKeys(p.combo ?? []).includes("v"),
      })
    : undefined;
  const naming =
    inline && !target && text !== undefined ? textForName(inline.editing, text) : undefined;
  if (naming) text = naming.text;
  // Selecting, copying and pasting in the field for a name are the field's own; making its window
  // take a command first would end the edit.
  const inName =
    !!inline &&
    !target &&
    (comboEffect(ctx.driver.platform, p.combo) !== "none" ||
      normalizedKeys(p.combo ?? []).includes("c"));
  type Step = Parameters<typeof ctx.driver.keys>[1];
  const send = (
    step: Pick<Step, "elementToken" | "at" | "atCaret" | "text" | "combo" | "repeat" | "pressable">,
  ) => {
    call.signal.throwIfAborted();
    return ctx.driver.keys(
      window,
      {
        ...step,
        delivery: p.delivery,
        ...(on.inFront ? { inFront: () => namedInFront(ctx, call, window) } : {}),
        seen: (confirmed) => {
          seen = seen !== false && confirmed;
        },
        keptSelected: () => {
          kept = true;
        },
        inject: (run) => ctx.activity.injecting(call.scope.runId, run),
        borrowed: (cost) => {
          noteBorrow(call, cost);
          toSheet ||= cost.toSheet === true;
        },
        ...(command?.check && step.combo && !inName ? { command: command.check } : {}),
      },
      call.signal,
    );
  };
  /**
   * Keys meant for one place in a page's field. Even with its window in front the page may not tell
   * its caret before that moves, and a text put in through accessibility would still go to the end;
   * real keys go where the page has its caret.
   */
  const sendAll = async (step: Parameters<typeof send>[0]) => {
    if (!caret?.meant) return send(step);
    if (!(await stillInFront(ctx, call, window)))
      throw notDelivered("target_moved", "target_app_not_frontmost");
    return send({ ...step, atCaret: true });
  };
  let seen: boolean | undefined;
  let kept = false;
  let toSheet = false;
  let delivery: Awaited<ReturnType<typeof ctx.driver.keys>>;
  let holds = () => {};
  // Text that may be in the field counts as entered, before the press of the same step is noted.
  const typed = async <T>(send: () => Promise<T>) => {
    const entered = () => {
      if (entry) noteEntered(ctx, call, entry);
      const into = place?.facts ?? written ?? receiver?.element?.facts;
      if (sends || (enters && !into && p.text === undefined)) forgetFilled(ctx, call, window);
      else if (enters && into)
        holds = noteFilled(ctx, call, window, into, {
          // Return after the text may have turned it into a tag, and a date takes digits.
          ...(p.text === undefined ||
          normalizedKeys(p.combo ?? []).some((key) => /^(?:return|enter)$/.test(key)) ||
          into.role === "AXDateTimeArea" ||
          looksUp(into)
            ? {}
            : { wrote: p.text }),
          echoed: echoes(target?.page(), p.text),
        });
    };
    try {
      const done = await send();
      entered();
      return done;
    } catch (error) {
      if (maybeSent(error)) entered();
      else await pasted?.(error);
      throw error;
    }
  };
  // Only plain text into a named field can be told from what else may have changed there.
  const was =
    target && !target.current.withheld ? (focused?.value ?? target.current.value ?? "") : undefined;
  // A value that was not told is none that is known to be empty.
  const knownEmpty =
    !!target && !target.current.withheld && (focused?.value ?? target.current.value) === "";
  // Typed into whatever has the focus: the check of that field has just read what it held.
  const into = place?.facts ?? written;
  const old = target ? was : call.was?.value;
  const wentIn =
    into && old !== undefined && text !== undefined && !p.combo && !onList && !naming
      ? noteTyping(ctx, call, window, into, { was: old, text })
      : undefined;
  /** Whether the field for a name was seen to hold it; undefined where the text went elsewhere. */
  let named: boolean | undefined = naming ? false : undefined;
  /** Return goes out only once the field holds the name: it would keep a wrong one. */
  const typeName = async (full: string, typing: string) => {
    let via = await send({ text: typing });
    let now = await nameShown(ctx, call, window, full);
    // Put right once, and only over what this step typed or found: anything else is the person's.
    const ours = (name: string) => name.startsWith(typing) || name === inline?.editing?.name;
    if (now !== undefined && now !== full && ours(now)) {
      const wrong = now;
      try {
        await send({ combo: ["cmd", "a"] });
        await assertAllSelected(ctx, call, window);
        via = await send({ text: full });
      } catch (error) {
        call.signal.throwIfAborted();
        if (error instanceof ComputerError) throw nameDiffers(wrong);
        throw error;
      }
      now = await nameShown(ctx, call, window, full);
    }
    if (now !== undefined && now !== full) throw nameDiffers(now);
    named = now === full;
    if (!p.combo) return via;
    try {
      // The field is gone or cannot be read: on the list, return would open the next name.
      if (now === undefined) throw notDelivered("unsupported", "rename_field_not_open");
      return await send({
        combo: p.combo,
        ...(p.repeat !== undefined ? { repeat: p.repeat } : {}),
      });
    } catch (error) {
      call.signal.throwIfAborted();
      if (!(error instanceof ComputerError) || maybeSent(error)) throw error;
      // The name is in: the whole step once more would type it a second time.
      throw new ComputerError(
        "driver_error",
        "rename_key_not_sent",
        error.diagnostic,
        undefined,
        undefined,
        { delivered: "yes", retry: "after_check" },
      );
    }
  };
  /**
   * The name for a file in a save panel or a box for renaming. The app selects its own proposal up to the file type, and
   * a name with a type typed over that got both. What is selected is not told, so the field is read
   * before return, which would keep the wrong name, and put right once.
   */
  const typeFileName = async (name: string, proposed: string, step: Parameters<typeof send>[0]) => {
    const { combo, repeat, ...only } = step;
    const wrong = withBothTypes(proposed, name);
    const read = async (before: string) =>
      place
        ? namedValue(ctx, call, window, place, name, before)
        : (await focusValue(ctx, call, window))?.value;
    let via = await sendAll(only);
    let now = await read(proposed);
    if (now === wrong) {
      // The read above settled whose the wrong name is; the right one is the bot's as well.
      const undo = into ? noteWrite(ctx, call, window, into, { value: name }) : undefined;
      try {
        if (place && target) {
          const { token } = await aimed();
          await ctx.driver.uiAction(window, token, "setValue", name, call.signal);
        } else {
          await send({ combo: [ctx.driver.platform === "darwin" ? "cmd" : "ctrl", "a"] });
          via = await send({ text: name });
        }
      } catch (error) {
        if (!maybeSent(error)) undo?.();
        call.signal.throwIfAborted();
        if (error instanceof ComputerError) throw fileNameDiffers(wrong);
        throw error;
      }
      now = await read(wrong);
      if (now !== name) throw fileNameDiffers(now ?? wrong);
    }
    // Unread, it may hold both types: the driver's own word for the text does not count then.
    named = now === name;
    if (!combo) return via;
    try {
      return await send({
        ...(only.elementToken !== undefined
          ? { elementToken: place && target ? (await aimed()).token : only.elementToken }
          : {}),
        combo,
        ...(repeat !== undefined ? { repeat } : {}),
      });
    } catch (error) {
      call.signal.throwIfAborted();
      // The name is in, so only the key is left to send.
      throw error instanceof ComputerError ? keyAfterText(error) : error;
    }
  };
  const calendarNote = mayOpen ? noteCalendar(ctx, call, window, !!calendar) : undefined;
  const { saving } = ctx;
  const proposed =
    !naming &&
    !nameBox &&
    !onList &&
    into &&
    p.text !== undefined &&
    givesType(old, p.text) &&
    ((!!target?.nameBox && !target.nameBox.edited) || isSaveName(ctx, call, window, saving, into))
      ? old
      : undefined;
  // An app selects the name it proposes for a file so that the new one goes over it, and so does a
  // list with the name of the entry it opens a box for.
  const over =
    !!place &&
    p.text !== undefined &&
    ((!!target?.nameBox && !target.nameBox.edited) ||
      isSaveName(ctx, call, window, saving, place.facts) ||
      (await selectedHere(ctx, call, window, place.facts)));
  // Without a named field the keyboard decides, for the keys that selected as for the text.
  const selected =
    over ||
    selectedSomewhere(ctx, call, window) ||
    (!place &&
      ctx.selectedIn?.runId === call.scope.runId &&
      ctx.selectedIn.window === windowKey(window));
  try {
    // It opens with what is to be typed over selected; once edited, all of it is meant. A name
    // that brings its file type goes over the old type too, which is not selected.
    if (nameBox && p.text !== undefined && (nameBox.edited || givesType(was, p.text)))
      await send({ elementToken: place?.token, combo: ["ctrl", "a"] });
    if (naming?.selectAll) {
      await send({ combo: ["cmd", "a"] });
      await assertAllSelected(ctx, call, window);
    }
    delivery = await timed(call, "injectMs", () =>
      pressOnce(
        ctx,
        call,
        once,
        () =>
          typed(() =>
            onList
              ? keysOnList(ctx, call, window, p.text ?? "", (key) => send({ combo: [key] }))
              : naming?.full !== undefined
                ? typeName(naming.full, naming.text)
                : ((step: Parameters<typeof send>[0]) =>
                    proposed !== undefined && p.text !== undefined
                      ? typeFileName(p.text, proposed, step)
                      : sendAll(step))({
                    elementToken: place?.token,
                    ...(place?.facts.actions.includes("AXPress") &&
                    !place.facts.editor &&
                    place.facts.role !== "AXDateTimeArea" &&
                    !TEXT_ROLE.test(place.facts.role)
                      ? { pressable: true }
                      : {}),
                    ...(place && target
                      ? placeOf(
                          ctx.driver.platform,
                          place,
                          target.known,
                          was,
                          // An address or a search is typed over, as a person does it.
                          over || looksUp(place.facts),
                        )
                      : place?.facts.frame
                        ? { at: frameCenter(place.facts.frame) }
                        : {}),
                    text,
                    combo: p.combo,
                    ...(p.repeat !== undefined ? { repeat: p.repeat } : {}),
                  }),
          ),
        p.text !== undefined &&
          !/[\r\n]/.test(p.text) &&
          (p.combo?.length ?? 0) <= 1 &&
          (p.repeat ?? 1) === 1,
      ),
    );
    calendarNote?.sent();
    if (normalizedKeys(p.combo ?? []).some((key) => /^(?:return|enter|esc)$/.test(key)))
      noteConfirmed(ctx, call, window);
    ctx.mayRename = undefined;
    if (asksForName(p.combo)) noteMayRename(ctx, app, window);
    noteCommand(ctx, window, isCommand(p.combo));
    // No other key settles where a text would go.
    if (p.text !== undefined) ctx.opening = ctx.saving = undefined;
    opens?.();
    saves?.();
  } catch (error) {
    // While Finder's field for a name is open the app names no focused window, and the driver then
    // cannot prove that the window is not minimized or hidden. Pi Bot sees the window and the field.
    const unproven =
      !!inline &&
      p.delivery !== "foreground" &&
      error instanceof ComputerError &&
      error.detail === "minimized_or_hidden_window" &&
      !maybeSent(error) &&
      !offscreenDetail(window);
    if (unproven || (inline && error instanceof ComputerError && error.code === "needs_foreground"))
      ctx.inlineEditorRefused = true;
    if (!maybeSent(error)) {
      calendarNote?.notSent();
      unsent();
    } else {
      if (p.combo) forgetWindows(ctx, window.pid);
      saves?.();
    }
    call.signal.throwIfAborted();
    wentIn?.(maybeSent(error) ? partCount(error) : undefined);
    if (unproven) throw notDelivered("needs_foreground", "inline_editor_has_keyboard");
    if (
      !(error instanceof ComputerError) ||
      !error.detail?.startsWith("no_focused_text_input") ||
      p.text === undefined
    )
      throw visibleRefusal(error, window);
    const snapshot = ctx.elements.get(windowKey(window));
    const focusTargets =
      snapshot?.secureScanIncomplete || snapshot?.grantKey !== call.grantKey
        ? []
        : [...(snapshot?.facts ?? [])]
            .filter(
              ([, fact]) =>
                !fact.secure &&
                fact.enabled !== false &&
                /textfield|textarea|searchfield|combobox|textbox|entry|edit|^text$/i.test(
                  fact.role,
                ),
            )
            .slice(0, 8)
            .map(([id]) => id);
    throw new ComputerError(
      error.code,
      "no_focused_text_input",
      error.diagnostic,
      undefined,
      {
        focusTargets,
      },
      error.disposition,
    );
  }
  // Behind another window nothing shows which field took the text, so the named one is asked.
  const own =
    !!place &&
    (TEXT_ROLE.test(place.facts.role) || !!place.facts.editor) &&
    p.text !== undefined &&
    !p.combo &&
    !onList &&
    !naming &&
    delivery === "background" &&
    seen !== true &&
    !place.facts.secure &&
    !looksUp(place.facts) &&
    place.facts.role !== "AXDateTimeArea";
  let shown: Awaited<ReturnType<typeof focusValue>>;
  const value = shortcut
    ? undefined
    : await timed(call, "readbackMs", async () => {
        if (own) return namedValue(ctx, call, window, place, p.text ?? "", was);
        shown = await focusValue(ctx, call, window);
        return shown?.value;
      });
  // In a field that was empty the text is all there is; among other text it can only be found.
  const alone = was === "" && !!place && !looksUp(place.facts);
  const arrived = own ? textIn(ctx.driver.platform, p.text ?? "", value, was, alone) : undefined;
  // The field may have made a tag or a recipient of it and emptied itself.
  if (arrived === "missing" && !value?.trim())
    throw new ComputerError("driver_error", "field_empty_again", undefined, undefined, undefined, {
      delivered: "yes",
      retry: "unsafe",
    });
  // Return or Tab after the text may have sent it, and a list or a date shows its own form.
  const beside =
    p.text !== undefined &&
    !!p.text.trim() &&
    !!old?.trim() &&
    // An empty field can show what belongs in it, and some apps give that as its text.
    old.trim() !== into?.label?.trim() &&
    !onList &&
    !naming &&
    !inline &&
    !nameBox &&
    !into?.secure &&
    !(into && (looksUp(into) || into.role === "AXDateTimeArea"));
  const movedOn = normalizedKeys(p.combo ?? []).some((key) => /^(?:return|enter|tab)$/.test(key));
  // The keyboard can be in another field than the named one, whose text says nothing here.
  const frame = into?.frame;
  let beheld = own ? value : shown && (!frame || nearFrame(shown.frame, frame)) ? value : undefined;
  // The driver saw the new text arrive; it says nothing about the old one.
  if (beside && !movedOn && !own && seen && beheld === undefined && place)
    beheld = await timed(call, "readbackMs", () =>
      namedValue(ctx, call, window, place, p.text ?? "", old),
    );
  const stays =
    beside && !movedOn && (!own || arrived === "in")
      ? keepsOld(p.text ?? "", beheld, old)
      : undefined;
  const chosen =
    selected || (!place && isSaveName(ctx, call, window, saving, into ?? { frame: shown?.frame }));
  // Confirmed is only what is true of the old text too.
  const oldIsRight = stays === undefined || stays !== chosen;
  const arrives = own
    ? arrived === "in"
    : value !== undefined && p.text !== undefined && (alone ? isValue : tookValue)(p.text, value);
  const took = arrives && oldIsRight;
  if (took) holds();
  if (value !== undefined && written && writes) noteValue(ctx, call, window, written, value);
  // A window shortcut (close, minimise, space) changes the window list under the next call.
  if (p.combo) forgetWindows(ctx, window.pid);
  const gone =
    p.text !== undefined &&
    !arrives &&
    !movedOn &&
    !naming &&
    !onList &&
    !(place && (looksUp(place.facts) || place.facts.role === "AXDateTimeArea"))
      ? arrived === "missing"
        ? { detail: "typed_text_missing: all of it" }
        : missingText(p.text, value, was)
      : undefined;
  if (gone)
    throw deliveryUnknown(
      "driver_error",
      p.combo ? `${gone.detail}, but the key of this step was sent` : gone.detail,
    );
  if (own && ctx.driver.platform === "linux" && stays === false && !chosen)
    throw deliveryUnknown("driver_error", "old_text_changed");
  const atEnd =
    !!caret &&
    !caret.inFront &&
    !!place &&
    !!on.held &&
    text !== undefined &&
    !p.combo &&
    (await timed(call, "readbackMs", () =>
      readBack(ctx, call, window, place).then(
        ({ value: now }) => now?.trimEnd() === `${on.held}${text}`.trimEnd(),
        () => false,
      ),
    ));
  const copied = await cut?.();
  const wentTo = command?.took();
  // Windows writes a background text behind what the field holds, whatever our last keys selected
  // there, and confirms it: the old text was meant to be gone. The Linux driver says it itself.
  const added =
    kept ||
    (stays === true && chosen) ||
    (ctx.driver.platform === "win32" &&
      stays === undefined &&
      p.text !== undefined &&
      delivery === "background" &&
      !knownEmpty &&
      (over || !ctx.selectedIn?.points) &&
      ctx.selectedIn?.window === windowKey(window) &&
      ctx.selectedIn.runId === call.scope.runId);
  const pressed = normalizedKeys(p.combo ?? []);
  // Copying leaves the selection as it is.
  if (!(pressed.length === 2 && pressed.includes("ctrl") && pressed.includes("c")))
    ctx.selectedIn =
      comboEffect(ctx.driver.platform, p.combo) === "select" ||
      (pressed.includes("shift") && isMovementChord(ctx.driver.platform, p.combo))
        ? {
            runId: call.scope.runId,
            window: windowKey(window),
            field: target && identityKey(target.facts),
            frame: (place?.facts ?? written)?.frame,
            at: on.from?.at,
          }
        : undefined;
  // Once per field: it is about what is done with the field in the end.
  let unchecked = beside && !movedOn && !added && stays === undefined && (seen || took);
  if (unchecked) {
    const { runId } = call.scope;
    if (ctx.oldUnchecked?.runId !== runId) ctx.oldUnchecked = { runId, fields: new Set() };
    const field = `${windowKey(window)} ${into ? identityKey(into) : ""}`;
    unchecked = !ctx.oldUnchecked.fields.has(field);
    ctx.oldUnchecked.fields.add(field);
  }
  return {
    ok: true,
    delivery,
    // The field holding the text speaks for the text, not for a key pressed after it.
    // A name is judged by itself: "beach.jpg.jpg" was confirmed because "beach.jpg" is in it.
    effect:
      !added &&
      oldIsRight &&
      (copied ?? (named === undefined ? seen || (took && !p.combo) : named && (seen || !p.combo)))
        ? "confirmed"
        : "unverified",
    ...(once.some((sent) => sent.kind === "once" && !sent.byReturn && !sent.byClick)
      ? { once: true }
      : {}),
    ...(once.some((sent) => sent.byReturn) ? { maySubmit: true } : {}),
    ...(toSheet && !target ? { toSheet: true } : {}),
    ...(added ? { oldTextMayStay: true } : {}),
    ...(stays === false && !chosen ? { oldText: "changed" as const } : {}),
    ...(unchecked ? { oldText: "unchecked" as const } : {}),
    ...(atEnd ? { addedAtEnd: true } : {}),
    ...(fileType ? { fileType } : {}),
    ...boxes,
    ...(wentTo ? { took: wentTo } : {}),
    ...(value !== undefined ? { focusValue: value } : {}),
  } satisfies R<"host.computer.keys">;
}
