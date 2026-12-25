// The native input guard's form of Pi Bot's steps, and how Windows and Linux use the guard.
// macOS has its own wiring in mac.ts (its JXA worker, Spaces); the step mappers are shared.
import { ComputerError, deliveryUnknown, keyAfterText, notDelivered } from "../core/errors.ts";
import type {
  ComputerDriver,
  KeysStep,
  MeantElement,
  NativeInputAction,
  NativeInputGuard,
  Platform,
  PointerStep,
  WindowInfo,
} from "../core/types.ts";
import { assertAppShortcut } from "../guard/foreground.ts";
import { keyPresses } from "../guard/key-sequence.ts";
import { outsideAscii, textRefused } from "./linux-text.ts";
import { OTHER_ELEMENT, PERSON_CAME, partIn, sentForUs } from "./native-input.ts";
import { COMBO_LOST } from "./win-combo-route.ts";

/** Up to this length the driver types a text for a named field alone (Windows, see `longText`). */
const SHORT_TEXT = 32;
/** What the driver types of a longer one: one piece of its own, after a look at the focus. */
const DRIVER_PIECE = 16;
/** The guard takes no more actions than this in one batch, and one batch has to do. */
const MOST_ACTIONS = 16;

/**
 * What a model can leave at the end of a text by mistake, and the driver takes off (its
 * `strip_trailing_agent_protocol_tags`): it has to see the end of the text, and never one of these
 * at the end of a part, where it belongs to the text.
 */
const STRAY_TAG =
  /<\/(?:(?:antml:)?(?:parameter|invoke|function_calls)|text|function_call|tool_use|tool_call)>\s*$/i;

/** `text` in pieces of about `size` UTF-16 units; no emoji and no line break is cut in two. */
export function textPieces(text: string, size: number): string[] {
  const pieces: string[] = [];
  let piece = "";
  for (const { segment } of new Intl.Segmenter("und", { granularity: "grapheme" }).segment(text)) {
    if (piece && piece.length + segment.length > size) {
      pieces.push(piece);
      piece = "";
    }
    piece += segment;
  }
  return piece ? [...pieces, piece] : pieces;
}

/** The guard's form of a foreground coordinate step. */
export function nativeActions(step: PointerStep): NativeInputAction[] | undefined {
  const { x, y } = step.at;
  switch (step.kind) {
    case "click":
      return [{ type: "click", x, y, button: "left", count: 1 }];
    case "doubleClick":
      return [{ type: "click", x, y, button: "left", count: 2 }];
    case "rightClick":
      return [{ type: "click", x, y, button: "right", count: 1 }];
    case "drag":
      return step.to ? [{ type: "drag", from: step.at, to: step.to }] : undefined;
    case "move":
      return [{ type: "move", x, y }];
    case "scroll": {
      const dx = step.dx ?? 0,
        dy = step.dy ?? 0;
      const vertical = Math.abs(dy) >= Math.abs(dx);
      const amount = Math.max(1, Math.min(50, Math.abs(vertical ? dy : dx) || 3));
      // Same direction rule as the Cua path; the engine's positive dy scrolls down like Cua's.
      return [
        vertical
          ? { type: "scroll", x, y, dx: 0, dy: dy < 0 ? -amount : amount }
          : { type: "scroll", x, y, dx: dx < 0 ? -amount : amount, dy: 0 },
      ];
    }
    default:
      return undefined;
  }
}

// fn and super stay on Cua everywhere; del is ambiguous on macOS (Backspace or forward delete).
const NATIVE_KEYS: Readonly<Record<string, string>> = {
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  esc: "Escape",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  up: "ArrowUp",
  arrowup: "ArrowUp",
  down: "ArrowDown",
  arrowdown: "ArrowDown",
  left: "ArrowLeft",
  arrowleft: "ArrowLeft",
  right: "ArrowRight",
  arrowright: "ArrowRight",
  f1: "F1",
  f2: "F2",
  f3: "F3",
  f4: "F4",
  f5: "F5",
  f6: "F6",
  f7: "F7",
  f8: "F8",
  f9: "F9",
  f10: "F10",
  f11: "F11",
  f12: "F12",
};
// Windows and Linux keyboards name forward delete and insert plainly.
const PC_KEYS: Readonly<Record<string, string>> = { del: "Delete", insert: "Insert" };

