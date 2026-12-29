import type { ComputerDelivery, ComputerPointerKind, ComputerUiAction } from "@pibot/protocol-base";
import type { SheetHost } from "./attached.ts";

export type Platform = "darwin" | "win32" | "linux";
export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Point, Size {}

export interface DisplayReadDiagnostic {
  reason:
    | "read"
    | "no_values"
    | "not_calculator"
    | "window_limit"
    | "window_missing"
    | "window_ambiguous"
    | "role_missing"
    | "children_invalid"
    | "identity_changed"
    | "attribute_unavailable"
    | "bridge_failed"
    | "time_limit"
    | "node_limit"
    | "depth_limit"
    | "worker_failed"
    | "worker_timeout"
    | "cancelled"
    | "invalid_reply"
    | "output_limit"
    | "already_present";
  visited: number;
  found: number;
  axStatus: number;
  added?: number;
  visible?: number;
  visibility?: "visible" | "secure_scan_incomplete" | "filtered_or_hidden" | "no_values";
}
export interface TreeTruncation {
  reason: "node_limit" | "depth_limit" | "driver";
  depthReached: number;
  remainingNodes: number | null;
}

export interface AppInfo {
  /** Bundle id (macOS), executable name (Windows) or app name (Linux). */
  id: string;
  name: string;
  pid: number;
  active: boolean;
}

export interface InstalledApp {
  /** Same identifier as AppInfo.id and app_blocklist.app_id; compare case-insensitively. */
  id: string;
  name: string;
  iconPath?: string;
  /** OS category when the platform has one (macOS LSApplicationCategoryType). */
  osCategory?: string;
}

export interface WindowInfo {
  /** Driver window id as a decimal string (CGWindowID / HWND / X11 id). */
  id: string;
  /** The app the window is reported for (grants, focus checks, foreground). */
  pid: number;
  /**
   * The process the OS says owns the window when that is not the app itself: a classic UWP app
   * draws inside an ApplicationFrameHost.exe window. Driver calls that address the
   * window natively must use this pid; everything above the driver uses `pid`.
   */
  hostPid?: number;
  title: string;
  /** Global logical points. */
  bounds: Rect;
  onScreen: boolean;
  minimized: boolean;
  onCurrentSpace: boolean;
  layer: number;
  /** Stacking order, higher is closer to the front; absent when the OS did not say. */
  z?: number;
}

/**
 * Windows an app is worked with in: the normal level and, on macOS, the one for modal panels (8). An
 * app shows its alerts there; taken for an overlay, a message was open that no read ever named.
 */
export const isWindowLayer = ({ layer }: Pick<WindowInfo, "layer">) => layer === 0 || layer === 8;

/** Element as the driver reports it, before Pi Bot's redaction and filtering. */
export interface RawElement {
  token?: string;
  index: number;
  parentIndex?: number;
  depth: number;
  role: string;
  label?: string;
  value?: string;
  valueDescription?: string;
  /** The driver could not read what this field holds: it is not known to be empty. */
  valueUnread?: true;
  enabled?: boolean;
  selected?: boolean;
  actions: string[];
  /** Global logical points. */
  frame?: Rect;
  /** Set when an OS-level check found a password field at this element's frame. */
  secure?: boolean;
}

export interface WindowCapture {
  /** Encoded image as the driver returned it (PNG or JPEG). */
  bytes: Uint8Array;
  mimeType: string;
  /** Pixel size of `bytes`. */
  pixels: Size;
  /** Window bounds at capture time, global logical points. */
  bounds: Rect;
}

/**
 * What the platform says a sent action did; `suspected_noop`: it saw signs that nothing happened;
 * `selected`: the item was selected and read back, and no click went out.
 */
export type UiEffect = "confirmed" | "unverified" | "suspected_noop" | "selected";

/** Lines in one coarse wheel notch. */
export const NOTCH_LINES = 5;

