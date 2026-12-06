import type { Platform, WindowInfo } from "./types.ts";

export function offscreenDetail(window: WindowInfo): string | undefined {
  if (window.minimized) return "window_minimized_restore_or_open_a_window";
  if (!window.onCurrentSpace) return "window_on_other_space_or_full_screen";
  if (!window.onScreen) return "window_hidden_or_closed_open_a_window";
  return undefined;
}

/**
 * The offscreen detail when input cannot reach the window at all, checked before anything is
 * sent. macOS refuses any offscreen window; elsewhere a minimized window still takes background
 * input, except a minimized store app on Windows (frame-hosted), which is suspended.
 */
export function unreachableDetail(platform: Platform, window: WindowInfo): string | undefined {
  if (platform === "darwin") return offscreenDetail(window);
  return window.minimized && window.hostPid !== undefined ? offscreenDetail(window) : undefined;
}
