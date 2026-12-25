import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  type ComputerFailure,
  type HostComputerApp,
  windowVisibilityReason,
} from "@pibot/protocol-base";
import type { CaretNote } from "../actions/caret-note.ts";
import type { ClickLog } from "../actions/click-retry.ts";
import type { FieldRecord } from "../actions/field-ledger.ts";
import type { Filled } from "../actions/form-check.ts";
import type { createFrameRegistry } from "../actions/frames.ts";
import type { ImageCodec, RawImage } from "../actions/image.ts";
import type { ListNames } from "../actions/name-box.ts";
import type { OnceLog } from "../actions/once-guard.ts";
import type { OpenList } from "../actions/open-list.ts";
import type { Saving } from "../actions/save-name.ts";
import type { ScrollLog, ViewPart } from "../actions/scroll-parts.ts";
import type { ElementFacts } from "../actions/tree.ts";
import type { createActivityTracker } from "../guard/activity.ts";
import { isAlwaysBlocked, isBlockedWindow } from "../guard/blocklist.ts";
import { type GrantRegistry, type GrantScope, grantCovers } from "../guard/grants.ts";
import { resolveAppName } from "./app-names.ts";
import { attachedTo, over } from "./attached.ts";
import { ComputerError, notDelivered } from "./errors.ts";
import type { AppInfo, ComputerDriver, PasteField, Rect, WindowInfo } from "./types.ts";
import { isWindowLayer } from "./types.ts";
import { offscreenDetail } from "./window-visibility.ts";

/** A text input a complete password-field scan covered, by identity and place. */
export interface CertifiedInput {
  key: string;
  frame: Rect;
}

/** Whole-display capture from the host (Electron desktopCapturer + screen). */
export interface DisplayCapture {
  /** `index` follows the host's display order, 0 = main display. */
  capture(index: number, signal?: AbortSignal): Promise<{ image: RawImage; bounds: Rect }>;
  /** Index of the display showing most of `rect` (global points), if any. */
  displayFor?(rect: Rect): number | undefined;
  /**
   * Runs a display capture, window lists included, with the host's own overlay off the screen.
   * A capture of one window holds that window alone and needs none of this.
   */
  unobstructed?<T>(fn: () => Promise<T>): Promise<T>;
}

/** The OS's own answer to "may this process record the screen" (macOS TCC preflight). */
export type ScreenAccess = "granted" | "denied" | "unknown";

/** The window a run acts on and the point it acts at, in global logical points. */
export interface ComputerActedTarget {
  window: Rect;
  /** The driver's window id (macOS CGWindowID, Windows HWND): the overlay stacks just above it. */
  windowId?: string;
  /** The window is out of sight (minimized, another Space, hidden): no overlay for it. */
  hidden?: boolean;
  at?: { x: number; y: number };
  kind: "click" | "type" | "scroll";
  /** The step is still being checked: the cursor sets out for the point, nothing marks a press. */
  aim?: true;
  /** A click at a point waits for the cursor, so the cursor hurries; other steps wait for nothing. */
  brisk?: true;
  /** Where the cursor waits while no step has had a place in this window yet. */
  rest?: { x: number; y: number };
  /**
   * Re-reads whether the window is on screen. `hidden` is the step's snapshot; the person can
   * change Space between steps, and the overlay cannot follow its window to another Space.
   */
  visible?(): Promise<boolean>;
}

/** The most a click at a point waits for the shown cursor to arrive. */
const ARRIVE_MS = 100;

/**
 * Sends the shown cursor to a step's place; the mark of the step itself follows in `noteDone`.
 * Decoration only: an overlay failure must never fail the action. Returns how long the shown
 * cursor still travels, at most `ARRIVE_MS`; 0 when there is none to see.
 */
export function noteActed(ctx: ServiceContext, call: Call, target: ComputerActedTarget): number {
  if (!target.aim) call.marks = target;
  try {
    const left = ctx.acted?.(call.scope.runId, { ...target, aim: true });
    return typeof left === "number" && left > 0 ? Math.min(ARRIVE_MS, left) : 0;
  } catch {
    // The overlay is cosmetic; the action itself goes ahead regardless.
    return 0;
  }
}

/** The call went through: only now does the overlay show a press or typing at its place. */
export function noteDone(ctx: ServiceContext, call: Call) {
  if (!call.marks) return;
  try {
    ctx.acted?.(call.scope.runId, call.marks);
  } catch {
    // Cosmetic, as above.
  }
}

/** Lets the shown cursor arrive before the input that belongs to it. */
export async function arrive(call: Call, ms: number) {
  if (ms > 0) await delay(ms, undefined, { signal: call.signal });
}

export interface LastProcess {
  pid: number;
  several: boolean;
  named?: { name: string; id: string } | undefined;
}

