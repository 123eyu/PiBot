import { homedir } from "node:os";
import { join } from "node:path";
import { ComputerAppIdSchema } from "@pibot/protocol-base";
import { z } from "zod";
import type { SheetHost } from "../core/attached.ts";
import {
  ComputerError,
  defaultDisposition,
  deliveryUnknown,
  notDelivered,
} from "../core/errors.ts";
import type {
  AppInfo,
  CommandCheck,
  ComputerDriver,
  InstalledApp,
  KeysStep,
  MeantElement,
  NativeInputAction,
  NativeInputGuard,
  OwnDialog,
  Point,
  PointerStep,
  RawElement,
  WindowInfo,
} from "../core/types.ts";
import { isWindowLayer } from "../core/types.ts";
import type { Cua } from "../cua/loader.ts";
import { assertAppShortcut } from "../guard/foreground.ts";
import { createCuaComputerDriver } from "./cua-driver.ts";
import { type AccessibilityNotes, createAccessibilityHold } from "./mac-accessibility.ts";
import { supplementCalculatorDisplay } from "./mac-display-read.ts";
import { createMacWorker, type MacWorker } from "./mac-worker.ts";
import { CLIPBOARD_ASKS, OTHER_ELEMENT, PERSON_CAME, partIn } from "./native-input.ts";
import { nativeActions, nativeKeys } from "./native-steps.ts";

/** How long a read may wait for an app to name its dialogs. */
const OWN_DIALOGS_MS = 120;