function nativeKey(raw: string, platform: Platform): string | undefined {
  if (Object.hasOwn(NATIVE_KEYS, raw)) return NATIVE_KEYS[raw];
  if (platform !== "darwin" && Object.hasOwn(PC_KEYS, raw)) return PC_KEYS[raw];
  if (
    raw.length === 1 &&
    ((raw >= "a" && raw <= "z") || (raw >= "0" && raw <= "9") || "-=[]\\;',./`".includes(raw))
  )
    return raw;
  return undefined;
}

/** The guard's form of a foreground free-form keys step; returns undefined to stay on Cua. */
export function nativeKeys(
  step: KeysStep,
  platform: Platform = "darwin",
): NativeInputAction[] | undefined {
  const actions: NativeInputAction[] = [];
  if (step.text !== undefined) {
    if (step.text.length === 0) return undefined;
    actions.push({ type: "type", text: step.text });
  }
  if (step.combo) {
    let presses: string[][];
    try {
      presses = keyPresses(step.combo, step.repeat);
    } catch {
      // The Cua path words the refusal.
      return undefined;
    }
    for (const keys of presses) {
      const modifiers: { shift?: boolean; control?: boolean; alt?: boolean; meta?: boolean } = {};
      let key: string | undefined;
      for (const entry of keys) {
        if (entry === "cmd") modifiers.meta = true;
        else if (entry === "ctrl") modifiers.control = true;
        else if (entry === "alt") modifiers.alt = true;
        else if (entry === "shift") modifiers.shift = true;
        // fn has no guard form; the whole step stays on Cua.
        else if (entry === "fn") return undefined;
        else key = nativeKey(entry, platform);
      }
      if (!key) return undefined;
      actions.push({ type: "key", key, modifiers });
    }
  }
  return actions.length > 0 ? actions : undefined;
}

/**
 * The error for a long text that stopped with `typed` characters sent. More are: the guard
 * reports the pieces it finished, not how far it came in the one it stopped in.
 */
function stoppedText(
  error: unknown,
  typed: number,
  first: string,
  text: string,
  signal?: AbortSignal,
): unknown {
  const known = error instanceof ComputerError ? error : undefined;
  if (typed === 0) {
    // The driver's own failure, which counted only the part it had been given.
    const part = known?.detail?.replace(
      new RegExp(`(at least \\d+ of) ${first.length}\\b`),
      `$1 ${text.length}`,
    );
    if (!known || part === known.detail) return error;
    return new ComputerError(
      known.code,
      part,
      known.diagnostic,
      known.choices,
      known.recovery,
      known.disposition,
    );
  }
  const came = known?.detail === "user_took_over";
  // The driver does not look out for the person: they may have gone elsewhere while it typed the
  // start. After that it is at most the last character that went where they did.
  const sure = !came ? typed : typed === first.length ? 0 : typed - 1;
  return deliveryUnknown(
    came || signal?.aborted ? "cancelled" : (known?.code ?? "driver_error"),
    partIn(came ? PERSON_CAME : "type_text_incomplete", sure, text.length),
    known?.diagnostic ?? known?.detail,
  );
}

/**
 * Windows and Linux (X11) with the native input guard. Cua keeps the element path and its
 * window-targeted background input (on Windows that reaches occluded windows without moving
 * the pointer); the guard adds what Cua cannot do there:
 * - foreground pointer steps (Cua answers "foreground_occlusion_check_unavailable") and free-form
 *   keys as tagged input, checked at injection time against the window under each point, the
 *   front window and password fields, and stopped by the person's own input;
 * - borrowing the foreground for one step instead of raising the window for good: the window
 *   comes forward, the step runs, the person's app and pointer go back;
 * - background clicks through UI Automation (Windows) or AT-SPI (Linux) first, Cua's when the
 *   engine refuses; other background steps the other way round; and background text into the
 *   field the engine focused, where Cua's text does not arrive (Notepad) or cannot be sent
 *   (Linux, which also loses non-ASCII characters through Cua).
 * Without a ready guard every step goes to the platform driver as before.
 *
 * The engine addresses windows by the process that owns them, so a frame-hosted store app's
 * steps go to ApplicationFrameHost (`hostPid`), as Cua's do. Points need no conversion: Cua's
 * window frames are physical virtual-desktop pixels on Windows and X11 root pixels on Linux,
 * which is what the engine takes.
 */