export interface ServiceContext {
  driver: ComputerDriver;
  grants: GrantRegistry;
  codec: ImageCodec;
  displays?: DisplayCapture;
  /** Screen Recording as the host sees it; absent where no such permission exists. */
  screenAccess?(): ScreenAccess;
  /** User-editable blocklist (chat apps, mail); the never-list is built in. */
  blocked(app: { id: string; name: string }): boolean;
  frames: ReturnType<typeof createFrameRegistry>;
  /** When the last step that can change a window ended; an earlier read is no picture's. */
  steppedAt?: number;
  activity: ReturnType<typeof createActivityTracker>;
  /**
   * The process each run last looked at or worked in, whether the app had several then, and the
   * window that answered to the name in the call.
   */
  processes?: Map<string, LastProcess>;
  /** Where a run is about to act, for the host's "Bot at work" overlay; ms its cursor still travels. */
  acted?(runId: string, target: ComputerActedTarget): number | undefined;
  /** Element facts per window from the last tree read; Cua tokens die with the next read. */
  elements: Map<string, WindowFacts>;
  /**
   * What the ids of a conversation's earlier messages stood for, per conversation and window
   * (`earlier-ids.ts`). Never tokens to act with: only descriptions to find an element by again.
   */
  earlier?: Map<string, EarlierIds>;
  /** Whose value each text field holds, per conversation (see `field-guard.ts`); never on disk. */
  fields?: Map<
    string,
    {
      runId: string;
      fields: Map<string, FieldRecord>;
      acted: Set<string>;
      /** What each list on macOS said while no text field was open in it (`name-box.ts`). */
      lists?: Map<string, ListNames>;
      /** Text on its way into one field, which held `was` before (`noteTyping`). */
      typing?: { key: string; was: string; text: string; at: number; count: number };
      /** What the bot filled in since the last form went out (`form-check.ts`). */
      filled: Filled[];
    }
  >;
  /** Clicks per run, for the one foreground click after a background one (`click-retry.ts`). */
  clicks?: Map<string, ClickLog>;
  /** The last step, if it may have opened a date field's calendar (`web-date.ts`). */
  calendarIn?: CalendarNote | undefined;
  /** How often a run pressed the same arrow key on the same control in a row (`input.ts`). */
  arrows?: Map<string, { on: string; presses: number; told: boolean }>;
  /** The last paste that was refused before it was sent, and where to (`paste-retry.ts`). */
  refusedPaste?: { grantKey: string; window: string; field: PasteField } | undefined;
  /** This driver refused background keys while Finder edited a file name (`input.ts`). */
  inlineEditorRefused?: boolean;
  /** The last step, if it was a menu command or a shortcut with a modifier (`list-focus.ts`). */
  commandSent?: { window: string; at: number } | undefined;
  /** The last step in Finder that may have opened its field for a file name (`rename-field.ts`). */
  mayRename?: { window: string; at: number };
  /** The entry of a list a run selected last, by its name: the only one it may rename by a value. */
  chosenEntry?: { runId: string; window: string; name: string } | undefined;
  /** The window whose last text was refused, and the fields that text was not for (`refused-text.ts`). */
  refusedText?:
    | {
        window: string;
        notFor?: Rect[] | "unknown" | undefined;
        /** It was for an element that takes none: a key that names its element is no part of it. */
        noField?: boolean | undefined;
      }
    | undefined;
  /** What a run last did in fields of pages on Linux, by run and field (`caret-note.ts`). */
  carets?: Map<string, CaretNote>;
  /**
   * The window where this run last selected something (`input.ts`): the field its keys went to, or
   * the points of a drag or double click, and when that step began.
   */
  selectedIn?:
    | {
        runId: string;
        window: string;
        field?: string | undefined;
        frame?: Rect | undefined;
        points?: readonly { x: number; y: number }[];
        at?: number | undefined;
      }
    | undefined;
  /** The text field this run used last, while nothing else happened since (`last-field.ts`). */
  lastField?:
    | {
        runId: string;
        window: string;
        elementId: string;
        /** When the step that used it began. */
        at: number;
        /** The app's windows as listed then. */
        windows?: Promise<WindowInfo[]> | undefined;
      }
    | undefined;
  /** A command that opens a text field went out last, what had the keyboard and which fields there were. */
  opening?: {
    fields: Rect[] | "unknown";
    pid: number;
    at: number;
    before: Awaited<ReturnType<NonNullable<ComputerDriver["focusedInput"]>>> | "unknown";
  };
  /** The last step of a run that asked to save, and which fields there were before (`save-name.ts`). */
  saving?: Saving | undefined;
  /** The fields whose old text a run was told once that nobody checked (`input.ts`). */
  oldUnchecked?: { runId: string; fields: Set<string> } | undefined;
  /** Presses that buy, send or submit, per conversation, so that each goes out once (`once-guard.ts`). */
  once?: Map<string, OnceLog>;
  /** Windows without a page that a normal read cut short: read wider from the start (`tree-read.ts`). */
  wide?: Set<string>;
  /** Short-lived app list: one tool call resolves its app more than once (382 ms on Windows). */
  apps?: { at: number; list: Promise<AppInfo[]> };
  /** Short-lived window list per app pid, for the same reason (574 ms on Windows). */
  windows?: Map<number, { at: number; list: Promise<WindowInfo[]> }>;
  /**
   * Per run and app: the windows that were showing when the run first looked, and how often
   * each newer one was read and found to be no alert (`app-dialogs.ts`).
   */
  firstWindows?: Map<
    string,
    {
      ids: Set<string>;
      newer: Map<string, number>;
      /** Newer windows that could not be read once, after the wait for one just opening. */
      silent?: Set<string>;
    }
  >;
  /** Per run and app: the windows it acted in and read last (`command-window.ts`). */
  lastIn?: Map<string, unknown>;
  /** How often a window that lies over another was found to be no panel of it. */
  noPanels?: Map<string, number>;
  /** The list each run opened from a popup button and that may still be open (`open-list.ts`). */
  openLists?: Map<string, OpenList>;
  /** Per window and conversation: the wheel step whose effect is still to be read (`scroll-parts.ts`). */
  scrolls?: ScrollLog;
  /** OS aliases only, never grants or cached running processes. */
  appNames?: Map<string, string>;
  now?: () => number;
  secureScans?: Map<
    string,
    {
      at: number;
      grantKey: string;
      frames: Rect[];
      complete: boolean;
      /** The text inputs this scan covered, by identity and place (see `CertifiedInput`). */
      certified?: CertifiedInput[];
    }
  >;
  /**
   * The newest complete password-field scan per window, kept past the cache's TTL: a window's
   * password fields do not disappear on a timer, and losing the geometry would both unmark them
   * in the tree and refuse every input to a plain text field next to them.
   */
  secureKnown?: Map<
    string,
    { grantKey: string; frames: Rect[]; at: number; certified: CertifiedInput[] }
  >;
}

