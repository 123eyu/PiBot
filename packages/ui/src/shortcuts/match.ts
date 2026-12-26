const PHYSICAL_SYMBOLS: Readonly<Record<string, string>> = {
  "/": "Slash",
  ",": "Comma",
  ".": "Period",
};

function physicalCode(key: string): string | undefined {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return PHYSICAL_SYMBOLS[key];
}

/**
 * Whether a keydown is the shortcut letter or symbol `key` ("n", "/") in the user's own layout.
 * `KeyboardEvent.code` names the physical US-QWERTY position, so on Dvorak ⌘N fired on the key
 * labelled B. The check is per key: when `event.key` is a printable ASCII character, it must be
 * `key`. Only when the pressed key types no printable ASCII character (a Cyrillic, Greek or Hebrew
 * letter, or a dead key) does it fall back to the physical position, as macOS menus do. Such layouts
 * still type ASCII punctuation on some keys, and those keys match by character.
 */
export function isShortcutKey(event: Pick<KeyboardEvent, "key" | "code">, key: string): boolean {
  const wanted = key.toLowerCase();
  const typed = event.key.length === 1 ? event.key.toLowerCase() : "";
  if (/^[\x21-\x7e]$/.test(typed)) return typed === wanted;
  const expected = physicalCode(wanted);
  return expected !== undefined && event.code === expected;
}

/**
 * Whether a keydown is ⌘/ (Ctrl+/). Many layouts type "/" with Shift (Shift+7 on German, Shift+:
 * on French AZERTY), so Shift is allowed when the key types "/". US-QWERTY types "?" for Shift+/,
 * so this does not take ⌘?. The unshifted physical Slash key also counts, unless it types a letter,
 * a digit or a zoom key ("-", "=", "+"): German puts "-" there and Dvorak puts "z".
 */
export function isSlashShortcut(event: Pick<KeyboardEvent, "key" | "code" | "shiftKey">): boolean {
  return (
    event.key === "/" ||
    (!event.shiftKey && event.code === "Slash" && !/^[a-z0-9=+-]$/i.test(event.key))
  );
}