interface ScreenWindow {
  id: string;
  pid: number;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

type Placed = { title: string; x: number; y: number; width: number; height: number };
interface CommandRead {
  ready: boolean;
  /** Several windows lie exactly on each other and share a title. */
  twins: boolean;
  main: Placed | null;
  key: Placed | null;
}

interface WindowAt {
  pid: number;
  windowId: string;
  layer: number;
}

/**
 * Top-level parts of an app's tree that belong to the window that was read: the window, its menu
 * bar, and what opens over it (sheets, popovers, menus). Anything else at the top is the app's,
 * not the window's: Finder's is the desktop, whose icons are the person's desktop items, and an
 * app-wide read of Finder sent their names to the model (F2 of a bench batch).
 */
const WINDOW_PARTS = new Set(["AXWindow", "AXMenuBar", "AXSheet", "AXPopover", "AXMenu"]);

function withoutAppLevelParts<
  T extends {
    elements: RawElement[];
    whole?: { texts: { text: string; parentIndex?: number }[] };
  },
>(read: T): T {
  const byIndex = new Map(read.elements.map((e) => [e.index, e]));
  // The top-level part an element is in (below the application element, if the read has one);
  // undefined when the chain breaks off first, so nothing says whose it is.
  const topOf = (e: RawElement): RawElement | undefined => {
    let at = e;
    for (let hops = 0; at.parentIndex !== undefined; hops++) {
      const parent = byIndex.get(at.parentIndex);
      if (!parent || hops >= 512) return undefined;
      if (parent.parentIndex === undefined && parent.role === "AXApplication") return at;
      at = parent;
    }
    return at.role === "AXApplication" ? undefined : at;
  };
  const dropped = new Set<number>();
  for (const e of read.elements) {
    const top = topOf(e);
    if (top && !WINDOW_PARTS.has(top.role)) dropped.add(e.index);
  }
  return dropped.size
    ? {
        ...read,
        elements: read.elements.filter((e) => !dropped.has(e.index)),
        ...(read.whole
          ? {
              whole: {
                texts: read.whole.texts.filter(
                  (t) => t.parentIndex === undefined || !dropped.has(t.parentIndex),
                ),
              },
            }
          : {}),
      }
    : read;
}

const FocusedInputSchema = z.strictObject({
  role: z.string().min(1).max(200),
  subrole: z.string().max(200),
  secure: z.boolean(),
  frame: z.strictObject({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().positive().finite(),
    height: z.number().positive().finite(),
  }),
  inlineEditor: z.literal(true).optional(),
  editing: z
    .strictObject({ name: z.string().max(1024), selected: z.string().max(1024) })
    .optional(),
  nativeList: z.literal(true).optional(),
});
const FocusedValueSchema = FocusedInputSchema.extend({ value: z.string().max(2000).optional() });
interface PageField {
  status:
    | "read"
    | "selected"
    | "written"
    | "changed"
    | "secure"
    | "unfocused"
    | "unsure"
    | "person";
  value: string;
  focused?: boolean;
  /** Milliseconds since the person last used mouse or keyboard. */
  idle?: number;
}

/** What one keyboard event of Cua's carries at most, in UTF-16 units. */
const EVENT_UNITS = 16;
/** So many events of a longer text are looked after one by one; fields a page moves on from are short. */
const CHECKED_EVENTS = 4;
/** Input of the person's this shortly before a text counts as input during it. */
const PERSON_MARGIN_MS = 200;
/** An old text up to this long is named when it is lost. */
const SHORT_TEXT = 100;
const PART = /^(?:type_text_incomplete|person_came_during_keys)(?:: at least (\d+) of \d+)?/;
/** The beginning of a text that goes out as one event: no line break, no character cut in two. */
function firstEvent(text: string) {
  const [line = ""] = text.split(/[\r\n\t]/, 1);
  let head = "";
  for (const char of line) {
    if (head.length + char.length > EVENT_UNITS) break;
    head += char;
  }
  return head;
}

/** What pages put between the characters of a card or phone number: a blank or a dash, no line break. */
const GAP = "[ \\u00a0\\u2009\\u202f-]";
/**
 * Whether the field holds the piece grouped by the page itself: nothing but blanks and dashes added,
 * and apart from those the rest is what stood there. Only for what pages group: anywhere else a
 * blank more can be the person's.
 */
function groupedIn(text: string, piece: string, before: string, replaced: boolean) {
  if (!/^[0-9A-Za-z+]+$/.test(piece)) return false;
  const bare = (part: string) => part.replace(new RegExp(GAP, "g"), "");
  const chars = [...piece].map((char) => (char === "+" ? "\\+" : char));
  const had = bare(before);
  for (const found of text.matchAll(new RegExp(chars.join(`${GAP}*`), "g"))) {
    const head = bare(text.slice(0, found.index));
    const tail = bare(text.slice(found.index + found[0].length));
    const rest = head.length + tail.length;
    if (had.startsWith(head) && had.endsWith(tail))
      if (rest === had.length || (replaced && rest < had.length)) return true;
  }
  return false;
}

const PasteFieldSchema = z.strictObject({
  role: z.string().min(1).max(200),
  frame: FocusedInputSchema.shape.frame,
  value: z.string().max(100_000),
  start: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
  clipboard: z.number().int(),
});

/** A person who used mouse or keyboard more recently than this may still be at it. */
const PERSON_IDLE_SECONDS = 1;

// Rounded window corners leave a few pixels empty; more than that means part of the window is
// not in the live frame.
const MIN_LIVE_COVERAGE = 0.97;

/**
 * What holds the keyboard, not just whether it is a password field. `focus` is the
 * focused element's own kind, because a boolean "not a password field" cannot be told apart from
 * "the app did not report a focus at all" — and free-form keys go to whatever really has focus.
 */
const ClipboardLookSchema = z.strictObject({ count: z.number().int(), empty: z.boolean() });
const MenusSchema = z.strictObject({ open: z.number().int().nonnegative().nullable() });
const ClipboardKindsSchema = z.strictObject({
  files: z.boolean(),
  text: z.boolean(),
  finder: z.boolean(),
});
const SecureFocusSchema = z.strictObject({
  secure: z.boolean(),
  focus: z.enum(["text", "other", "none"]),
  hit: z.boolean(),
});

const ScanSchema = z.strictObject({
  frames: z.array(FocusedInputSchema.shape.frame).max(1500),
  complete: z.boolean(),
  timing: z
    .strictObject({
      windowMs: z.number().finite().nonnegative(),
      attributesMs: z.number().finite().nonnegative(),
      queueMs: z.number().finite().nonnegative(),
    })
    .optional(),
});

/**
 * macOS: Cua for apps' trees, element actions, window screenshots and keys; the
 * resident JXA helper for app list, lock state, HID idle, password-field checks and all
 * coordinate input. Background coordinate clicks go to the target pid with Cua's
 * window-routing fields; they only work on a visible target. With a ready native input guard,
 * an occluded click or right click, a slider drag and a scroll Cua cannot do run through its
 * accessibility-only background batch instead; what neither can do (hovers, free drags, an
 * occluded double click) returns needs_foreground and the caller turns it into a foreground step.
 * The guard then borrows the foreground for that one step: it brings the window forward, acts,
 * and gives the person's app and pointer back. Without it, foreground clicks, drags, moves,
 * scrolls and free-form keys (no element token) go through its plain batch after a raise, or
 * through the worker and Cua without the guard; its human-only idle time replaces the HID clock
 * (see NativeInputGuard).
 */
export function createMacDriver(options: {
  load(): Promise<Cua>;
  connect?(module: Cua): Promise<import("@trycua/cua-driver").CuaDriverLike>;
  timeoutMs?: number;
  worker?: MacWorker;
  inputGuard?: NativeInputGuard;
  /** Where the apps whose accessibility tree is switched on are noted, for after a crash. */
  accessibilityNotes?: AccessibilityNotes;
}): ComputerDriver {
  const worker = options.worker ?? createMacWorker({ timeoutMs: options.timeoutMs });
  const guard = options.inputGuard;
  const trees = createAccessibilityHold(worker, options.accessibilityNotes);
  const session = async (signal?: AbortSignal) => {
    const [s, human] = await Promise.all([
      worker.call<{ hid: number; locked: boolean }>("session", {}, signal),
      // The guard's clock ignores our own tagged events; without an answer the HID clock (and
      // the service's injection attribution on top of it) decides, as before.
      guard?.humanIdleSeconds(signal).catch(() => undefined),
    ]);
    const hid = Math.max(0, Number(s.hid) || 0);
    return { hidIdleSeconds: human ?? hid, locked: s.locked === true };
  };
  /** Apps where a menu that the driver opened may still be open, with the menu's title. */
  const menusLeft = new Map<number, string>();
  const base = createCuaComputerDriver({
    platform: "darwin",
    load: options.load,
    connect: options.connect,
    timeoutMs: options.timeoutMs,
    features: {
      backgroundClick: true,
      backgroundDrag: false,
      backgroundKeys: true,
      secureTree: true,
    },
    appId: (app) => app.bundleId ?? app.name,
    session,
    menuLeft: (pid, title) => void menusLeft.set(pid, title),
  });
  const cua = base.driver;

  const topWindowAt = (at: Point, signal?: AbortSignal) =>
    worker.call<WindowAt | null>("windowAt", { x: at.x, y: at.y, own: process.pid }, signal);

  /** The guard's window id; Cua and the window server use the same CGWindowID. */
  const windowNumber = (window: WindowInfo) => {
    const id = Number(window.id);
    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
  };

  /** Whether foreground steps on this window can borrow the foreground through the guard. */
  async function canBorrow(window: WindowInfo, signal?: AbortSignal) {
    // A minimized window needs the plain raise, which restores it; the borrow only activates.
    if (!guard?.runBorrowed || window.minimized || windowNumber(window) === undefined) return false;
    return (await guard.ready(signal)) && guard.supports?.("borrow") === true;
  }

  async function borrowed(
    window: WindowInfo,
    actions: NativeInputAction[],
    step: PointerStep | KeysStep,
    signal?: AbortSignal,
  ) {
    const id = windowNumber(window);
    if (!guard?.runBorrowed || id === undefined)
      throw new ComputerError("driver_error", "native_borrow_unavailable");
    const runBorrowed = guard.runBorrowed.bind(guard);
    const once = () => runBorrowed(window.pid, id, actions, signal);
    const run = async () => {
      try {
        return await once();
      } catch (error) {
        // The engine waits until the target window is the front one, but gives up after a
        // moment and lets the point check decide; right after a window-targeted background
        // click, Finder's window still covered a Chromium point then (2 of 3 double clicks).
        // Nothing was sent, and the second borrow found the window in front: try once more.
        if (
          !(error instanceof ComputerError) ||
          !error.detail?.startsWith("point_not_on_app_window") ||
          error.disposition?.delivered !== "no"
        )
          throw error;
        return once();
      }
    };
    // `step.borrowed?.(await …)` skipped the whole step without a receiver and still said it was done.
    const { borrowed: tell } = step;
    if (!tell) throw notDelivered("driver_error", "no_receiver_for_borrow");
    tell(await (step.inject ? step.inject(run) : run()));
    return "foreground" as const;
  }

  /**
   * The guard's accessibility-only form of a background step: presses for clicks, show-menu for
   * right clicks, slider steps for drags, scroll-to-visible for wheel steps. The engine refuses
   * what it cannot do before sending anything (needs_foreground).
   */
  async function background(window: WindowInfo, step: PointerStep, signal?: AbortSignal) {
    // A double click or hover has no accessibility form; asking would only cost a tree walk.
    const actions =
      step.kind === "doubleClick" || step.kind === "move" ? undefined : nativeActions(step);
    return inBackground(window, actions, signal);
  }

  async function inBackground(
    window: WindowInfo,
    actions: NativeInputAction[] | undefined,
    signal?: AbortSignal,
    meant?: MeantElement,
  ) {
    const id = windowNumber(window);
    if (
      !actions ||
      id === undefined ||
      !guard?.runBackground ||
      !(await guard.ready(signal)) ||
      guard.supports?.("background") !== true
    )
      throw new ComputerError("needs_foreground", "background_unsupported");
    const owners = new Set([window.pid, window.hostPid]);
    const front = async () => (await worker.call<AppInfo | null>("frontmost", {}, signal))?.pid;
    const before = await front();
    // Safari activates itself when accessibility focuses a field of its page (3 of 3 focus
    // clicks behind a TextEdit window); the step is meant to leave the person's app in front,
    // also when it was refused half way. Only the person taking over keeps the target in front.
    const giveBack = async () => {
      if (before === undefined || owners.has(before)) return;
      const after = await front();
      if (after !== undefined && owners.has(after))
        await worker.call("activate", { pid: before }, signal);
    };
    try {
      await guard.runBackground(window.pid, id, actions, signal, meant);
    } catch (error) {
      if (!(error instanceof ComputerError && error.code === "cancelled") && !signal?.aborted)
        await giveBack().catch(() => {});
      throw error;
    }
    await giveBack();
    return "background" as const;
  }

  /**
   * One text on its way into a field of a WebKit page behind, piece by piece. Its state is what
   * every answer is made of: what is in for certain, what the field was last seen to hold, and
   * whether the person used mouse or keyboard since the first piece.
   */
  function pageText(
    window: WindowInfo,
    at: Point,
    token: string,
    all: string,
    signal?: AbortSignal,
  ) {
    const place = { pid: window.pid, window: window.bounds, at };
    let again = false;
    let started = 0;
    let sent = "";
    let was = "";
    let held = "";
    const ask = async (step: "look" | "select" | "read" | "write", more: object = {}) => {
      const said = await worker.call<PageField | null>(
        "pageField",
        { ...place, step, again, ...more },
        signal,
      );
      again ||= !!said;
      return said;
    };
    /** How long the person must have been quiet for nothing of theirs to be in the field. */
    const quiet = () => performance.now() - started + PERSON_MARGIN_MS;
    const incomplete = (error?: ComputerError, sure = 0, person = false) => {
      const came = person || !!error?.detail?.startsWith(PERSON_CAME);
      return deliveryUnknown(
        came || error?.code === "cancelled" ? "cancelled" : "driver_error",
        partIn(came ? PERSON_CAME : "type_text_incomplete", sent.length + sure, all.length),
        error?.diagnostic ?? error?.detail,
      );
    };
    /** An error of a send or a read, as what it says about the whole text. */
    const told = (error: unknown, last: boolean) => {
      if (!(error instanceof ComputerError)) return error;
      const none = (error.disposition ?? defaultDisposition(error.code)).delivered === "no";
      if (!sent && (none || last)) return error;
      // Everything is in, and only what follows the text is missing.
      if (last && !none && !PART.test(error.detail ?? "")) return error;
      return incomplete(error, Number(PART.exec(error.detail ?? "")?.[1] ?? 0));
    };
    const send = async (text: string, step?: KeysStep, last = false) => {
      started ||= performance.now();
      try {
        const via = await cua.keys(
          window,
          { ...(step ?? { elementToken: token, delivery: "auto" }), text },
          signal,
        );
        sent += text;
        return via;
      } catch (error) {
        // The driver looks for the very text, and a page that groups the characters never shows it.
        const missed =
          error instanceof ComputerError && error.detail?.startsWith("type_text_incomplete");
        if (missed && !step?.combo && firstEvent(text) === text) {
          const now = await ask("look").catch(() => null);
          if (now?.status === "read" && now.value !== held)
            if (groupedIn(now.value, text, held, !sent)) {
              sent += text;
              return "background" as const;
            }
        }
        throw told(error, last);
      }
    };
    /** Whether the field holds what it did and the piece, and nothing of anyone else's. */
    const onlyOurs = (now: PageField, piece: string, before: string, replaced: boolean) => {
      const [text, had] = [now.value, before].map((one) => one.replaceAll("\u00a0", " "));
      for (let i = text?.indexOf(piece) ?? -1; text && had !== undefined && i >= 0; ) {
        const [head, tail] = [text.slice(0, i), text.slice(i + piece.length)];
        const rest = head.length + tail.length;
        if (had.startsWith(head) && had.endsWith(tail))
          if (rest === had.length || (replaced && rest < had.length)) return true;
        i = text.indexOf(piece, i + 1);
      }
      if (groupedIn(now.value, piece, before, replaced)) return true;
      // A page may put the text in its own form. That it was the page is certain only this way.
      return (now.idle ?? 0) > quiet();
    };
    /** The focus has left with a part of the text in: how the field stands, after trying to undo. */
    const movedOn = async (now: PageField): Promise<ComputerError> => {
      let text: string | undefined = now.value;
      // Only what the page did is undone, in the very field, over nothing but our own characters.
      if (was && firstEvent(was) === was && now.value === sent && (now.idle ?? 0) > quiet()) {
        try {
          await assertKeyboardFree(window, signal);
          const ready = await ask("select", { was: sent, focus: true, quiet: quiet() });
          if (ready?.status === "selected") {
            text = undefined;
            await cua.keys(window, { elementToken: token, text: was, delivery: "auto" }, signal);
            text = (await ask("read", { was: sent }))?.value;
          }
        } catch (error) {
          // It stays as it is; what the field holds then is read below.
          if (!(error instanceof ComputerError)) throw error;
          text ??= (await ask("look").catch(() => null))?.value;
        }
      }
      const back = was !== "" && text === was;
      const stands = back
        ? "old text is back"
        : text?.includes(sent)
          ? partIn("part of it is in", sent.length, all.length)
          : "what the field holds now is not certain";
      return new ComputerError(
        "unsupported",
        `page_moved_on: ${stands}`,
        undefined,
        !was.trim() || was.length > SHORT_TEXT || text?.includes(was) ? undefined : [was],
        undefined,
        { delivered: "unknown", retry: "after_check" },
      );
    };
    return {
      ask,
      send,
      incomplete,
      get held() {
        return held;
      },
      begin(value: string) {
        was = value;
        held = value;
      },
      /**
       * Before anything more goes out: the same field, still with the focus, holding what it did
       * and the last piece. The driver's keys can take the focus off for a moment.
       */
      async goOn(piece: string, replaced: boolean) {
        const next = async (step: "look" | "read") => {
          try {
            return await ask(step, { was: held });
          } catch (error) {
            throw told(error, false);
          }
        };
        let now = await next("read");
        for (let i = 0; i < 5 && !now?.focused; i++) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          now = (await next("look")) ?? now;
        }
        if (now?.status !== "read") throw incomplete();
        if (!onlyOurs(now, piece, held, replaced)) throw incomplete(undefined, 0, true);
        if (!now.focused) throw await movedOn(now);
        held = now.value;
      },
      movedOn,
    };
  }