export interface EarlierIds {
  ids: Map<string, ElementFacts>;
  limits?: { maxNodes: number; maxDepth: number };
}

export interface WindowFacts {
  facts: Map<string, ElementFacts>;
  /** Where everything was in that read, for what a wheel step then moves. */
  view?: ViewPart[];
  /**
   * The tokens handed to the model by `ui_tree`, newest last, with the identity fields
   * (`chain`, `ordinal`, `siblings`) filled in so they stand on their own. Element actions read
   * the tree before acting, so a token has to stay usable across an unbounded number of
   * those reads; keeping a ledger of what was issued beats keeping the last N snapshots, whose
   * window the model's own read fell out of after nine actions.
   */
  issued?: Map<string, ElementFacts>;
  /** The limits of that read, so the pre-action verification reads as much of the tree again. */
  limits?: { maxNodes: number; maxDepth: number };
  /** When that read began and ended; not said of one that was filtered. */
  at?: number;
  ended?: number;
  /** The conversations `issued` was handed to. */
  issuedTo?: Set<string>;
  /** Recovery hints must come from a read under the same grant. */
  grantKey?: string;
  /**
   * At least one text element of that read could not be certified as "not a password field"
   *Input into it needs a fresh OS focus confirmation. Element-targeted input checks
   * the element's own `secureUnverified` instead(its identity survives re-reads, the window-wide
   * flag does not) — see `confirmUnscannedInput`.
   */
  secureScanIncomplete: boolean;
}

/**
 * A running app list only changes when an app starts or quits, and reading it costs 382 ms on
 * Windows. A cached list that misses the app the model means is
 * not a wrong answer: `resolveApp` asks again without the cache when nothing matched.
 */
const APPS_TTL_MS = 30_000;
const OPEN_POLL_MS = 200;
/**
 * Window lists are reused only for a moment: Cua enumerates an app's windows per call (574 ms on
 * Windows) and one tool call resolves the target window several times. Everything that can
 * change the window set or its geometry forgets the entry (open, pointer, window shortcuts,
 * menus), and a list that no longer names the window is read again (resolveWindow), so this
 * expiry is a backstop rather than the mechanism.
 */
const WINDOWS_TTL_MS = 5000;