export interface PointerStep {
  kind: ComputerPointerKind;
  /** Global logical points. */
  at: Point;
  to?: Point;
  dx?: number;
  dy?: number;
  /** Turns the wheel in notches of `NOTCH_LINES`: a long way costs a fifth of the time (macOS). */
  coarse?: true;
  delivery: ComputerDelivery;
  /** The app itself found the target at that point, so another window above it is no obstacle. */
  covered?: true;
  inject?: InputInjection;
  /** Told what borrowing the foreground cost, when the driver borrowed it for this step. */
  borrowed?(cost: ForegroundBorrow): void;
  /** Told when the platform suspects that the click it sent did nothing. */
  suspectedNoop?(): void;
}

/**
 * For a shortcut or menu item in an app with several windows: it goes to the app's own main and key
 * window, so the driver makes sure that this is the window meant and sends nothing otherwise.
 */
export interface CommandCheck {
  among: WindowInfo[];
  /** The app's main window after the command, when it can be told. */
  after(main: WindowInfo | undefined): void;
}

/** An element as the tree gave it: its frame in global logical points, and the text it held. */
export interface MeantElement {
  frame: Rect;
  text?: string;
  /** This run selected what the text is to go over; it goes behind any other selection. */
  replace?: boolean;
}

export interface KeysStep {
  elementToken?: string;
  /** The target element's centre in global logical points, when the tree gave its frame. */
  at?: Point;
  /** What was read of the target element, so that no other one gets the text unnoticed. */
  meant?: MeantElement;
  /** The element is a button or the like: giving it the keyboard with a click would press it. */
  pressable?: boolean;
  /** In front only: the text is for the caret, which the element does not tell. Real keys only. */
  atCaret?: boolean;
  text?: string;
  combo?: string[];
  /** How many times to press the combo; 1 when absent. */
  repeat?: number;
  delivery: ComputerDelivery;
  /** In front only while this says yes, asked before each send; it replaces the check of the app. */
  inFront?(): Promise<boolean>;
  /** Called for each send whose driver says whether it saw an effect. */
  seen?(confirmed: boolean): void;
  /** Called when the driver says that the text did not replace what was selected in the field. */
  keptSelected?(): void;
  /** In front only: whether the person used mouse or keyboard while the driver was sending. */
  personCame?(): boolean;
  /**
   * Whether they did so between the text and now, the first key after it; false for any later key
   * and when nobody can say.
   */
  cameSinceText?(): Promise<boolean>;
  inject?: InputInjection;
  borrowed?(cost: ForegroundBorrow): void;
  command?: CommandCheck;
}

/**
 * One foreground step run on a borrowed foreground: the window was brought forward for the step
 * alone. `returnMs` is undefined when nothing was given back because the person took over (or the
 * target was already in front).
 */
export interface ForegroundBorrow {
  borrowMs: number;
  returnMs?: number;
  /** A sheet lay over the window, so the keys went there. */
  toSheet?: true;
}

/** Starts at native HID dispatch, and ends only when that native operation settles. */
export type InputInjection = <T>(run: () => Promise<T>) => Promise<T>;

/**
 * One foreground action for the native input guard; points are global logical points. See
 * NativeInputActionSchema (drivers/native-input.ts) for units and key names.
 */
export type NativeInputAction =
  | { type: "move"; x: number; y: number }
  | { type: "click"; x: number; y: number; button: "left" | "right"; count: 1 | 2 }
  | { type: "drag"; from: Point; to: Point }
  | { type: "scroll"; x: number; y: number; dx: number; dy: number }
  | {
      type: "key";
      key: string;
      modifiers: { shift?: boolean; control?: boolean; alt?: boolean; meta?: boolean };
    }
  | { type: "type"; text: string };

/**
 * Optional native foreground input with a physical-input listener (macOS, Windows, Linux X11). Its events carry a
 * tag the listener ignores, and any real mouse or keyboard input stops a running action within
 * milliseconds, where the HID idle poll only notices between steps. It is optional by design:
 * when it is absent, lacks Input Monitoring or cannot post events, the driver keeps its own
 * path, so every build and every permission state behaves as before.
 */