  /**
   * Text longer than one keyboard event, for a WebKit page behind. The driver sends its events in one
   * go, and a page that moves the focus on (code, card and date fields) gets the rest in its next
   * field. So the first events go one by one, each only once the field was seen to keep the focus.
   * Undefined for any other field and for a text that fits.
   */
  async function textInPage(window: WindowInfo, step: KeysStep, signal?: AbortSignal) {
    const { text = "", at, elementToken: token } = step;
    if (!at || !token || !firstEvent(text) || firstEvent(text) === text) return undefined;
    const field = pageText(window, at, token, text, signal);
    const old = await field.ask("look");
    if (old?.status !== "read") return undefined;
    field.begin(old.value);
    let sent = 0;
    while (sent < CHECKED_EVENTS * EVENT_UNITS) {
      const piece = firstEvent(text.slice(sent));
      if (!piece || sent + piece.length === text.length) break;
      await field.send(piece, { ...step, combo: undefined });
      await field.goOn(piece, sent === 0);
      sent += piece.length;
    }
    return field.send(text.slice(sent), step, true);
  }

  /**
   * Text Cua could not type in the background (Chromium ignores key events posted to an
   * inactive app): the guard splices it into the field's value through accessibility and reads
   * it back. A target element is focused first, by an accessibility focus at its centre (a text
   * field is focused, not clicked, so the caret is not moved by a click); without one the text
   * goes to the focused field, which the caller has checked. The engine refuses a password
   * field or a focus outside the window.
   */
  async function textInBackground(
    window: WindowInfo,
    step: KeysStep,
    refused: ComputerError,
    signal?: AbortSignal,
  ) {
    // Cua's own reason stays: "another window has the keyboard" is not "this app takes no keys".
    if (step.text === undefined || step.combo || (step.elementToken !== undefined && !step.at))
      throw refused;
    // The engine writes the field's whole text anew. In formatted text that adds empty lines and
    // drops links and bold, and WebKit clears a field first, at which a page may move the focus on.
    // Such a field is typed into in front.
    const harms = { pid: window.pid, window: window.bounds, ...step.at };
    if (step.at && (await worker.call<boolean>("wholeTextHarms", harms, signal))) throw refused;
    const focus: NativeInputAction[] = step.at
      ? [{ type: "click", x: step.at.x, y: step.at.y, button: "left", count: 1 }]
      : [];
    try {
      return await inBackground(
        window,
        [...focus, { type: "type", text: step.text }],
        signal,
        step.meant,
      );
    } catch (error) {
      // Only the focus went through, or another field would have got the text: this way the
      // element takes none, so the foreground can still type it.
      if (
        error instanceof ComputerError &&
        (error.detail === "native_background_partial" ||
          error.detail === "background_unsupported" ||
          error.detail === OTHER_ELEMENT)
      )
        throw refused;
      throw error;
    }
  }

