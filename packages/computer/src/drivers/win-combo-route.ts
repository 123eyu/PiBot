// Decide on Windows whether a key combination may go to a window in the background.
import { win32 } from "node:path";
import { notDelivered } from "../core/errors.ts";
import { assertAppShortcut, normalizedKeys } from "../guard/foreground.ts";

/** What Windows says about one window. */
export interface WindowKind {
  className: string;
  /** Image path of the process that owns the window, when Windows lets us read it. */
  program?: string;
  /** A window below it hosts the content of a modern (XAML) app. */
  modern: boolean;
  /** This very window has the foreground now. */
  front: boolean;
}

const MODERN_CLASSES = new Set([
  "ApplicationFrameWindow",
  "WinUIDesktopWin32WindowClass",
  "Windows.UI.Core.CoreWindow",
  "Microsoft.UI.Content.DesktopChildSiteBridge",
]);
const MODERN_PROGRAMS = new Set([
  "calculatorapp.exe",
  "calc.exe",
  "applicationframehost.exe",
  "photos.exe",
  "systemsettings.exe",
]);
const programName = (path: string | undefined) => win32.basename(path ?? "").toLowerCase();

/**
 * The driver sends background keys as window messages. They do not change the key state an app asks
 * Windows for, so the app sees the key without Ctrl, Alt or Shift: Ctrl+S types an "s", Ctrl+A
 * replaces a selection with an "a", Shift+Tab goes forward. Only these kinds of windows are given a
 * combination in the background; any other gets nothing. Keep it to what was seen to work.
 */
const ROUTES: readonly { kind: string; is(window: WindowKind): boolean }[] = [
  // No messages are sent to these: the driver presses the control that names the shortcut, or
  // refuses. The names are the driver's own, so that both always mean the same windows.
  {
    kind: "modern app",
    is: ({ className, program, modern }) =>
      MODERN_CLASSES.has(className) ||
      MODERN_PROGRAMS.has(programName(program)) ||
      (programName(program) === "notepad.exe" &&
        (modern || /[\\/]windowsapps[\\/]/i.test(program ?? ""))),
  },
  // The driver refuses every combination for these before it sends anything.
  {
    kind: "refused by the driver",
    is: ({ className }) =>
      /^(?:Chrome_WidgetWin_|CefBrowser|SAL|TkTopLevel(?:$|\.))/.test(className),
  },
  // Kinds measured to take combinations sent as messages: none so far. WinForms was measured and takes
  // none, in front or behind: there Ctrl+S, B and A even typed their letter into the text.
];
/** The answer to a combination that would lose its modifier; the run explains it to the model. */
export const COMBO_LOST = "combo_lost_in_background";

const HELD = new Set(["ctrl", "alt", "shift", "super", "cmd", "fn"]);
/** A key pressed while another is held; single keys, one after another too, are none. */
export const isHeldCombo = (combo: readonly string[] | undefined) => {
  const keys = normalizedKeys(combo ?? []);
  return keys.length > 1 && keys.some((key) => HELD.has(key));
};

/**
 * Called before anything of a background step is sent, its text included. A window that is in front
 * already is no exception: real keys use the person's keyboard, and that is asked first. A kind
 * that could not be read is not one of the known ones.
 */
export async function assertComboArrives(
  combo: readonly string[] | undefined,
  kindOf: () => Promise<WindowKind | undefined>,
) {
  if (!isHeldCombo(combo)) return;
  const kind = await kindOf();
  if (kind && ROUTES.some((route) => route.is(kind))) return;
  // The foreground would not take these either, so nobody is asked for it.
  assertAppShortcut("win32", combo);
  throw notDelivered("needs_foreground", COMBO_LOST);
}