/** `fresh`: skip the cache (an app the cached list does not have may have just started). */
export function runningApps(
  ctx: ServiceContext,
  signal: AbortSignal,
  fresh = false,
): Promise<AppInfo[]> {
  const t = Date.now();
  if (fresh || !ctx.apps || t - ctx.apps.at > APPS_TTL_MS) {
    const list = ctx.driver.listApps(signal);
    ctx.apps = { at: t, list };
    // A failed read must not be served from the cache to the next caller.
    list.catch(() => {
      if (ctx.apps?.list === list) ctx.apps = undefined;
    });
  }
  return ctx.apps.list;
}

/** An app list read before `open` cannot show the app it started. */
export function forgetRunningApps(ctx: ServiceContext) {
  ctx.apps = undefined;
}

/** Drops the cached window list of one app, or of every app when no pid is given. */
export function forgetWindows(ctx: ServiceContext, pid?: number) {
  if (pid === undefined) ctx.windows?.clear();
  else ctx.windows?.delete(pid);
}

/**
 * An app's windows, from a list read moments ago when there is one. The same call resolves the
 * same window more than once (app check, window, batch pin), and on Windows every enumeration of
 * Cua's window list costs 574 ms of a call whose action takes 11 ms.
 */
export function windowsOf(
  ctx: ServiceContext,
  signal: AbortSignal,
  pid: number,
  fresh = false,
): Promise<WindowInfo[]> {
  ctx.windows ??= new Map();
  const now = (ctx.now ?? Date.now)();
  const cached = ctx.windows.get(pid);
  if (!fresh && cached && now - cached.at >= 0 && now - cached.at < WINDOWS_TTL_MS) {
    // The read ran under another call's signal; this caller's cancellation must still win.
    return cached.list.then((list) => {
      if (signal.aborted) throw new ComputerError("cancelled", "resolve_window");
      return list;
    });
  }
  const list = ctx.driver.windows(pid, signal);
  ctx.windows.set(pid, { at: now, list });
  // A failed read must not be served from the cache to the next caller.
  list.catch(() => {
    if (ctx.windows?.get(pid)?.list === list) ctx.windows.delete(pid);
  });
  while (ctx.windows.size > 16) ctx.windows.delete(ctx.windows.keys().next().value as number);
  return list;
}

/** Which window a step may have opened a calendar in, when, and whether it was aimed at one. */
export interface CalendarNote {
  window: string;
  run?: string | undefined;
  at: number;
  sure: boolean;
}

export interface Call {
  /** The step before may have opened a calendar: explains an empty read of this one. */
  calendar?: CalendarNote | undefined;
  /** What the text field this call writes into held just before. */
  was?: { field: string; value: string } | undefined;
  displayRead?: import("./types.ts").DisplayReadDiagnostic;
  scope: GrantScope;
  /** Stable per grant without keeping the token. */
  grantKey: string;
  signal: AbortSignal;
  /** The step this call carries out; the overlay marks its place once it went through. */
  marks?: ComputerActedTarget;
  /** This call has started to act: its own later reads see its effect, not the person's. */
  acting?: boolean;
  /** The window its last step acted in. */
  actedIn?: string;
  /** Which process of an app with several this call is for (`app-process.ts`). */
  pid?: number | undefined;
  /** The app as the call named it. */
  app?: string;
  /** The call names a window by the title it had when this run last named it; this is its id. */
  renamed?: { name: string; id: string } | undefined;
  /**
   * Where one call's time went, for the audit line. Tree fields add up over every tree read in the
   * call (an action reads the tree again before acting; a batch reads it per item); `reads` counts
   * them. The action fields cover the rest of an input call: finding the window, the OS focus
   * check, handing input to the driver, and reading the field back. A step run on a borrowed
   * foreground adds what bringing the window forward and giving the foreground back cost.
   */
  treeTiming?: Partial<
    Record<
      | "readMs"
      | "secureMs"
      | "mapMs"
      | "serializeMs"
      | "secureWindowMs"
      | "secureAttributesMs"
      | "secureQueueMs"
      | "reads"
      | "windowMs"
      | "focusMs"
      | "injectMs"
      | "wheelMs"
      | "readbackMs"
      | "borrowMs"
      | "returnMs",
      number
    >
  >;
}

export const grantKeyOf = (token: string) =>
  createHash("sha256").update(token).digest("base64url").slice(0, 22);

export function isBlocked(ctx: ServiceContext, app: { id: string; name: string }) {
  return isAlwaysBlocked(app) || ctx.blocked(app);
}

export function describeApp(ctx: ServiceContext, app: AppInfo): HostComputerApp {
  return {
    id: app.id.slice(0, 512),
    name: (app.name || app.id).slice(0, 200),
    pid: app.pid,
    active: app.active,
    blocked: isBlocked(ctx, app),
  };
}

const same = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

function assertAppActive(signal: AbortSignal) {
  if (signal.aborted) throw new ComputerError("cancelled", "app_resolution");
}

