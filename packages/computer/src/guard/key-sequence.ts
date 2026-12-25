import { notDelivered } from "../core/errors.ts";
import type { Platform } from "../core/types.ts";
import { normalizedKeys } from "./foreground.ts";

const MODIFIERS = new Set(["cmd", "ctrl", "alt", "shift", "fn"]);

/**
 * Keys that move, confirm or cancel but never insert a character a field would keep. Sent without
 * an element, they need no proof that a text box (or a password field) has the keyboard: the
 * free-form check exists for characters. B6 lost three turns to "space" on a focused button and
 * B4 two to "escape", each refused as focus_check_unavailable.
 */
const NAVIGATION = new Set([
  "esc",
  "return",
  "enter",
  "tab",
  "space",
  "up",
  "down",
  "left",
  "right",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "pageup",
  "pagedown",
  "home",
  "end",
]);

/** True when every key is a navigation key and none is a modifier (no shortcut hides in it). */
export function isNavigationCombo(combo: readonly string[] | undefined): boolean {
  if (!combo?.length) return false;
  return normalizedKeys(combo).every((key) => NAVIGATION.has(key));
}

const MOVEMENT = new Set([
  "up",
  "down",
  "left",
  "right",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "pageup",
  "pagedown",
  "home",
  "end",
]);
/** Modifiers that turn a movement key into a bigger move or a selection, never into text. */
const MOVEMENT_MODIFIERS: Readonly<Record<Platform, ReadonlySet<string>>> = {
  // Ctrl with an arrow switches Spaces or opens Mission Control on macOS: left out.
  darwin: new Set(["cmd", "alt", "shift"]),
  win32: new Set(["ctrl", "alt", "shift"]),
  linux: new Set(["ctrl", "alt", "shift"]),
};

/**
 * One movement key with modifiers that only enlarge the move (Option+Left: a word back;
 * Shift+End: select to the end; Ctrl+Right on Windows and Linux: a word on). None inserts a
 * character, so like plain navigation it needs no proof of which text box has the keyboard.
 * Command chords on macOS are covered by `isNonTextShortcut` (Cmd+Up, refused twice in F2 of a
 * bench batch); this adds the Option, Shift and, off macOS, Ctrl moves.
 */
export function isMovementChord(platform: Platform, combo: readonly string[] | undefined): boolean {
  if (!combo?.length) return false;
  const keys = normalizedKeys(combo);
  const plain = keys.filter((key) => !MODIFIERS.has(key));
  const modifiers = keys.filter((key) => MODIFIERS.has(key));
  return (
    plain.length === 1 &&
    MOVEMENT.has(plain[0] as string) &&
    modifiers.length > 0 &&
    modifiers.every((key) => MOVEMENT_MODIFIERS[platform].has(key))
  );
}

const CARET = new Set([...MOVEMENT, "esc", "tab", "return", "enter"]);
/** Shortcut letters and keys that change or remove text. Everything else leaves the text alone. */
const SHORTCUT_EDITS: Readonly<Record<Platform, { mod: string; keys: ReadonlySet<string> }>> = {
  darwin: { mod: "cmd", keys: new Set(["v", "x", "z", "backspace", "delete", "del"]) },
  win32: { mod: "ctrl", keys: new Set(["v", "x", "z", "y", "h", "backspace", "delete", "del"]) },
  linux: { mod: "ctrl", keys: new Set(["v", "x", "z", "y", "h", "backspace", "delete", "del"]) },
};
/** Control keys AppKit's text system edits with (kill, delete, transpose, open line, yank). */
const CONTROL_EDITS = new Set([
  "k",
  "h",
  "d",
  "t",
  "o",
  "y",
  "w",
  "u",
  "backspace",
  "delete",
  "del",
]);

/**
 * What a combo does to the text of the field that has the keyboard: "edit" changes it, "select"
 * takes all of it so that the next key replaces it, "none" moves, confirms, copies or runs a
 * command. Return is "none": it submits a form with the values that are there.
 */
export function comboEffect(
  platform: Platform,
  combo: readonly string[] | undefined,
): "edit" | "select" | "none" {
  if (!combo?.length) return "none";
  const keys = normalizedKeys(combo);
  const has = (key: string) => keys.includes(key);
  const plain = keys.filter((key) => !MODIFIERS.has(key));
  if (plain.every((key) => CARET.has(key) || /^f\d+$/.test(key))) return "none";
  const { mod, keys: edits } = SHORTCUT_EDITS[platform];
  if (has(mod)) {
    if (plain.includes("a")) return "select";
    return plain.some((key) => edits.has(key)) ? "edit" : "none";
  }
  if (platform === "darwin" && has("ctrl"))
    return plain.some((key) => CONTROL_EDITS.has(key)) ? "edit" : "none";
  if (platform !== "darwin" && has("alt")) return "none";
  // Characters, space, Backspace and Delete, with or without Shift (Option types on macOS).
  return "edit";
}

/** Most key presses one keys call sends: 5 keys × repeat, bounded like a typed string. */
const MAX_PRESSES = 100;

/**
 * The presses one combo stands for. Modifiers with one key are one chord (["cmd","s"]); keys
 * without a modifier are pressed one after another (["tab","tab","space"]), which the model
 * already sends that way — B5 tried ["pageup","pageup","pageup","pageup","left"] and fell back
 * to one call per key. Modifiers with several keys stay refused: which key they apply to is a
 * guess. `repeat` presses the whole list again (a slider 20 steps right is one call).
 */
export function keyPresses(combo: readonly string[], repeat = 1): string[][] {
  const keys = normalizedKeys(combo);
  const modifiers = keys.filter((key) => MODIFIERS.has(key));
  const plain = keys.filter((key) => !MODIFIERS.has(key));
  if (plain.length === 0 || (modifiers.length > 0 && plain.length !== 1))
    throw notDelivered("driver_error", "combo_needs_one_key");
  const once = modifiers.length > 0 ? [[...modifiers, ...plain]] : plain.map((key) => [key]);
  const times = Math.max(1, Math.floor(repeat));
  if (once.length * times > MAX_PRESSES) throw notDelivered("driver_error", "too_many_key_presses");
  return Array.from({ length: times }, () => once).flat();
}

/** Whether a sequence edits after a tab: by then the keyboard is in a field nobody has checked. */
export function editsAfterTab(
  platform: Platform,
  combo: readonly string[] | undefined,
  repeat?: number,
): boolean {
  const presses = keyPresses(combo ?? ["tab"], repeat).map((keys) => keys.join("+"));
  const tab = presses.indexOf("tab");
  return tab >= 0 && presses.slice(tab).some((key) => comboEffect(platform, [key]) === "edit");
}