export function withNativeInput(
  driver: ComputerDriver,
  inputGuard: NativeInputGuard | undefined,
): ComputerDriver {
  if (!inputGuard) return driver;
  const guard = inputGuard;
  const platform = driver.platform;
  /** HWNDs and X11 window ids fit the engine's u32 window ids. */
  const engineWindow = (window: WindowInfo) => {
    const id = Number(window.id);
    return Number.isSafeInteger(id) && id > 0 && id <= 0xffff_ffff ? id : undefined;
  };
  const enginePid = (window: WindowInfo) => window.hostPid ?? window.pid;

  async function canBorrow(window: WindowInfo, signal?: AbortSignal) {
    // A minimized window needs the platform's restore; the borrow only activates.
    if (!guard.runBorrowed || window.minimized || engineWindow(window) === undefined) return false;
    return (await guard.ready(signal)) && guard.supports?.("borrow") === true;
  }

  async function borrowed(
    window: WindowInfo,
    actions: NativeInputAction[],
    step: PointerStep | KeysStep,
    signal?: AbortSignal,
  ) {
    const id = engineWindow(window);
    if (!guard.runBorrowed || id === undefined)
      throw new ComputerError("driver_error", "native_borrow_unavailable");
    const runBorrowed = guard.runBorrowed.bind(guard);
    const once = () => runBorrowed(enginePid(window), id, actions, signal);
    const run = async () => {
      try {
        return await once();
      } catch (error) {
        // The engine gives the window a moment to come forward, then lets the point check
        // decide; a window still being raised can lose that race. Nothing was sent: retry once.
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

  async function inBackground(
    window: WindowInfo,
    actions: NativeInputAction[] | undefined,
    signal?: AbortSignal,
    meant?: MeantElement,
  ) {
    const id = engineWindow(window);
    if (
      !actions ||
      id === undefined ||
      !guard.runBackground ||
      !(await guard.ready(signal)) ||
      guard.supports?.("background") !== true
    )
      throw new ComputerError("needs_foreground", "background_unsupported");
    await guard.runBackground(enginePid(window), id, actions, signal, meant);
    return "background" as const;
  }

  /** Whether a background batch reaches the engine at all (not refused before it). */
  async function engineRuns(signal?: AbortSignal) {
    return (
      !!guard.runBackground &&
      guard.supports?.("background") === true &&
      (await guard.ready(signal))
    );
  }

  /** Text spliced into the field through accessibility and read back (see mac.ts). */
  async function textInBackground(window: WindowInfo, step: KeysStep, signal?: AbortSignal) {
    if (step.text === undefined || step.combo || (step.elementToken !== undefined && !step.at))
      throw new ComputerError("needs_foreground", "background_unsupported");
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
      // Only the focus went through: the element takes no text this way.
      if (error instanceof ComputerError && error.detail === "native_background_partial")
        throw new ComputerError("needs_foreground", "background_unsupported");
      throw error;
    }
  }

  /** A foreground step on a window the caller has already brought forward. */
  async function inFront(
    window: WindowInfo,
    actions: NativeInputAction[],
    step: PointerStep | KeysStep,
    signal?: AbortSignal,
  ) {
    const run = () => guard.run(enginePid(window), actions, signal);
    await (step.inject ? step.inject(run) : run());
    return "foreground" as const;
  }

  /**
   * A long text for a named field in front, on Windows. The driver looks at the field only before
   * its first key and never for the person: they press Tab, and the rest of the text replaces what
   * the next field holds. So it types the start, which gives the field the keyboard and proves it,
   * and the guard types on: it asks before each character whether the person has come. False when
   * the guard cannot; nothing was sent then.
   */
  async function longText(window: WindowInfo, step: KeysStep, signal?: AbortSignal) {
    const { text = "", combo, repeat, seen: _whole, ...named } = step;
    const id = engineWindow(window);
    if (
      platform !== "win32" ||
      step.elementToken === undefined ||
      text.length <= SHORT_TEXT ||
      id === undefined ||
      !guard.typeOn ||
      !(await guard.ready(signal)) ||
      guard.supports?.("typeOn") !== true
    )
      return false;
    const [first = ""] = textPieces(text, DRIVER_PIECE);
    if (STRAY_TAG.test(text) || STRAY_TAG.test(first)) return false;
    const rest = text.slice(first.length);
    // Pieces grow by a character that is not cut, so there is room for one more than counted.
    const size = Math.max(SHORT_TEXT, Math.ceil(rest.length / (MOST_ACTIONS / 2)));
    const pieces = textPieces(rest, size);
    if (pieces.length === 0 || pieces.length > MOST_ACTIONS) return false;
    assertAppShortcut(platform, combo);
    let typed = 0;
    /** Input since here either stopped the text or came after it, before the shortcut. */
    let began: number | undefined;
    try {
      const done = await guard.typeOn(
        enginePid(window),
        id,
        async () => {
          began = performance.now();
          await driver.keys(window, { ...named, text: first }, signal);
          typed = first.length;
        },
        pieces.map((piece) => ({ type: "type" as const, text: piece })),
        {
          ...(signal ? { signal } : {}),
          ...(step.inject ? { inject: step.inject } : {}),
          ran: (count) => {
            typed += pieces.slice(0, count).join("").length;
          },
        },
      );
      if (!done) return false;
    } catch (error) {
      throw stoppedText(error, typed, first, text, signal);
    }
    if (!combo) return true;
    try {
      const press = { ...named, combo, ...(repeat === undefined ? {} : { repeat }) };
      await driver.keys(window, sentForUs(guard, press, began), signal);
    } catch (error) {
      if (!(error instanceof ComputerError) || error.detail === PERSON_CAME) throw error;
      // The text is in: the step as a whole must not be sent again.
      throw keyAfterText(error);
    }
    return true;
  }

  const otherElement = (error: unknown) =>
    error instanceof ComputerError && error.detail === OTHER_ELEMENT;

  const refusedByCua = (error: unknown) =>
    error instanceof ComputerError &&
    error.code === "needs_foreground" &&
    (error.disposition?.delivered ?? "no") === "no";

  /**
   * Windows whose text field the engine focused with its own background click. Its background
   * typing goes into the field its last click focused, not into a keyboard focus it can ask
   * for (a window behind others reports none), so free text goes there only while no other
   * click or shortcut on the window can have moved the focus since.
   */
  const engineFocused = new Set<string>();

  return {
    ...driver,
    async session(signal) {
      const [base, human] = await Promise.all([
        driver.session(signal),
        // The OS idle clock counts the engine's own SendInput / XTEST events as input; the
        // guard's clock does not. Without an answer the system clock decides, as before.
        guard.humanIdleSeconds(signal).catch(() => undefined),
      ]);
      return human === undefined ? base : { ...base, hidIdleSeconds: human };
    },
    borrowsForeground: canBorrow,
    async pointer(window, step, signal) {
      engineFocused.delete(window.id);
      if (step.delivery !== "foreground" && step.kind === "click") {
        // The engine's click first: on a text field it focuses the field (UI Automation /
        // AT-SPI) and remembers it, so the background text that usually follows can go in; on
        // a control it presses it. Cua's posted click reports success on Notepad's editor
        // without the typing after it arriving. Refused before anything is sent: Cua's click.
        try {
          const done = await inBackground(window, nativeActions(step), signal);
          engineFocused.add(window.id);
          return done;
        } catch (error) {
          if (!refusedByCua(error)) throw error;
        }
        return driver.pointer(window, step, signal);
      }
      if (step.delivery === "foreground") {
        const native = nativeActions(step);
        if (native && (await canBorrow(window, signal)))
          return borrowed(window, native, step, signal);
        // The caller raised the window for this step (a minimized one, or a guard that
        // cannot borrow); the engine still refuses a point that lands on another window.
        if (native && (await guard.ready(signal))) return inFront(window, native, step, signal);
        return driver.pointer(window, step, signal);
      }
      try {
        return await driver.pointer(window, step, signal);
      } catch (error) {
        if (!refusedByCua(error)) throw error;
        // A double click or hover has no accessibility form; asking would only cost a tree walk.
        const actions =
          step.kind === "doubleClick" || step.kind === "move" ? undefined : nativeActions(step);
        return inBackground(window, actions, signal);
      }
    },
    async keys(window, step, signal) {
      if (step.atCaret && step.at && platform === "linux" && outsideAscii(step.text)) {
        // The driver has no keys for these characters, the engine has: the field gets the focus,
        // without a click that would move its caret, and then they go to where the caret is.
        const { elementToken: _named, ...free } = step;
        const typed = nativeKeys(free, platform);
        if (!typed || step.delivery !== "foreground") throw textRefused();
        assertAppShortcut(platform, step.combo);
        const { x, y } = step.at;
        await inBackground(
          window,
          [{ type: "click", x, y, button: "left", count: 1 }],
          signal,
          // What the field holds does not matter where the caret stays.
          step.meant && { frame: step.meant.frame },
        ).catch((error: unknown) => {
          // Read again, the same place would be refused again.
          throw otherElement(error) ? textRefused() : error;
        });
        return (await canBorrow(window, signal))
          ? borrowed(window, typed, step, signal)
          : inFront(window, typed, step, signal);
      }
      const native =
        step.delivery === "foreground" && step.elementToken === undefined
          ? nativeKeys(step, platform)
          : undefined;
      if (native && (await canBorrow(window, signal))) {
        // Same system-shortcut refusal as the Cua path, before anything is sent.
        assertAppShortcut(platform, step.combo);
        return borrowed(window, native, step, signal);
      }
      if (step.combo) engineFocused.delete(window.id);
      if (step.delivery !== "foreground") {
        // Free text into the field the engine's own click focused: Cua's window-targeted keys
        // report success on Notepad's editor and nothing arrives. On Linux Cua cannot type in
        // the background at all (it needs /dev/uinput, and drops non-ASCII text), so the
        // engine goes first there for text into an element too (its click, then the text).
        const freeText = step.text !== undefined && !step.combo && step.elementToken === undefined;
        const linuxText = platform === "linux" && step.text !== undefined && !step.combo && step.at;
        let elsewhere = false;
        if ((freeText && engineFocused.has(window.id)) || linuxText) {
          try {
            return await textInBackground(window, step, signal);
          } catch (error) {
            if (!refusedByCua(error)) throw error;
            // The engine reached the field and refused: a Firefox page answers AT-SPI's text
            // edits with success and keeps its old text, and so does Cua's element text, which
            // then reports a success that typed nothing. The step needs the foreground.
            // Another element is at that place: the driver finds this one by its id instead.
            elsewhere = otherElement(error);
            if (!elsewhere && linuxText && (await engineRuns(signal))) {
              // The step in front would refuse this text too: the person is not asked for nothing.
              if (outsideAscii(step.text)) throw textRefused();
              throw error;
            }
          }
        }
        try {
          return await driver.keys(window, step, signal);
        } catch (error) {
          if (!refusedByCua(error)) throw error;
          // The engine has no other way for it, and the reason has to reach the run.
          if (error instanceof ComputerError && error.detail === COMBO_LOST) throw error;
          // Without a click of its own the engine's text could land in a field focused before.
          if (elsewhere || (freeText && !engineFocused.has(window.id)))
            throw new ComputerError("needs_foreground", "background_unsupported");
          return textInBackground(window, step, signal);
        }
      }
      if (native && (await guard.ready(signal))) {
        assertAppShortcut(platform, step.combo);
        return inFront(window, native, step, signal);
      }
      if (await longText(window, step, signal)) return "foreground";
      return driver.keys(window, sentForUs(guard, step), signal);
    },
    async release() {
      await Promise.all([driver.release(), guard.release()]);
    },
  };
}
