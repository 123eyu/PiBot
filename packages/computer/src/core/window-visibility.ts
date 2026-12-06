import type { Platform, WindowInfo } from "./types.ts";

export function offscreenDetail(window: WindowInfo): string | undefined {
  if (window.minimized) return "window_minimized_restore_or_open_a_window";
  if (!window.onCurrentSpace) return "window_on_other_space_or_full_screen";
  if (!window.onScreen) return "window_hidden_or_closed_open_a_window";
  return undefined;
}

/**
 * The offscreen detail when input cannot reach the window at all, checked before anything is
 * sent. macOS refuses any offscreen window. Windows refuses any minimized window: a minimized
 * store app (frame-hosted) is suspended, and Cua refuses input into a minimized classic window
 * itself ("input would miss") while its tree still reads, with every element parked near
 * (-32000, -32000) where nothing can be clicked. Refusing here, before the tree read, gives both
 * kinds the same bring-to-front flow. Linux keeps sending to a minimized window, which its
 * toolkits accept in the background.
 */
export function unreachableDetail(platform: Platform, window: WindowInfo): string | undefined {
  if (platform === "darwin") return offscreenDetail(window);
  if (platform === "win32") return window.minimized ? offscreenDetail(window) : undefined;
  return undefined;
}