/** The running app with this ID, else by name (preferring the granted one among same-named). */
async function findApp(
  ctx: ServiceContext,
  apps: AppInfo[],
  call: Call,
  app: string,
): Promise<AppInfo | undefined> {
  // A name may be shared (on purpose, by a lookalike); among same-named apps prefer the granted one,
  // and the grant check in resolveApp still decides by ID.
  const named = apps.filter((a) => same(a.name, app));
  const direct =
    apps.find((a) => same(a.id, app)) ?? named.find((a) => grantCovers(call.scope, a)) ?? named[0];
  if (direct || !ctx.driver.resolveAppName) return direct;
  const cached = ctx.appNames?.has(app.toLowerCase());
  const id = await resolveAppName(ctx, app, call.signal);
  const found = id ? apps.find((a) => same(a.id, id)) : undefined;
  // An installed replacement may have a new bundle ID; an alias never substitutes for a grant.
  if (!found && cached) {
    const currentId = await resolveAppName(ctx, app, call.signal, true);
    return currentId ? apps.find((a) => same(a.id, currentId)) : undefined;
  }
  return found;
}

// A minimized window can report a parked, title-bar-sized rectangle (Windows) and is still the
// window the user means: it must stay pickable so it can be brought forward. Untitled minimized
// rows stay out, like other helper windows without a size.
export const isUsableWindow = (w: WindowInfo) => usable(w);
const usable = (w: WindowInfo) =>
  isWindowLayer(w) &&
  ((w.minimized && w.title !== "") || (w.bounds.width > 1 && w.bounds.height > 1));

// A window that exists for the window server but not yet for Accessibility (just created), or
// an app still launching: both settle within a second or two.
const SETTLING = /ax_window_unresolved|app_launching/;

/**
 * After `open`: waits (bounded) until the app is in the running list with a usable window whose
 * accessibility tree answers (`readable`, a one-element read), so an immediate ui_tree /
 * screenshot finds it. Never fails the open: a slow or windowless app, a window on another
 * Space, or a localized name we cannot match just ends the wait. Returns whether it got there.
 */
export async function waitUntilVisible(
  ctx: ServiceContext,
  call: Call,
  app: string,
  budgetMs: number,
  readable: (app: AppInfo, window: WindowInfo, signal: AbortSignal) => Promise<unknown>,
): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const left = deadline - Date.now();
    const signal = AbortSignal.any([call.signal, AbortSignal.timeout(Math.max(1, left))]);
    try {
      const found = await findApp(
        ctx,
        await runningApps(ctx, signal, true),
        { ...call, signal },
        app,
      );
      if (found && isBlocked(ctx, found)) return false;
      if (found && !grantCovers(call.scope, found)) return false;
      const windows = found ? (await ctx.driver.windows(found.pid, signal)).filter(usable) : [];
      if (found && windows.length) {
        await readable(found, await resolveWindow(ctx, call, found, undefined), signal);
        return true;
      }
    } catch (error) {
      if (call.signal.aborted) throw new ComputerError("cancelled", "open_wait");
      if (!(error instanceof ComputerError)) throw error;
      // Only a window that is still being set up is worth waiting for.
      if (error.code === "needs_foreground" && !SETTLING.test(error.detail ?? "")) return false;
      if (error.code === "app_blocked" || error.code === "permission_missing") return false;
    }
    if (deadline - Date.now() < OPEN_POLL_MS) return false;
    await new Promise((resolve) => setTimeout(resolve, OPEN_POLL_MS));
    if (call.signal.aborted) throw new ComputerError("cancelled", "open_wait");
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Another account's process answers EPERM; only "no such process" says it is gone.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Running app named by the model, checked against the blocklist and the grant. */
export async function resolveApp(ctx: ServiceContext, call: Call, app: string): Promise<AppInfo> {
  const cached = ctx.apps !== undefined;
  // An app opened a moment ago may be missing from a list cached just before; ask once more.
  let apps = await runningApps(ctx, call.signal);
  let found = await findApp(ctx, apps, call, app);
  // Quit and reopened since the list was read: the cached row names a process that is gone, and
  // the running app was reported as having no open window until the list expired.
  const { pid } = call;
  const aimed = () => apps.some((a) => a.pid === pid);
  if ((cached && (!found || !processExists(pid ?? found.pid))) || (pid !== undefined && !aimed())) {
    apps = await runningApps(ctx, call.signal, true);
    found = await findApp(ctx, apps, call, app);
  }
  assertAppActive(call.signal);
  // Classic UWP apps (Calculator, Settings) draw in windows owned by ApplicationFrameHost.exe.
  // win-frame-hosts normally pairs each frame with the process inside it, so this fires
  // only when that pairing failed: no child window, an unreadable image path, or an ambiguous
  // AUMID. Say so instead of "not running", which sends the model back to open_app.
  if (!found && app.includes("!") && apps.some((a) => same(a.id, "applicationframehost.exe")))
    throw new ComputerError("app_not_running", "uwp_frame_host_unsupported");
  if (!found) throw new ComputerError("app_not_running");
  if (isBlocked(ctx, found)) throw new ComputerError("app_blocked");
  if (!grantCovers(call.scope, found)) throw new ComputerError("app_not_granted");
  if (pid === undefined) return found;
  const { id } = found;
  const own = apps.find((a) => a.pid === pid && same(a.id, id));
  // Its process ended since: another one of the app has other windows and is no stand-in for it.
  if (!own)
    throw new ComputerError("window_not_found", "no_such_window", undefined, undefined, undefined, {
      delivered: "no",
      retry: "safe",
    });
  return own;
}