  /**
   * Background keys make their window the key window for a moment. With the app behind, nobody
   * notices; with the person typing in another window of the same app, what they typed for about
   * half a second went into the bot's window. Then no key is sent this way: text goes in through
   * accessibility where it can, and the rest waits for the foreground step.
   */
  async function assertKeyboardFree(window: WindowInfo, signal?: AbortSignal) {
    const { elsewhere } = await worker.call<{ elsewhere: boolean }>(
      "keyboardElsewhere",
      { pid: window.pid, windowId: window.id, ...window.bounds },
      signal,
    );
    if (elsewhere) throw notDelivered("needs_foreground", "window_not_key");
  }

  const samePlace = (a: Placed | WindowInfo["bounds"], b: WindowInfo["bounds"]) =>
    Math.abs(a.x - b.x) <= 2 &&
    Math.abs(a.y - b.y) <= 2 &&
    Math.abs(a.width - b.width) <= 2 &&
    Math.abs(a.height - b.height) <= 2;
  const readCommand = (
    window: WindowInfo,
    want: { menu: boolean; make: boolean; raised?: boolean },
    signal?: AbortSignal,
  ) =>
    worker.call<CommandRead>(
      "commandWindow",
      { pid: window.pid, title: window.title, ...window.bounds, ...want },
      signal,
    );
  const windowOf = (place: Placed | null, among: WindowInfo[]) => {
    if (!place) return undefined;
    const alike = among.filter((w) => samePlace(place, w.bounds));
    const titled = alike.filter((w) => w.title === place.title);
    return alike.length === 1 ? alike[0] : titled.length === 1 ? titled[0] : undefined;
  };
  /**
   * Nothing goes out unless the app's own main and key window is the one meant; the refusal names
   * the window that would have got it. `raised`: the window was just brought to the front, whose
   * order in the window server also tells windows lying exactly on each other apart.
   */
  async function assertTakesCommand(
    window: WindowInfo,
    check: CommandCheck,
    want: { menu: boolean; raised: boolean },
    signal?: AbortSignal,
  ) {
    const read = await readCommand(window, { ...want, make: true }, signal);
    if (read.ready) return;
    const receiver = want.menu ? read.main : (read.key ?? read.main);
    if (want.raised && read.twins && receiver && samePlace(receiver, window.bounds)) return;
    const other = windowOf(receiver, check.among);
    throw new ComputerError(
      want.raised ? "target_moved" : "needs_foreground",
      want.raised ? "command_window_not_main" : "command_window_behind",
      undefined,
      undefined,
      other && other.id !== window.id
        ? { windows: [{ id: other.id.slice(0, 200), title: other.title.slice(0, 200) }] }
        : undefined,
      { delivered: "no", retry: "safe" },
    );
  }
  /** Where the app's commands go afterwards; only told, so a failed read changes nothing. */
  async function afterCommand(window: WindowInfo, check: CommandCheck, signal?: AbortSignal) {
    const read = await readCommand(window, { menu: false, make: false }, signal).catch(
      () => undefined,
    );
    if (read) check.after(windowOf(read.main, check.among));
  }

