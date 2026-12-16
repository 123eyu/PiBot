import { ComputerError } from "../core/errors.ts";
import type { ComputerDriver, SessionState } from "../core/types.ts";
import type { Cua } from "../cua/loader.ts";
import { createCuaComputerDriver } from "./cua-driver.ts";
import { linuxInstalledApps, linuxRunningApps } from "./linux-apps.ts";

/**
 * Linux (X11 + AT-SPI): Cua's element path works; background keyboard input needs
 * /dev/uinput and Cua's typed text loses non-ASCII characters ("cua-linux 测试" arrived
 * as "cua-linux"). Until there is a fallback (setValue or clipboard paste), non-ASCII text is
 * refused instead of being typed partially. In a Wayland session Cua sees no window of an ordinary
 * app (measured on Ubuntu 24.04), so computer use is reported as unavailable there instead of
 * failing one step later.
 */
export function createLinuxDriver(options: {
  load(): Promise<Cua>;
  session(signal?: AbortSignal): Promise<SessionState>;
  timeoutMs?: number;
  wayland?: boolean;
}): ComputerDriver {
  const cua = createCuaComputerDriver({
    platform: "linux",
    load: options.load,
    timeoutMs: options.timeoutMs,
    features: {
      backgroundClick: true,
      backgroundDrag: false,
      backgroundKeys: false,
      secureTree: true,
    },
    // The .desktop id when Cua reports one (same id as app_blocklist.app_id), else the name.
    appId: (app) => app.bundleId ?? app.name,
    session: options.session,
  });
  const base = cua.driver;
  const rows = async (signal?: AbortSignal) => {
    if (options.wayland) throw new ComputerError("unsupported", "wayland_session");
    return (await (await cua.cua()).listApps(signal)).apps;
  };
  const driver: ComputerDriver = {
    ...base,
    async unavailableReason(signal) {
      return options.wayland ? "wayland_session" : base.unavailableReason(signal);
    },
    async listApps(signal) {
      const listed = await rows(signal);
      const { windows } = await (await cua.cua()).listWindows({ onScreenOnly: false }, signal);
      return linuxRunningApps(listed, new Set(windows.map((window) => window.pid ?? 0)));
    },
    async installedApps(limit, signal) {
      const apps = linuxInstalledApps(await rows(signal));
      return { apps: apps.slice(0, limit), truncated: apps.length > limit };
    },
    async frontmostApp(signal) {
      return (await driver.listApps(signal)).find((app) => app.active) ?? null;
    },
    async bringToFront() {
      throw new ComputerError("unsupported", "window_activation_unsupported");
    },
    async keys(window, step, signal) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: printable ASCII range check
      if (step.text !== undefined && /[^\x09\x0a\x0d\x20-\x7e]/.test(step.text))
        throw new ComputerError("unsupported", "non_ascii_text_use_setValue");
      return base.keys(window, step, signal);
    },
  };
  return driver;
}

/** Whether the desktop session is Wayland, where Cua cannot see or reach ordinary apps. */
export function waylandSession(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.XDG_SESSION_TYPE === "wayland" || (!env.XDG_SESSION_TYPE && !!env.WAYLAND_DISPLAY);
}