export interface NativeInputGuard {
  /** A hint from an already running capture, never a request for a new grant or a screenshot. */
  waitForSettle?(pid: number, windowId: number): Promise<boolean>;
  /** Whether it is loaded, listening and allowed to post events; starts it on first use. */
  ready(signal?: AbortSignal): Promise<boolean>;
  /**
   * Seconds since the last real input it observed, ignoring its own and Pi Bot's tagged events;
   * undefined when it is not running or has seen none since it started.
   */
  humanIdleSeconds(signal?: AbortSignal): Promise<number | undefined>;
  /**
   * Runs the actions in order. Each one is checked at injection time: pointer actions must land
   * on a window of `pid`, keyboard actions need `pid` frontmost and no password field focused.
   * Real user input stops the rest. Failures are ComputerErrors.
   */
  run(pid: number, actions: readonly NativeInputAction[], signal?: AbortSignal): Promise<void>;
  /**
   * Runs the actions on window `windowId` of `pid` without bringing it forward, moving the
   * pointer or touching the person's keyboard, through accessibility (macOS AX, Windows UI
   * Automation, Linux AT-SPI). Input elsewhere does not stop it; the target app coming to the
   * front, or a click into the window, does (`cancelled`). An action only the foreground can do
   * fails with `needs_foreground` before anything is sent. Check `supports("background")` first.
   * `meant`: text that would go to another element than this one is refused, nothing sent.
   */
  runBackground?(
    pid: number,
    windowId: number,
    actions: readonly NativeInputAction[],
    signal?: AbortSignal,
    meant?: MeantElement,
  ): Promise<void>;
  /**
   * Brings window `windowId` of `pid` forward, runs the actions as `run` does, then gives the
   * front app and the pointer back unless the person took over. Not under Wayland. Check
   * `supports("borrow")`.
   */
  runBorrowed?(
    pid: number,
    windowId: number,
    actions: readonly NativeInputAction[],
    signal?: AbortSignal,
  ): Promise<ForegroundBorrow>;
  /** What the loaded module offers; only meaningful once `ready()` answered true. */
  supports?(feature: "background" | "borrow" | "typeOn"): boolean;
  /**
   * macOS: the same password-field scan as ComputerDriver.secureFrames, walked natively (a
   * 100-node web page: ~25 ms instead of ~250 ms through the JXA helper). Undefined when the
   * module cannot answer; the driver then scans as before.
   */
  secureFrames?(
    pid: number,
    window: { title?: string; bounds?: Rect; id?: number } | undefined,
    signal?: AbortSignal,
  ): Promise<
    | {
        frames: Rect[];
        complete: boolean;
        timing?: { windowMs: number; attributesMs: number; queueMs: number };
      }
    | undefined
  >;
  /**
   * macOS: a model-ready JPEG of `region` (global logical points) from the module's live capture
   * of `pid`'s windows, taken after this call, so it shows the effect of every earlier step.
   * Only that window (with its menus and popovers) is in the frame: other apps, Pi Bot's
   * overlays and the app's other windows never are.
   * Undefined when the module cannot answer in time; the driver then captures through Cua.
   */
  captureImage?(
    request: { pid: number; windowId: number; region: Rect; maxEdge: number; maxBytes: number },
    signal?: AbortSignal,
  ): Promise<NativeCaptureImage | undefined>;
  /**
   * Runs `send`, in which another program (the driver, over an input connection of its own) sends
   * input for us, so that the listener does not take it for the person's: a key the driver had
   * sent stopped our typing seconds later as a takeover. Only input made by programs is left out,
   * and only until `send` settles; a real mouse or keyboard counts all the while. An engine that
   * cannot do this just runs `send`.
   *
   * `personCame` is called before this settles when the person used a real mouse or keyboard
   * during `send`. Not called when the engine cannot say. Never called on macOS, whose engine does
   * not tell a program's input from theirs.
   */
  duringOwnInput?<T>(send: () => Promise<T>, personCame?: () => void): Promise<T>;
  /**
   * Windows: a text that the driver begins (`start`) and the guard goes on with (`rest`, text
   * only) in window `windowId`. Real mouse or keyboard input since before the start stops it before
   * the next character, as does another window that comes to the front (one that it owns is no
   * other). The window is never brought forward for the rest. No other step of the guard runs in
   * between. False when this guard cannot do it; nothing was sent then.
   * `ran` is told how many actions surely ran in full, before a failure is thrown too.
   */
  typeOn?(
    pid: number,
    windowId: number,
    start: () => Promise<void>,
    rest: readonly NativeInputAction[],
    how?: { signal?: AbortSignal; inject?: InputInjection; ran?(count: number): void },
  ): Promise<boolean>;
  /** Stops listening; the next call starts it again. */
  release(): Promise<void>;
}

