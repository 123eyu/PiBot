export interface Shortcut {
  /** The key name as reported by KeyboardEvent.key, or a printable character. */
  key: string;
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
  control?: boolean;
}

const DISPLAY_KEYS: Readonly<Record<string, string>> = {
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  Enter: "↵",
  Escape: "Esc",
  " ": "Space",
  "-": "−",
};

type Modifier = "Control" | "Alt" | "Meta" | "Shift";

function modifierNames(shortcut: Shortcut, mac: boolean) {
  const modifiers: Modifier[] = [];
  if (shortcut.control || (shortcut.mod && !mac)) modifiers.push("Control");
  if (shortcut.alt) modifiers.push("Alt");
  if (shortcut.mod && mac) modifiers.push("Meta");
  if (shortcut.shift) modifiers.push("Shift");
  return modifiers;
}

const MAC_MODIFIERS: Readonly<Record<Modifier, string>> = {
  Control: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Meta: "⌘",
};

export function formatShortcut(
  shortcut: Shortcut,
  platform: string | undefined,
  surface?: "window",
): string;
export function formatShortcut(
  shortcut: Shortcut,
  platform: string | undefined,
  surface: "tray",
): string | undefined;
export function formatShortcut(
  shortcut: Shortcut,
  platform: string | undefined,
  surface: "window" | "tray" = "window",
): string | undefined {
  const mac = platform === "darwin";
  const { key, mod, control, shift, alt } = shortcut;
  if (
    surface === "tray" &&
    !(mac && mod && !control && !shift && !alt && key.toUpperCase() === "Q")
  )
    return undefined;

  const modifiers = modifierNames(shortcut, mac);
  const keyLabel = DISPLAY_KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  if (mac) return modifiers.map((modifier) => MAC_MODIFIERS[modifier]).join("") + keyLabel;
  return [
    ...modifiers.map((modifier) => (modifier === "Control" ? "Ctrl" : modifier)),
    keyLabel,
  ].join("+");
}

export function shortcutAriaKeys(shortcut: Shortcut, platform: string | undefined): string {
  const { key } = shortcut;
  const ariaKey =
    key === "+" ? "Plus" : key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key;
  return [...modifierNames(shortcut, platform === "darwin"), ariaKey].join("+");
}
