import type { WindowInfo } from "./types.ts";

export function offscreenDetail(window: WindowInfo): string | undefined {
  if (window.minimized) return "window_minimized_restore_or_open_a_window";
  if (!window.onCurrentSpace) return "window_on_other_space_or_full_screen";
  if (!window.onScreen) return "window_hidden_or_closed_open_a_window";
  return undefined;
}