  async function visibleAt(window: WindowInfo, at: Point, signal?: AbortSignal) {
    const top = await topWindowAt(at, signal);
    return top !== null && top.pid === window.pid && top.windowId === window.id;
  }

  /** Raises the exact window; only for foreground steps the user agreed to. */
  async function raise(window: WindowInfo, signal?: AbortSignal) {
    const c = await base.cua();
    try {
      // Without post_action_wait Cua held the answer ~1 s for its window watch: 1048 ms of a
      // 1124 ms bring-to-front. Every caller waits on the real condition instead (the window in
      // front, or on top at the input point) with its own ceiling, so "none" loses nothing.
      await c.tool(
        "bring_to_front",
        { pid: window.pid, window_id: BigInt(window.id), post_action_wait: "none" },
        signal,
      );
    } catch (error) {
      // Cua refuses windows on another Space / behind a full-screen app;
      // activating the app and AXRaise-ing the window lets macOS switch Spaces itself.
      if (!(error instanceof ComputerError) || error.code === "cancelled") throw error;
      await worker.call("raise", { pid: window.pid, ...window.bounds }, signal);
    }
  }

  /**
   * Foreground keys go to the app's key window, which is its frontmost normal window in the window
   * server's front-to-back list. Typing used to land in whichever document of the app was in front
   * while the call reported the window it was given; raise the exact window first, as foreground
   * pointer steps do, and refuse when it does not come forward.
   */
  async function keyWindow(window: WindowInfo, signal?: AbortSignal) {
    const owners = new Set([window.pid, window.hostPid]);
    // The app must be in front too: when the guard can borrow, the window is not raised before
    // the step, and a step that cannot borrow (an element token, a key the guard lacks) raises
    // here instead.
    const front = async () => {
      const [all, app] = await Promise.all([
        worker.call<ScreenWindow[]>("screenWindows", {}, signal),
        worker.call<AppInfo | null>("frontmost", {}, signal),
      ]);
      return (
        !!app &&
        owners.has(app.pid) &&
        all.find((w) => owners.has(w.pid) && isWindowLayer(w))?.id === window.id
      );
    };
    if (await front()) return;
    await raise(window, signal);
    // Space switches animate; give the window up to ~1.5 s to become the app's front window.
    for (let i = 0; i < 6; i++) {
      if (i) await new Promise((resolve) => setTimeout(resolve, 250));
      if (await front()) return;
    }
    throw notDelivered("target_moved", "window_not_front_after_raise");
  }

  /** A greyed-out item together with what the app itself says about it, when it says anything. */
  async function withReason(
    window: WindowInfo,
    path: string[],
    error: unknown,
    signal?: AbortSignal,
  ) {
    if (
      !(error instanceof ComputerError) ||
      error.code !== "unsupported" ||
      !error.detail?.startsWith("menu_item_disabled")
    )
      return error;
    const said = await worker
      .call<{ help: string }>("menuHelp", { pid: window.pid, path }, signal)
      .catch(() => undefined);
    const why = said?.help.trim().slice(0, 300);
    if (!why) return error;
    const { code, detail, diagnostic, choices, disposition } = error;
    return new ComputerError(code, detail, diagnostic, choices, { why }, disposition);
  }