/** A window picture ready for the model (see ComputerDriver.captureWindowImage). */
export interface EncodedWindowShot {
  bytes: Uint8Array;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  /** The area shown, global logical points. */
  region: Rect;
}

/** The guard's live-capture answer (see NativeInputGuard.captureImage). */
export interface NativeCaptureImage {
  bytes: Uint8Array;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  /** The area shown, global logical points: the requested region clipped to its display. */
  region: Rect;
  /** Share of that area where the app showed something; low on another Space or minimised. */
  coverage: number;
  /** Every shown pixel had one colour (a blank surface). */
  uniform: boolean;
  /** Request to image, in the module's process. */
  ms: number;
}

export interface DriverFeatures {
  backgroundClick: boolean;
  backgroundDrag: boolean;
  backgroundKeys: boolean;
  /**
   * Whether the driver's tree marks password fields (macOS AXSecureTextField, AT-SPI password
   * text). Cua on Windows reports them as plain Edit, so an element target there is not
   * evidence and the OS focus check must prove the field is not a password field.
   */
  secureTree: boolean;
}

export interface SessionState {
  /** Seconds since the last HID input (may include the driver's own injections). */
  hidIdleSeconds: number;
  locked: boolean;
}

/**
 * One platform's driver. Coordinates are already global logical points; screenshot
 * pixel conversion, grants, blocklist and redaction live in the service above it.
 * Every method is bounded by the caller's signal and the driver's own per-call timeout.
 */
/** A dialog window as accessibility tells it. What its fields hold is not in it. */
export interface OwnDialog {
  /** Its window as the system names it; absent when it does not say. */
  windowId?: string;
  title: string;
  modal: boolean;
  bounds: Rect;
  texts: string[];
  buttons: string[];
  fields: number;
  parts: number;
  /** It holds a list, a page, a toolbar: a window to work in. */
  work: boolean;
  busy: boolean;
}

export interface PasteField {
  role: string;
  frame: Rect;
  value: string;
  /** What is selected in it, or where the cursor is. */
  start: number;
  length: number;
  /** Counts up with everything copied; says nothing about what it is. */
  clipboard: number;
}