/** More are not asked for their windows; each costs a call. */
const SIBLINGS = 8;

/** The other processes with windows that are the same app (one for each document in some programs). */
export async function siblingsOf(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
): Promise<AppInfo[]> {
  return (await runningApps(ctx, call.signal))
    .filter((a) => a.pid !== app.pid && same(a.id, app.id))
    .slice(0, SIBLINGS);
}

/**
 * A window an app keeps for itself: it has no name, and it is too small to work in or does not
 * show although it is on this desktop. The field a name is typed in can be one.
 */
const isHelper = (w: WindowInfo) =>
  !w.minimized &&
  w.title.trim() === "" &&
  (w.bounds.width < 120 || w.bounds.height < 80 || (!w.onScreen && w.onCurrentSpace !== false));

/** It shows on this desktop and can be worked in. */
const isOpenWindow = (w: WindowInfo) => !offscreenDetail(w) && !isHelper(w);

/** Without the app's helpers, as long as it has a window that can be worked in. */
export const withoutHelpers = (all: WindowInfo[]) =>
  all.some(isOpenWindow) ? all.filter((w) => !isHelper(w)) : all;

/**
 * The windows a call may be offered. On Windows and Linux a small list or menu that shows is a
 * window with elements of its own, so it stays; on macOS those belong to the window they are over.
 */
const offered = (ctx: ServiceContext, all: WindowInfo[]) => {
  const own = new Set(withoutHelpers(all));
  return all.filter((w) => own.has(w) || (ctx.driver.platform !== "darwin" && w.onScreen));
};

/**
 * The window keys without an element are for when the call names a helper: none named, if only one
 * window can be worked in. With several, which one is meant is for the caller to say.
 */
export async function keysWindow(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  named: string | undefined,
  /** Also leaves a small list of its own as named (Windows and Linux). */
  shown = false,
): Promise<string | undefined> {
  if (named === undefined) return undefined;
  let all = await usableWindows(ctx, call, app);
  const byId = () => all.find((w) => w.id === named);
  // It can have come up since the list was read.
  if (!byId() && /^\d+$/.test(named)) all = await usableWindows(ctx, call, app, true);
  const helper = byId();
  const own = shown ? offered(ctx, all) : withoutHelpers(all);
  if (!helper || own.includes(helper)) return named;
  const [only, another] = own.filter(isOpenWindow);
  if (only && !another) return only.id;
  throw new ComputerError(
    "window_not_found",
    "command_window_unclear",
    undefined,
    undefined,
    {
      windows: own
        .slice(0, 20)
        .map((w) => ({ id: w.id.slice(0, 200), title: w.title.slice(0, 200) })),
    },
    { delivered: "no", retry: "safe" },
  );
}

/**
 * A step that found no window although the app has one open: the answer names what is open, so the
 * next call can go there and nobody is asked to come and help. A window that is minimised, covered
 * or on another desktop is the person's to bring back, and that is said as before.
 */
export async function withOpenWindows(
  ctx: ServiceContext,
  call: Call,
  named: string,
  result: ComputerFailure,
): Promise<ComputerFailure> {
  if (result.code !== "window_not_found") return result;
  const { detail, disposition, windows } = result;
  if (
    windows?.length ||
    disposition?.retry !== "safe" ||
    windowVisibilityReason(detail) ||
    detail?.startsWith("window_covered") ||
    call.signal.aborted
  )
    return result;
  try {
    // The process it was for can be gone; the app's others have the windows to choose from.
    const app = await resolveApp(ctx, { ...call, pid: undefined }, named);
    const all = [app, ...(await siblingsOf(ctx, call, app))];
    const lists = await Promise.all(all.map((a) => usableWindows(ctx, call, a, true)));
    const own = lists.flatMap((windows) => withoutHelpers(windows));
    if (!own.some(isOpenWindow)) return result;
    return {
      ...result,
      windows: own
        .slice(0, 20)
        .map((w) => ({ id: w.id.slice(0, 200), title: w.title.slice(0, 200) })),
    };
  } catch {
    return result;
  }
}

