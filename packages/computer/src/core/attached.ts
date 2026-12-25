import type { Rect, WindowInfo } from "./types.ts";

/** How far the listed frame of a window may reach beyond what accessibility says, in points. */
export const SHADOW = 120;

/**
 * The listed window at a place accessibility names. It gives no window id, and the list can count
 * the shadow in: the smallest one around it that is not much larger, so never the window behind it.
 * Undefined when two of the same size are there.
 */
export function windowFor(
  windows: readonly WindowInfo[],
  { title, bounds }: { title: string; bounds: Rect },
) {
  const wanted = title.trim();
  const size = (w: WindowInfo) => w.bounds.width * w.bounds.height;
  const [first, second] = windows
    .filter(({ bounds: b, title: t }) => {
      const [left, top] = [bounds.x - b.x, bounds.y - b.y];
      const [right, bottom] = [b.width - bounds.width - left, b.height - bounds.height - top];
      return (
        [left, top, right, bottom].every((gap) => gap >= -2 && gap <= SHADOW) &&
        (!wanted || !t.trim() || t.trim() === wanted)
      );
    })
    .sort((a, b) => size(a) - size(b));
  return first && second && size(first) === size(second) ? undefined : first;
}

/** Whether a window could hang on another one: over it, and no wider. */
export const over = (w: WindowInfo, other: WindowInfo) =>
  w.id !== other.id &&
  w.bounds.width <= other.bounds.width + 2 * SHADOW &&
  w.bounds.x >= other.bounds.x - SHADOW &&
  w.bounds.x + w.bounds.width <= other.bounds.x + other.bounds.width + SHADOW &&
  w.bounds.y >= other.bounds.y - SHADOW &&
  w.bounds.y < other.bounds.y + other.bounds.height;

/** A window with the frames of the panels that hang on it, as the system tells it. */
export interface SheetHost {
  title: string;
  bounds: Rect;
  sheets: Rect[];
}

/**
 * The panels among the listed windows, each with the window it hangs on. A save panel is a window
 * to the window server, often named like its document, but only its document's tree holds it.
 */
export function attachedTo(windows: readonly WindowInfo[], hosts: readonly SheetHost[]) {
  const found = new Map<string, WindowInfo>();
  for (const host of hosts) {
    const on = windowFor(windows, host);
    if (!on) continue;
    for (const bounds of host.sheets) {
      const panel = windowFor(
        windows.filter((w) => w.id !== on.id),
        { title: "", bounds },
      );
      if (panel) found.set(panel.id, on);
    }
  }
  return found;
}
