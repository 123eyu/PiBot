import { accessSync, constants } from "node:fs";

/**
 * The background process keeps every Bot browser tab in a window that is never shown. In a Wayland
 * session such a window is never drawn: no live picture, and screenshots time out (measured on
 * Ubuntu 24.04 with Electron 44.9). Through XWayland it draws as it does on X11, so this process
 * uses X11 when the session offers it; Pi Bot's own window stays on Wayland.
 *
 * Chromium exits when the X server it is told to use cannot be reached, so anything doubtful keeps
 * the default.
 */
export function backgroundOzonePlatform(
  env: Readonly<Record<string, string | undefined>>,
  argv: readonly string[],
  readable: (path: string) => boolean = canRead,
): "x11" | undefined {
  if (!env.WAYLAND_DISPLAY || argv.some((arg) => arg.startsWith("--ozone-platform"))) return;
  const display = /^(?:unix)?:(\d+)(?:\.\d+)?$/.exec(env.DISPLAY ?? "")?.[1];
  if (!display || !readable(`/tmp/.X11-unix/X${display}`)) return;
  if (env.XAUTHORITY && !readable(env.XAUTHORITY)) return;
  return "x11";
}

function canRead(path: string) {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    // Missing or not ours: the caller keeps Chromium's own choice.
    return false;
  }
}