  /**
   * An open menu takes the next keys and leaves the next menu command without effect. One that the
   * driver opened and could not confirm closed is closed here, once; until it is known to be
   * closed, nothing goes out. The one exception is Escape on its own while the menu is seen open:
   * without a menu it could cancel a dialog or drop what the person typed.
   */
  async function assertMenuClosed(window: WindowInfo, step?: KeysStep, signal?: AbortSignal) {
    const title = menusLeft.get(window.pid);
    if (title === undefined) return;
    const menus = async (close: boolean) => {
      const answer = MenusSchema.safeParse(
        await worker
          .call<unknown>("menus", { pid: window.pid, title, close }, signal)
          .catch(() => undefined),
      );
      signal?.throwIfAborted();
      return answer.success ? answer.data.open : null;
    };
    // Someone at the computer may be in a menu of their own.
    const personAway = async () => (await session(signal)).hidIdleSeconds >= PERSON_IDLE_SECONDS;
    let open = await menus(false);
    if (open && (await personAway())) {
      await menus(true);
      for (let i = 0; i < 10; i++) {
        open = await menus(false);
        if (!open) break;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }
    const onlyEscape =
      step?.text === undefined &&
      (step?.repeat ?? 1) === 1 &&
      step?.combo?.length === 1 &&
      /^esc(?:ape)?$/i.test(step.combo[0] ?? "");
    if (open === 0) {
      menusLeft.delete(window.pid);
      // Meant for the menu, it would now reach whatever is behind it.
      if (onlyEscape) throw notDelivered("unsupported", "menu_already_closed");
      return;
    }
    if (open === null || !(await personAway()))
      throw notDelivered("unsupported", "menu_may_be_open");
    if (!onlyEscape) throw notDelivered("unsupported", "menu_still_open");
  }

  /** Typed by the driver where the engine would need a clipboard that macOS guards. */
  async function sendKeys(window: WindowInfo, step: KeysStep, signal?: AbortSignal, borrow = true) {
    await assertMenuClosed(window, step, signal);
    try {
      return await sendKeysOnce(window, step, signal, borrow);
    } catch (error) {
      const asks =
        error instanceof ComputerError &&
        error.detail === CLIPBOARD_ASKS &&
        error.disposition?.delivered === "no";
      if (!asks) throw error;
      await keyWindow(window, signal);
      return cua.keys(window, step, signal);
    }
  }

  async function sendKeysOnce(
    window: WindowInfo,
    step: KeysStep,
    signal?: AbortSignal,
    borrow = true,
  ) {
    // The engine's keys need a click on the element first, and a space would press a button again.
    const native = step.delivery === "foreground" && !step.pressable ? nativeKeys(step) : undefined;
    if (native && borrow && (await canBorrow(window, signal))) {
      // Same system-shortcut refusal as the Cua path, before anything is sent. The engine
      // checks at each key that the app is in front with no password field focused.
      assertAppShortcut("darwin", step.combo);
      // An element gets the keyboard first, through accessibility, while its window is still
      // behind; the borrow keeps the window's focus. Keys for an element used to go through
      // Cua's raise instead, which did not bring Safari forward from the background host: a
      // date field took no digits after three window_not_front_after_raise (B1 of a bench
      // batch).
      if (step.elementToken !== undefined)
        await cua.uiAction(window, step.elementToken, "focus", undefined, signal);
      return borrowed(window, native, step, signal);
    }
    if (step.delivery !== "foreground") {
      try {
        await assertKeyboardFree(window, signal);
        return (await textInPage(window, step, signal)) ?? (await cua.keys(window, step, signal));
      } catch (error) {
        if (!(error instanceof ComputerError) || error.code !== "needs_foreground") throw error;
        return textInBackground(window, step, error, signal);
      }
    }
    await keyWindow(window, signal);
    if (native && guard && (await guard.ready(signal))) {
      // Same system-shortcut refusal as the Cua path, before anything is sent.
      assertAppShortcut("darwin", step.combo);
      if (step.elementToken !== undefined)
        await cua.uiAction(window, step.elementToken, "focus", undefined, signal);
      const run = () => guard.run(window.pid, native, signal);
      await (step.inject ? step.inject(run) : run());
      return "foreground" as const;
    }
    return cua.keys(window, step, signal);
  }

  async function foreground(window: WindowInfo, step: PointerStep, signal?: AbortSignal) {
    if ((await session(signal)).locked) throw new ComputerError("screen_locked");
    const native = nativeActions(step);
    // The engine checks at injection time that each point lands on a window of the pid, as the
    // occlusion checks below do for the plain path.
    if (native && (await canBorrow(window, signal))) return borrowed(window, native, step, signal);
    if (!(await visibleAt(window, step.at, signal))) {
      await raise(window, signal);
      // Space switches animate; give the window up to ~1.5 s to become the top one.
      let visible = false;
      for (let i = 0; i < 6 && !visible; i++) {
        if (i) await new Promise((resolve) => setTimeout(resolve, 250));
        visible = await visibleAt(window, step.at, signal);
      }
      if (!visible) throw notDelivered("target_moved", "still_occluded_after_raise");
    }
    if (step.to && !(await visibleAt(window, step.to, signal)))
      throw notDelivered("target_moved", "drag_destination_occluded");
    const { x, y } = step.at;
    if (native && guard && (await guard.ready(signal))) {
      const run = () => guard.run(window.pid, native, signal);
      await (step.inject ? step.inject(run) : run());
      return "foreground" as const;
    }
    const input = (op: string, args: Record<string, unknown>) =>
      worker.call(op, args, signal, step.inject);
    switch (step.kind) {
      case "click":
        await input("click", { x, y, count: 1 });
        break;
      case "doubleClick":
        await input("click", { x, y, count: 2 });
        break;
      case "rightClick":
        await input("click", { x, y, count: 1, button: "right" });
        break;
      case "drag":
        if (!step.to) throw notDelivered("driver_error", "drag_needs_to");
        await input("drag", { x, y, toX: step.to.x, toY: step.to.y });
        break;
      case "move":
        await input("move", { x, y });
        break;
      case "scroll":
        {
          const at = await base.localPixel(window, step.at, signal);
          const dx = step.dx ?? 0,
            dy = step.dy ?? 0;
          const vertical = Math.abs(dy) >= Math.abs(dx);
          await (await base.cua()).tool(
            "scroll",
            {
              target: { kind: "window", pid: window.pid, window_id: BigInt(window.id) },
              x: at.x,
              y: at.y,
              delivery_mode: "foreground",
              direction: vertical ? (dy < 0 ? "up" : "down") : dx < 0 ? "left" : "right",
              amount: Math.max(1, Math.min(50, Math.abs(vertical ? dy : dx) || 3)),
            },
            signal,
            step.inject,
          );
        }
        break;
    }
    return "foreground" as const;
  }

  return {
    ...cua,
    async listApps(signal) {
      const apps = await worker.call<AppInfo[]>("apps", {}, signal);
      return apps.filter((a) => a.pid > 0).map((a) => ({ ...a, id: a.id || a.name }));
    },
    async readTree(window, limits, signal) {
      await trees.before(window.pid, signal);
      const read = withoutAppLevelParts(await cua.readTree(window, limits, signal));
      return supplementCalculatorDisplay(read, window, limits, worker, signal);
    },
    async resolveAppName(name, signal) {
      const result = ComputerAppIdSchema.nullable().safeParse(
        await worker.call<unknown>("resolveAppName", { name }, signal),
      );
      if (!result.success) throw new ComputerError("driver_error", "app_name_resolution_invalid");
      return result.data ?? undefined;
    },
    installedApps(limit, signal) {
      const dirs = [
        "/Applications",
        "/System/Applications",
        join(homedir(), "Applications"),
        "/System/Library/CoreServices/Applications",
        // Finder sits directly in CoreServices, next to hundreds of agents that are not targets.
        "/System/Library/CoreServices/Finder.app",
      ];
      return worker.call<{ apps: InstalledApp[]; truncated: boolean }>(
        "installed",
        { dirs, limit },
        signal,
      );
    },
    async frontmostApp(signal) {
      const app = await worker.call<AppInfo | null>("frontmost", {}, signal);
      return app && { ...app, id: app.id || app.name };
    },
    async activateApp(pid, signal) {
      await worker.call("activate", { pid }, signal);
    },
    async bringToFront(window, signal) {
      if (window.minimized || !window.onCurrentSpace || !window.onScreen) {
        await worker.call("raise", { pid: window.pid, ...window.bounds, restore: true }, signal);
      } else {
        await raise(window, signal);
      }
    },
    async invokeMenu(window, path, delivery, signal, command) {
      await assertMenuClosed(window, undefined, signal);
      const press = async (raised: boolean) => {
        if (command) await assertTakesCommand(window, command, { menu: true, raised }, signal);
        const effect = await base.invokeMenu(window, path, signal).catch(async (error: unknown) => {
          throw await withReason(window, path, error, signal);
        });
        if (command) await afterCommand(window, command, signal);
        return effect;
      };
      if (delivery !== "foreground") return { effect: await press(false), delivery: "background" };
      if ((await session(signal)).locked) throw new ComputerError("screen_locked");
      await raise(window, signal);
      // Items a background app shows disabled are validated against the key window, which it
      // only gets once active; activation is asynchronous, so wait (bounded) until it is front.
      for (let i = 0; i < 6; i++) {
        if ((await worker.call<AppInfo | null>("frontmost", {}, signal))?.pid === window.pid) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return { effect: await press(true), delivery: "foreground" };
    },
    borrowsForeground: canBorrow,
    async windowOnScreen(window, signal) {
      const all = await worker.call<ScreenWindow[]>("screenWindows", {}, signal);
      return all.some((w) => w.id === window.id);
    },
    async uiAction(window, token, action, value, signal) {
      await trees.settled(window.pid, signal);
      return cua.uiAction(window, token, action, value, signal);
    },
    async selectRows(window, tokens, signal) {
      await trees.settled(window.pid, signal);
      return cua.selectRows?.(window, tokens, signal);
    },
    async scrollToElement(window, token, signal) {
      await trees.settled(window.pid, signal);
      return cua.scrollToElement?.(window, token, signal);
    },
    async pointer(window, step, signal) {
      await trees.settled(window.pid, signal);
      if (step.delivery === "foreground") return foreground(window, step, signal);
      if (step.kind === "scroll") {
        try {
          return await cua.pointer(window, step, signal);
        } catch (error) {
          // Cua answers background_unsupported for some Chromium scrolls (to the right, the page
          // itself down); the guard's scroll-to-visible covers lists and strips there.
          if (!(error instanceof ComputerError) || error.code !== "needs_foreground") throw error;
          return background(window, step, signal);
        }
      }
      if (step.kind === "click" || step.kind === "doubleClick" || step.kind === "rightClick") {
        // Cua's window-targeted click, like background scrolls. The worker's stamped CGEvent
        // click reported success while Safari's and Chromium's web content saw no mousedown at
        // all (0 of 3 clicks, 0 of 3 double clicks on a test page); Cua's landed every time and
        // left the front app and the cursor where they were, right clicks included. It needs
        // the point visible; an occluded one goes to the guard's accessibility press.
        if (step.covered || (await visibleAt(window, step.at, signal)))
          return cua.pointer(window, step, signal);
      }
      return background(window, step, signal);
    },
    sourceListAt: (window, at, signal) =>
      worker.call<boolean>("sourceListAt", { pid: window.pid, x: at.x, y: at.y }, signal),
    ownDialogs: (pid, signal) =>
      worker.call<OwnDialog[]>("ownDialogs", { pid, budgetMs: OWN_DIALOGS_MS }, signal),
    sheetHosts: (pid, signal) =>
      worker.call<SheetHost[]>("sheetHosts", { pid, budgetMs: OWN_DIALOGS_MS }, signal),
    windowUnder: (at, signal) =>
      worker.call<WindowAt | null>(
        "windowAt",
        { ...at, own: process.pid, floating: process.pid },
        signal,
      ),
    async readyForList(window, signal) {
      // An app that was in front and no longer is counts itself as inactive. The first key then
      // makes it active, and that closed the open list in Safari, on every further try in that
      // window too. Cua does this step for any key call, also for one whose key does not exist.
      const active = await worker
        .call<boolean>("countsAsActive", { pid: window.pid }, signal)
        .catch(() => true);
      signal?.throwIfAborted();
      if (active) return;
      await assertKeyboardFree(window, signal);
      await cua.keys(window, { combo: ["no_such_key"], delivery: "auto" }, signal).catch(() => {});
      signal?.throwIfAborted();
    },
    autofillPanel: (window, signal) =>
      worker.call<boolean>("autofillPanel", { window: window.bounds }, signal),
    fieldAt: (window, at, focus, signal) =>
      worker.call<Awaited<ReturnType<NonNullable<ComputerDriver["fieldAt"]>>>>(
        "fieldAt",
        { pid: window.pid, x: at.x, y: at.y, focus },
        signal,
      ),
    async keys(window, step, signal) {
      await trees.settled(window.pid, signal);
      const { command } = step;
      if (!command) return sendKeys(window, step, signal);
      let raised = false;
      if (step.delivery === "foreground") {
        // The borrow raises exactly this window, but nothing can be checked between that and the
        // key: it has to be the app's main window beforehand, else it is brought up here.
        const { ready } = await readCommand(window, { menu: false, make: true }, signal);
        raised = !ready;
      }
      if (!raised) {
        if (step.delivery !== "foreground")
          await assertTakesCommand(window, command, { menu: false, raised }, signal);
        const done = await sendKeys(window, step, signal);
        await afterCommand(window, command, signal);
        return done;
      }
      const before = await worker.call<AppInfo | null>("frontmost", {}, signal);
      let stopped = false;
      try {
        await keyWindow(window, signal);
        await assertTakesCommand(window, command, { menu: false, raised }, signal);
        const done = await sendKeys(window, step, signal, false);
        await afterCommand(window, command, signal);
        return done;
      } catch (error) {
        stopped = error instanceof ComputerError && error.code === "cancelled";
        throw error;
      } finally {
        // The person's app comes back, unless they went elsewhere meanwhile or are at work here.
        const front = await worker.call<AppInfo | null>("frontmost", {}).catch(() => null);
        if (
          !stopped &&
          !signal?.aborted &&
          before &&
          before.pid !== window.pid &&
          front?.pid === window.pid
        )
          await worker.call("activate", { pid: before.pid }).catch(() => undefined);
      }
    },
    // Cua lists only layer-0 windows; masking needs everything on screen, so the
    // window server's list gives order and geometry and Cua's adds titles (privacy settings).
    async onScreenWindows(signal) {
      const [all, titled] = await Promise.all([
        worker.call<ScreenWindow[]>("screenWindows", {}, signal),
        cua.onScreenWindows(signal),
      ]);
      const titles = new Map(titled.map((w) => [w.id, w.title]));
      return all.reverse().map(
        (w, z): WindowInfo => ({
          id: w.id,
          pid: w.pid,
          title: titles.get(w.id) ?? "",
          bounds: { x: w.x, y: w.y, width: w.width, height: w.height },
          onScreen: true,
          minimized: false,
          onCurrentSpace: true,
          layer: w.layer,
          z,
        }),
      );
    },
    async waitForSettle(window) {
      const id = windowNumber(window);
      if (
        !guard?.waitForSettle ||
        id === undefined ||
        window.minimized ||
        window.onCurrentSpace === false
      )
        return false;
      return guard.waitForSettle(window.pid, id);
    },
    async captureWindowImage(window, want, signal) {
      // The live capture shows what is on this display now: a window elsewhere would come out
      // empty, so those go straight to Cua, which captures the window's own surface.
      const windowId = Number(window.id);
      if (
        !guard?.captureImage ||
        window.minimized ||
        window.onCurrentSpace === false ||
        !Number.isSafeInteger(windowId) ||
        windowId <= 0
      )
        return undefined;
      const shot = await guard
        .captureImage({ pid: window.pid, windowId, ...want }, signal)
        .catch(() => undefined);
      // Anything less than the whole region shown (partly off the display, another Space, a
      // surface not drawn yet) or a flat colour is not vouched for: Cua captures it instead.
      if (!shot || shot.uniform || shot.coverage < MIN_LIVE_COVERAGE) return undefined;
      const { bytes, mimeType, width, height, region } = shot;
      return { bytes, mimeType, width, height, region };
    },
    async secureFrames(pid, window, signal) {
      // The native walk applies the helper's rules (window matching, what makes a scan
      // incomplete) in a tenth of the time; its answer is validated like the helper's, and
      // anything else — no module, an error, a timeout — falls back to the helper.
      const { id, ...helperWindow } = window ?? {};
      const numeric = Number(id);
      const native = await guard
        ?.secureFrames?.(
          pid,
          window && {
            ...helperWindow,
            ...(Number.isSafeInteger(numeric) && numeric > 0 ? { id: numeric } : {}),
          },
          signal,
        )
        .catch(() => undefined);
      signal?.throwIfAborted();
      const fast = native === undefined ? undefined : ScanSchema.safeParse(native);
      if (fast?.success) return fast.data;
      const result = ScanSchema.safeParse(
        await worker.call<unknown>(
          "secureFrames",
          { pid, maxNodes: 1500, budgetMs: 2500, ...(window ? { window: helperWindow } : {}) },
          signal,
        ),
      );
      if (!result.success) throw new ComputerError("driver_error", "secure_scan_invalid");
      return result.data;
    },
    async clipboardKinds(signal) {
      const result = ClipboardKindsSchema.safeParse(
        await worker.call<unknown>("clipboardKinds", {}, signal),
      );
      return result.success ? result.data : null;
    },
    async clipboardLook(signal) {
      const result = ClipboardLookSchema.safeParse(
        await worker.call<unknown>("clipboardLook", {}, signal),
      );
      return result.success ? result.data : null;
    },
    async pasteField(window, signal) {
      const result = PasteFieldSchema.safeParse(
        await worker.call<unknown>(
          "pasteField",
          { pid: window.pid, window: window.bounds },
          signal,
        ),
      );
      return result.success ? result.data : null;
    },
    async secureFocus(pid, at, signal) {
      const result = SecureFocusSchema.safeParse(
        await worker.call<unknown>("secureFocus", at ? { pid, x: at.x, y: at.y } : { pid }, signal),
      );
      // An answer the helper could not produce is no evidence about the field: fail closed.
      if (!result.success) return "unknown";
      const answer = result.data;
      if (answer.secure) return true;
      // A point speaks about the control the caller is acting on, also while the app
      // reports no focus — the element path needs that, since it types into the element itself.
      if (at && answer.hit) return false;
      // Free-form keys go to whatever really has the keyboard. Only a proven text input
      // may receive them; "not a password field" for an element this process cannot see (or for a
      // button, or for no focus at all) is not proof, and MAC2 measured keys landing in a
      // password field that way.
      return answer.focus === "text" ? false : "unknown";
    },
    async focusedInput(pid, signal) {
      const result = FocusedInputSchema.safeParse(
        await worker.call<unknown>("focusedInput", { pid }, signal),
      );
      return result.success ? result.data : null;
    },
    /**
     * WebKit carries out a new value as two edits, clearing and inserting, also in an empty field. A
     * page that moves the focus on at any change (code and date fields) then gets the text in its
     * next field, over what is there. One keyboard event over the selected old text is one edit, so
     * a value goes in as that; what does not fit follows once the field was seen to keep the focus.
     */
    async textField(window, frame, write, signal) {
      const head = write ? firstEvent(write.value) : "";
      if (!write?.token || !head) return undefined;
      const { was, value, token } = write;
      const at = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
      const field = pageText(window, at, token, value, signal);
      const ready = await field.ask("select", { was });
      if (!ready) return undefined;
      if (ready.status === "secure" || ready.status === "changed")
        return { status: ready.status, value: ready.value };
      if (ready.status === "unfocused")
        throw notDelivered("driver_error", "text_focus_not_confirmed");
      if (ready.status !== "selected")
        throw notDelivered("needs_foreground", "background_unsupported");
      await assertKeyboardFree(window, signal);
      field.begin(ready.value);
      await field.send(head, undefined, head === value);
      const unread = () => null;
      if (head === value) {
        const now = await field.ask("read", { was: ready.value }).catch(unread);
        return { status: "written", value: now?.value ?? "" };
      }
      await field.goOn(head, true);
      const done = await field.ask("write", { was: field.held, value }).catch(unread);
      if (done?.status === "unfocused") throw await field.movedOn(done);
      // Not read, or no longer what it was: the rest may be in or not.
      if (done?.status !== "written") throw field.incomplete();
      return { status: "written", value: done.value };
    },
    async focusedValue(window, signal, at) {
      const result = FocusedValueSchema.safeParse(
        await worker.call<unknown>(
          "focusedValue",
          { pid: window.pid, window: window.bounds, ...(at ? { at } : {}) },
          signal,
        ),
      );
      return result.success ? result.data : null;
    },
    session,
    async drain() {
      await Promise.all([cua.drain?.(), worker.drain?.()]);
    },
    async release() {
      try {
        await Promise.all([cua.release(), guard?.release()]);
      } finally {
        // Last, so that neither of them switches a tree on again; the worker does the asking.
        await trees.restore();
        await worker.release();
      }
    },
  };
}