export interface ComputerDriver {
  readonly platform: Platform;
  readonly features: DriverFeatures;
  /** Why the driver cannot run here, or undefined when usable. */
  unavailableReason(signal?: AbortSignal): Promise<string | undefined>;
  listApps(signal?: AbortSignal): Promise<AppInfo[]>;
  /** Read-only OS name alias lookup; identifies an installed app without launching it. */
  resolveAppName?(name: string, signal?: AbortSignal): Promise<string | undefined>;
  /** Installed (not only running) apps, read-only, at most `limit`. */
  installedApps(
    limit: number,
    signal?: AbortSignal,
  ): Promise<{ apps: InstalledApp[]; truncated: boolean }>;
  frontmostApp(signal?: AbortSignal): Promise<AppInfo | null>;
  /**
   * The program path behind an app ID, for launches where the ID alone cannot be opened
   * (Windows: exe-name IDs). Undefined when the driver does not know it.
   */
  launchPath?(appId: string, signal?: AbortSignal): Promise<string | undefined>;
  windows(pid: number, signal?: AbortSignal): Promise<WindowInfo[]>;
  /** On-screen windows of every app, back to front (for masking display screenshots). */
  onScreenWindows(signal?: AbortSignal): Promise<WindowInfo[]>;
  waitForSettle?(window: WindowInfo): Promise<boolean>;
  captureWindow(window: WindowInfo, signal?: AbortSignal): Promise<WindowCapture>;
  /**
   * A model-ready JPEG of `region` (global logical points, inside the window) from a live
   * capture, already fitted to `maxEdge` and `maxBytes`; undefined whenever it cannot vouch for
   * the picture (no live capture, the window not fully shown, a blank surface). The caller then
   * uses captureWindow.
   */
  captureWindowImage?(
    window: WindowInfo,
    want: { region: Rect; maxEdge: number; maxBytes: number },
    signal?: AbortSignal,
  ): Promise<EncodedWindowShot | undefined>;
  /** Primary-display native capture; service masking and grants still apply. */
  captureDisplay?(index: number, signal?: AbortSignal): Promise<WindowCapture>;
  readTree(
    window: WindowInfo,
    options: {
      maxNodes: number;
      maxDepth: number;
      /** Answer at once when accessibility does not know the window: no wait for one just opening. */
      noWait?: boolean;
      onDisplayRead?(value: DisplayReadDiagnostic): void;
    },
    signal?: AbortSignal,
  ): Promise<{
    elements: RawElement[];
    truncated: boolean;
    truncation?: TreeTruncation;
    /**
     * Set although `truncated` is: the driver cannot vouch for its reads, but nothing cut this one
     * short. `texts` are the rows it only displays, which `elements` leaves out.
     */
    whole?: { texts: { text: string; parentIndex?: number }[] };
    /** The window shows a progress bar or a spinner. */
    busy?: boolean;
    /** Where the file this window shows is kept, without the person's account name. */
    document?: string;
    /** Supplemental display values must not be erased or trusted using cached password geometry. */
    requireFreshSecureScan?: boolean;
    displayRead?: DisplayReadDiagnostic;
    /** Internal provenance for counting only supplemental values after security/filtering. */
    displayElementIndexes?: number[];
  }>;
  uiAction(
    window: WindowInfo,
    elementToken: string,
    action: ComputerUiAction,
    value: string | undefined,
    signal?: AbortSignal,
  ): Promise<UiEffect>;
  /**
   * Selects exactly these rows of one list, the first and all others, without the pointer or the
   * foreground. Undefined, with nothing sent, when this driver cannot select several at once.
   */
  selectRows?(
    window: WindowInfo,
    elementTokens: [string, ...string[]],
    signal?: AbortSignal,
  ): Promise<UiEffect | undefined>;
  /**
   * Has the app itself bring an element into view, without the wheel, the pointer or the
   * foreground. `still`: it moved and came to rest, by the driver's word. Undefined, with nothing
   * sent, when the driver or the element cannot do it.
   */
  scrollToElement?(
    window: WindowInfo,
    elementToken: string,
    signal?: AbortSignal,
  ): Promise<{ still: boolean } | undefined>;
  /**
   * Presses an item of the app's menu bar by its titles (["Edit", "Delete"]). `window` is
   * the app window whose menu bar is meant; foreground = brings it to the front first (the user
   * agreed). Throws `unsupported` where the platform has no verified route.
   */
  invokeMenu(
    window: WindowInfo,
    path: string[],
    delivery: ComputerDelivery,
    signal?: AbortSignal,
    command?: CommandCheck,
  ): Promise<{ effect: "confirmed" | "unverified"; delivery: "background" | "foreground" }>;
  /**
   * The very window that is in front, where the system's app list does not say which app is
   * (Linux). Undefined when none is or it cannot be told. `named`: the window manager says so;
   * otherwise it is only the topmost one.
   */
  frontWindow?(
    signal?: AbortSignal,
  ): Promise<{ windowId: string; pid: number; named: boolean } | undefined>;
  /**
   * Activates the app without choosing a window, so the system shows the one used last and goes to
   * its desktop (macOS).
   */
  activateApp?(pid: number, signal: AbortSignal): Promise<void>;
  /** User-confirmed activation of an existing, grant-checked window only. */
  bringToFront?(window: WindowInfo, signal: AbortSignal): Promise<void>;
  /**
   * Whether a foreground pointer or keys step on this window brings it forward by itself and
   * gives the foreground back afterwards, so bringing it to the front beforehand can be skipped.
   */
  borrowsForeground?(window: WindowInfo, signal?: AbortSignal): Promise<boolean>;
  /**
   * Whether the window is on screen now (current Space, not minimized or hidden). Read live: a
   * window's facts from the step that acted on it go stale when the person changes Space.
   */
  windowOnScreen?(window: WindowInfo, signal?: AbortSignal): Promise<boolean>;
  pointer(
    window: WindowInfo,
    step: PointerStep,
    signal?: AbortSignal,
  ): Promise<"background" | "foreground">;
  keys(
    window: WindowInfo,
    step: KeysStep,
    signal?: AbortSignal,
  ): Promise<"background" | "foreground">;
  /**
   * Whether the app's focused element (or the element at `at`) is a password field.
   * "unknown" when the platform cannot tell; callers refuse free-form keys then.
   * "occluded" when `at` landed in another window (the target is covered), so the caller can
   * say why instead of a generic unknown.
   * `windowId` lets a platform that can see it reject focus sitting in another window of the
   * same app; platforms that cannot tell ignore it.
   */
  secureFocus(
    pid: number,
    at?: Point,
    signal?: AbortSignal,
    windowId?: string,
  ): Promise<boolean | "unknown" | "occluded">;
  /**
   * The same question about one element of `window`, asked by the element itself — its own
   * accessibility element and its own control handle — instead of the point under it. A covered
   * window answers a point query with "occluded", which used to make background input into it
   * impossible; identifying the element by the frame the tree reported keeps that working
   * without trusting whatever covers it. "unknown" when the platform cannot identify
   * the element; callers refuse then.
   */
  secureElement?(
    window: WindowInfo,
    frame: Rect,
    signal?: AbortSignal,
  ): Promise<boolean | "unknown">;
  /**
   * Select one item of `window` through the platform's own selection interface, without moving
   * the real pointer (Cua's Windows "pick" click moved it onto the row and back, which
   * the user sees). "unsupported" when the element there is not a selectable item; callers then
   * refuse instead of clicking, because a silent cursor move is what this exists to prevent.
   * "selected_foreground" means the row was selected but the selection brought the app to the
   * front: the caller reports that instead of claiming an invisible background step.
   * "selected_unverified" means selection was sent but readback differs from the target; this
   * must be reported as an executed, unverified step rather than a before-delivery refusal.
   * Absent platforms select with a click.
   */
  selectElement?(
    window: WindowInfo,
    frame: Rect,
    signal?: AbortSignal,
  ): Promise<
    "selected" | "selected_foreground" | "selected_unverified" | "unsupported" | "unknown"
  >;
  /**
   * Scrolls the element at that rect into view through accessibility, without the pointer or the
   * foreground. Given by a platform whose background press is a click at the element's place on
   * screen: outside the visible part of a page such a click is lost, and reported as sent. False
   * when no element there can be scrolled to.
   */
  revealElement?(window: WindowInfo, frame: Rect, signal?: AbortSignal): Promise<boolean>;
  /** Whether the app has a list of one column without a header at that point, such as a sidebar. */
  sourceListAt?(window: WindowInfo, at: Point, signal?: AbortSignal): Promise<boolean>;
  /** The app's windows that the system calls a dialog or modal, listed among its windows or not. */
  /** The app's windows with a panel hanging on them, and where those panels are. */
  sheetHosts?(pid: number, signal?: AbortSignal): Promise<SheetHost[]>;
  /** The window that takes a click at that point; the bot's own floating marks are looked through. */
  windowUnder?(at: Point, signal?: AbortSignal): Promise<{ pid: number; windowId: string } | null>;
  ownDialogs?(pid: number, signal?: AbortSignal): Promise<OwnDialog[]>;
  /**
   * Lets an app behind another one take keys in this window, before a list is opened in it. Sends
   * no key. Best effort: without it the first key can close the list.
   */
  readyForList?(window: WindowInfo, signal?: AbortSignal): Promise<void>;
  /** Whether the system's AutoFill panel is open over the window; nothing in it is read. */
  autofillPanel?(window: WindowInfo, signal?: AbortSignal): Promise<boolean>;
  /**
   * The web page's text field at that point with the buttons inside it, without its text; null when
   * there is none. `focus` gives it the keyboard first.
   */
  fieldAt?(
    window: WindowInfo,
    at: Point,
    focus: boolean,
    signal?: AbortSignal,
  ): Promise<{
    frame: Rect;
    focused: boolean;
    buttons: { label: string; frame: Rect }[];
  } | null>;
  /**
   * The one file selected in each tab of a file manager's window: the name it shows, which can
   * leave out the file type, and the real one. Empty when the system does not say.
   */
  selectedFiles?(
    window: WindowInfo,
    signal?: AbortSignal,
  ): Promise<{ shown: string; name: string }[]>;
  /**
   * The text field at that rect, read from the control itself: `value` is "" when it is empty,
   * where a tree read has no value at all. With `write` the text goes in only while the field
   * still holds `was` ("changed" otherwise, and nothing was written); `token` names its element.
   * Undefined when the control cannot be read this way.
   */
  textField?(
    window: WindowInfo,
    frame: Rect,
    write?: { was: string; value: string; token?: string },
    signal?: AbortSignal,
  ): Promise<
    { status: "read" | "written" | "changed" | "secure" | "read_only"; value: string } | undefined
  >;
  /** OS focus facts only, never field text; absent platforms cannot waive an incomplete scan. */
  focusedInput?(
    pid: number,
    signal?: AbortSignal,
  ): Promise<{
    role: string;
    subrole: string;
    frame: Rect;
    secure: boolean;
    /** A file name being edited in Finder: a field in a small window of its own. */
    inlineEditor?: boolean;
    /** That file name and the part of it that is selected. */
    editing?: { name: string; selected: string };
    /** A list, table, outline or browser of the app itself, proven not to be part of a web page. */
    nativeList?: boolean;
  } | null>;
  /** Kinds of data on the clipboard, from its type names; the contents are never read. */
  clipboardKinds?(
    signal?: AbortSignal,
  ): Promise<{ files: boolean; text: boolean; finder: boolean } | null>;
  /**
   * Whether the clipboard holds anything, and how often it was written to where the system counts
   * that (macOS); its contents are never read.
   */
  clipboardLook?(signal?: AbortSignal): Promise<{ empty: boolean; count?: number } | null>;
  /**
   * The app's own text field with the keyboard and the clipboard's change count, to tell whether
   * anything changed before a paste is sent again. Null in web content, for a password field, and
   * when anything about the field cannot be read whole.
   */
  pasteField?(window: WindowInfo, signal?: AbortSignal): Promise<PasteField | null>;
  /**
   * Fresh OS receiver and bounded value; password values must never be read. `at` is a point in the
   * field that should have the focus: where the system names no receiver for an app behind another
   * (macOS, web pages), the field there is given if it says itself that it has the focus.
   */
  focusedValue?(
    window: WindowInfo,
    signal?: AbortSignal,
    at?: Point,
  ): Promise<{
    role: string;
    subrole: string;
    frame: Rect;
    secure: boolean;
    /** The file name being edited in Finder, as `focusedInput` gives it. */
    editing?: { name: string; selected: string };
    value?: string;
  } | null>;
  /**
   * Frames of the app's password fields, for drivers whose tree hides the field type (Cua on
   * macOS reports Chromium password inputs as AXTextField). complete=false: budget ran out.
   * `window` limits the walk to that window when the OS can match it;
   * it is matched by title first and only then by frame, because the window server reports a
   * background app's window as Stage Manager's side-strip thumbnail on macOS.
   */
  secureFrames?(
    pid: number,
    window: { title?: string; bounds?: Rect; id?: string } | undefined,
    signal?: AbortSignal,
  ): Promise<{
    frames: Rect[];
    complete: boolean;
    timing?: { windowMs: number; attributesMs: number; queueMs: number };
  }>;
  session(signal?: AbortSignal): Promise<SessionState>;
  /** Waits for native calls, including calls whose caller already cancelled. */
  drain?(): Promise<void>;
  /** Releases resident helpers (worker processes, native sessions); the driver can be reused. */
  release(): Promise<void>;
}