/** The windows of all these processes, each without its helpers. */
export async function windowsOfAll(
  ctx: ServiceContext,
  call: Call,
  apps: AppInfo[],
  fresh = false,
): Promise<WindowInfo[]> {
  const lists = await Promise.all(apps.map((a) => usableWindows(ctx, call, a, fresh)));
  return lists.flatMap((windows) => offered(ctx, windows));
}

/**
 * The app itself was named instead of a window. Its title can be in another language, so the only
 * window there is answers for it; for any other name it would be a wrong one.
 */
export function namesApp(call: Call, app: AppInfo, window: string) {
  const plain = (name: string) => name.replace(/\.exe$/i, "").replace(/\s+/g, "");
  // The last part of a bundle id is the name the app has in English.
  return [app.name, app.id, app.id.split(".").at(-1), call.app].some(
    (name) => !!name && same(plain(name), plain(window)),
  );
}

/** The window the model means among the app's usable windows. */
/** Several windows answer to the name: the caller must say which one. */
export const AMBIGUOUS: unique symbol = Symbol("ambiguous");

export function pickWindow(
  all: WindowInfo[],
  window: string | undefined,
  /** The only window there is may answer for a name it does not carry. */
  guess = false,
): WindowInfo | typeof AMBIGUOUS | undefined {
  if (window) {
    const byId = all.find((w) => w.id === window);
    if (byId) return byId;
    // A name fragment shared by several windows used to pick the first in list order, which need
    // not be the window the model meant, nor the one foreground keys reach: input went to one
    // document while the call reported another. An exact title, then a fragment, must be unique.
    const needle = window.toLowerCase();
    const exact = all.filter((w) => w.title.toLowerCase() === needle);
    if (exact.length > 1) return AMBIGUOUS;
    if (exact.length === 1) return exact[0];
    const partial = all.filter((w) => w.title.toLowerCase().includes(needle));
    if (partial.length > 1) return AMBIGUOUS;
    if (partial.length === 1) return partial[0];
    // Never guess among several windows.
    return guess && all.length === 1 ? all[0] : undefined;
  }
  // Apps also own untitled helper windows (tab strips, popovers, full-screen toolbars);
  // the document window is titled, sizeable and preferably visible on this Space.
  const score = (w: WindowInfo) =>
    (w.title ? 8 : 0) +
    (w.onScreen ? 4 : 0) +
    (w.onCurrentSpace ? 2 : 0) +
    (w.minimized ? 0 : 1) +
    (w.bounds.width >= 120 && w.bounds.height >= 80 ? 16 : 0);
  return all
    .slice()
    .sort(
      (a, b) =>
        score(b) - score(a) || b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height,
    )[0];
}

/**
 * Whatever shows when a run first looks at an app is no news later. A hidden window is not noted:
 * an app can keep its alert window and show it again under the same id.
 */
function noteFirstWindows(ctx: ServiceContext, call: Call, pid: number, all: WindowInfo[]) {
  ctx.firstWindows ??= new Map();
  const key = `${call.scope.runId}\u0000${pid}`;
  if (ctx.firstWindows.has(key)) return;
  ctx.firstWindows.set(key, {
    ids: new Set(all.filter((w) => w.onScreen).map((w) => w.id)),
    newer: new Map(),
  });
  while (ctx.firstWindows.size > 32)
    ctx.firstWindows.delete(ctx.firstWindows.keys().next().value as string);
}

const isOver = (w: WindowInfo, all: readonly WindowInfo[]) => all.some((other) => over(w, other));

