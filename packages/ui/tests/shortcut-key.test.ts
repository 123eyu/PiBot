import { describe, expect, it } from "vitest";
import { isShortcutKey, isSlashShortcut } from "../src/shortcuts/match.ts";

describe("isShortcutKey", () => {
  it("matches the letter the layout types, not the US-QWERTY position", () => {
    // Dvorak: the key labelled N sits where QWERTY has L, and B sits where QWERTY has N.
    expect(isShortcutKey({ key: "n", code: "KeyL" }, "n")).toBe(true);
    expect(isShortcutKey({ key: "b", code: "KeyN" }, "n")).toBe(false);
  });

  it("ignores case, so Shift shortcuts match", () => {
    expect(isShortcutKey({ key: "E", code: "KeyE" }, "e")).toBe(true);
  });

  it("matches symbols by the character typed", () => {
    expect(isShortcutKey({ key: "/", code: "Slash" }, "/")).toBe(true);
    // AZERTY types ":" on the US-QWERTY "." position.
    expect(isShortcutKey({ key: ":", code: "Period" }, ".")).toBe(false);
  });

  it("falls back to the physical key on layouts without Latin letters", () => {
    expect(isShortcutKey({ key: "т", code: "KeyN" }, "n")).toBe(true);
    expect(isShortcutKey({ key: "т", code: "KeyK" }, "n")).toBe(false);
    expect(isShortcutKey({ key: "Dead", code: "KeyN" }, "n")).toBe(true);
  });

  it("does not match a key with no physical position when the event has no code", () => {
    const synthetic = { key: "Dead" } as Pick<KeyboardEvent, "key" | "code">;
    expect(isShortcutKey(synthetic, "?")).toBe(false);
  });
});

describe("isSlashShortcut", () => {
  const press = (key: string, code: string, shiftKey = false) => ({ key, code, shiftKey });

  it("matches / on US-QWERTY but not Shift+/ (?)", () => {
    expect(isSlashShortcut(press("/", "Slash"))).toBe(true);
    expect(isSlashShortcut(press("?", "Slash", true))).toBe(false);
  });

  it("matches / on Dvorak and leaves the physical Slash key to undo (z)", () => {
    expect(isSlashShortcut(press("/", "BracketLeft"))).toBe(true);
    expect(isSlashShortcut(press("z", "Slash"))).toBe(false);
  });

  it("matches Shift+7 on German and leaves the physical Slash key to zoom out (-)", () => {
    expect(isSlashShortcut(press("/", "Digit7", true))).toBe(true);
    expect(isSlashShortcut(press("-", "Slash"))).toBe(false);
  });

  it("matches Shift+: and the physical Slash key (!) on AZERTY, but not zoom in (=)", () => {
    expect(isSlashShortcut(press("/", "Period", true))).toBe(true);
    expect(isSlashShortcut(press("!", "Slash"))).toBe(true);
    expect(isSlashShortcut(press("=", "Slash"))).toBe(false);
  });

  it("matches the physical Slash key on Russian PC, which types .", () => {
    expect(isSlashShortcut(press(".", "Slash"))).toBe(true);
    expect(isSlashShortcut(press(",", "Slash", true))).toBe(false);
  });
});