/** The window to act on: explicit id / title fragment, else the app's front visible window. */
export async function resolveWindow(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  window: string | undefined,
  /** `window` is an id: once it is gone, the only window left is no answer for it. */
  exact = false,
): Promise<WindowInfo> {
  if (window !== undefined && call.renamed?.name === window) window = call.renamed.id;
  const pick = (all: WindowInfo[]) =>
    exact && window
      ? all.find((w) => w.id === window)
      : pickWindow(all, window, !!window && namesApp(call, app, window));
  const reused = ctx.windows?.has(app.pid) ?? false;
  let all = (await windowsOf(ctx, call.signal, app.pid)).filter(usable);
  noteFirstWindows(ctx, call, app.pid, all);
  let found = pick(all);
  // A list read moments ago can be one window behind (a dialog just closed, a new one opened):
  // ask the OS again before answering that the app has no such window.
  if (!found && reused) {
    forgetWindows(ctx, app.pid);
    all = (await windowsOf(ctx, call.signal, app.pid)).filter(usable);
    found = pick(all);
  }
  // A panel hanging on a window is read and worked in through that window, whoever is named.
  const asked = found && found !== AMBIGUOUS ? `${app.pid}:${found.id}` : undefined;
  const times = (asked && ctx.noPanels?.get(asked)) || 0;
  if (
    found &&
    ctx.driver.sheetHosts &&
    // A document that lies over another one is asked about twice: once can be while a panel moves in.
    (found === AMBIGUOUS || (times < 2 && isOver(found, all)))
  ) {
    const hosts = await ctx.driver.sheetHosts(app.pid, call.signal).catch(() => []);
    call.signal.throwIfAborted();
    const on = attachedTo(all, hosts);
    if (found === AMBIGUOUS)
      found =
        pickWindow(
          all.filter((w) => !on.has(w.id)),
          window,
        ) ?? found;
    if (asked && found !== AMBIGUOUS && !on.has(found.id)) {
      ctx.noPanels ??= new Map();
      ctx.noPanels.set(asked, times + 1);
      if (ctx.noPanels.size > 200) ctx.noPanels.delete(ctx.noPanels.keys().next().value as string);
    }
    // A panel can hang on a panel.
    for (let i = 0; i < 3 && found !== AMBIGUOUS; i++) found = on.get(found.id) ?? found;
  }
  const choices = () => ({
    windows: offered(
      ctx,
      all.filter((w) => !isBlockedWindow(app, w)),
    )
      .slice(0, 20)
      .map((w) => ({ id: w.id.slice(0, 200), title: w.title.slice(0, 200) })),
  });
  if (found === AMBIGUOUS)
    throw new ComputerError(
      "window_not_found",
      "window_name_matches_several_windows_use_window_id",
      undefined,
      undefined,
      choices(),
    );
  if (!found)
    throw new ComputerError(
      "window_not_found",
      window ? "no_such_window" : "app_has_no_open_window_open_one",
      undefined,
      undefined,
      window && all.length ? choices() : undefined,
    );
  if (isBlockedWindow(app, found)) throw new ComputerError("app_blocked", "privacy_settings");
  return found;
}

/** The app's windows that may be acted in. */
export async function usableWindows(ctx: ServiceContext, call: Call, app: AppInfo, fresh = false) {
  const all = (await windowsOf(ctx, call.signal, app.pid, fresh)).filter(usable);
  return all.filter((w) => !isBlockedWindow(app, w));
}

/**
 * The app's other windows a call could name, for a read that picked a window itself: without
 * them the model only saw the picked one (Safari's main window) and concluded that the window
 * it was asked about did not exist. Read from the list resolveWindow just cached.
 */
export async function otherWindows(
  ctx: ServiceContext,
  call: Call,
  app: AppInfo,
  picked: WindowInfo,
) {
  const all = await windowsOfAll(ctx, call, [app, ...(await siblingsOf(ctx, call, app))]);
  return all
    .filter((w) => w.id !== picked.id)
    .slice(0, 20)
    .map((w) => ({
      id: w.id.slice(0, 64),
      title: w.title.slice(0, 200),
      ...(w.minimized ? { minimized: true as const } : {}),
      ...(w.onCurrentSpace === false ? { otherSpace: true as const } : {}),
    }));
}

export const windowKey = (window: Pick<WindowInfo, "pid" | "id">) => `${window.pid}:${window.id}`;

/**
 * Background tree reads and element actions on one app run one at a time: Cua
 * tokens are per snapshot, so interleaved reads from two runs would invalidate each other.
 *
 * A call cancelled while it waits leaves at once and never runs. Its place stays in the line, so
 * the call behind it still starts only after the one that is running.
 */
export function createAppQueue() {
  const tails = new Map<number, Promise<unknown>>();
  return function serial<T>(pid: number, run: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const previous = tails.get(pid) ?? Promise.resolve();
    let started = false;
    const turn = () => {
      if (signal.aborted) throw notDelivered("cancelled", "app_queue");
      started = true;
      return run();
    };
    const next = previous.then(turn, turn);
    const tail = next.catch(() => {
      // Only ordering is chained here; the caller observes the error through `next`.
    });
    tails.set(pid, tail);
    void tail.then(() => {
      if (tails.get(pid) === tail) tails.delete(pid);
    });
    return new Promise<T>((resolve, reject) => {
      // Once it runs, only the action itself knows whether anything was sent.
      const leave = () => {
        if (!started) reject(notDelivered("cancelled", "app_queue"));
      };
      if (signal.aborted) leave();
      else signal.addEventListener("abort", leave, { once: true });
      void next.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
    });
  };
}
