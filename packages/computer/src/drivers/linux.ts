import { execFile } from "node:child_process";
import { ComputerError } from "../core/errors.ts";
import type { ComputerDriver, RawElement, SessionState, WindowInfo } from "../core/types.ts";
import type { Cua } from "../cua/loader.ts";
import { createCuaComputerDriver } from "./cua-driver.ts";
import { linuxInstalledApps, linuxRunningApps } from "./linux-apps.ts";
import { outsideAscii, textRefused } from "./linux-text.ts";

/**
 * Linux (X11 + AT-SPI): Cua's element path works; background keyboard input needs
 * /dev/uinput and Cua's typed text loses non-ASCII characters ("cua-linux 测试" arrived
 * as "cua-linux"), so such text is refused instead of being typed partially. In a Wayland session
 * Cua sees no window of an ordinary app (measured on Ubuntu 24.04), so computer use is reported as
 * unavailable there instead of failing one step later.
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
  // Window id → whether it is a desktop window (a window's type does not change).
  const desktopTypes = new Map<string, boolean>();
  const isDesktop = async (window: WindowInfo, signal?: AbortSignal) => {
    // A desktop window covers the screen from its top-left corner; others need no lookup.
    if (window.bounds.x !== 0 || window.bounds.y !== 0) return false;
    const known = desktopTypes.get(window.id);
    if (known !== undefined) return known;
    const typed = await desktopType(window.id, signal);
    if (typed !== undefined) {
      desktopTypes.set(window.id, typed);
      while (desktopTypes.size > 256)
        desktopTypes.delete(desktopTypes.keys().next().value as string);
    }
    return typed ?? DESKTOP_TITLE.test(window.title.trim());
  };
  const driver: ComputerDriver = {
    ...base,
    async windows(pid, signal) {
      // Caja, PCManFM and Nautilus's desktop extensions draw the desktop as a window of the file
      // manager's own process, holding the person's desktop items: never a window of the app.
      const listed = await base.windows(pid, signal);
      const desktop = await Promise.all(listed.map((window) => isDesktop(window, signal)));
      return listed.filter((_, i) => !desktop[i]);
    },
    async readTree(window, limits, signal) {
      const read = await base.readTree(window, limits, signal);
      const elements = read.elements.map((e) => ({
        ...e,
        label: withoutFillers(e.label),
        value: withoutFillers(e.value),
      }));
      return withoutOtherWindows({ ...read, elements }, window, () =>
        driver.windows(window.pid, signal),
      );
    },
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
    async frontWindow(signal) {
      // Cua lists no app as active on Linux, so the window manager is asked. Where it does not
      // answer, the topmost window stands in, and is marked as no more than that.
      const [active, { windows }] = await Promise.all([
        activeWindow(signal),
        (await cua.cua()).listWindows({ onScreenOnly: true }, signal),
      ]);
      signal?.throwIfAborted();
      const front =
        active === undefined
          ? windows
              .filter((w) => w.zIndex != null)
              .sort((a, b) => Number((b.zIndex ?? 0n) - (a.zIndex ?? 0n)))[0]
          : windows.find((w) => String(w.windowId) === active);
      return front?.pid
        ? { windowId: String(front.windowId), pid: front.pid, named: active !== undefined }
        : undefined;
    },
    async bringToFront(window, signal) {
      if (options.wayland) throw new ComputerError("unsupported", "wayland_session");
      // The driver asks the window manager and does not wait: the caller looks whether it came.
      await (await cua.cua()).tool(
        "bring_to_front",
        { pid: window.pid, window_id: BigInt(window.id) },
        signal,
      );
    },
    async keys(window, step, signal) {
      if (outsideAscii(step.text)) throw textRefused();
      return base.keys(window, step, signal);
    },
  };
  return driver;
}

type Read = Awaited<ReturnType<ComputerDriver["readTree"]>>;

/**
 * Firefox puts an invisible U+FEFF behind every character of two UTF-16 units in the text it
 * reports, so that its offsets fit. Left in, a text with an emoji never reads as the one written.
 * Any other text stays as it is; the last character may lack its own, where the driver cut.
 */
function withoutFillers(text: string | undefined) {
  if (!text || /[\u{10000}-\u{10FFFF}](?!\uFEFF|$)/u.test(text)) return text;
  return text.replace(/([\u{10000}-\u{10FFFF}])\uFEFF/gu, "$1");
}

/**
 * AT-SPI answers for the whole app: the read of one document came with every other open one, and a
 * step meant for this window could have gone to an element of another. What is a window of its own
 * in the app's list is left out and read by itself; a dialog or a menu that opened over this one
 * stays, and so does everything when it cannot be told which of the windows was asked for.
 */
async function withoutOtherWindows(
  read: Read,
  window: WindowInfo,
  windows: () => Promise<WindowInfo[]>,
): Promise<Read> {
  const roots = read.elements.filter(
    (e) => e.parentIndex === undefined && /^(?:window|frame)$/.test(e.role),
  );
  if (roots.length < 2) return read;
  const listed = await windows().catch(() => []);
  // The list is newer than the window this read was asked for: a title changes with every edit.
  const own = (listed.find((w) => w.id === window.id) ?? window).title.trim();
  const others = new Set(listed.filter((w) => w.id !== window.id).map((w) => w.title.trim()));
  const titled = (e: RawElement) => e.label?.trim() ?? "";
  if (!own || others.has(own) || roots.filter((e) => titled(e) === own).length !== 1) return read;
  const dropped = new Set(
    roots.filter((e) => titled(e) && others.has(titled(e))).map((e) => e.index),
  );
  if (!dropped.size) return read;
  const byIndex = new Map(read.elements.map((e) => [e.index, e]));
  const elsewhere = (from: number | undefined) => {
    let at = from;
    for (let hops = 0; at !== undefined && hops < 512; hops++) {
      if (dropped.has(at)) return true;
      at = byIndex.get(at)?.parentIndex;
    }
    return false;
  };
  return {
    ...read,
    elements: read.elements.filter((e) => !elsewhere(e.index)),
    ...(read.whole
      ? { whole: { texts: read.whole.texts.filter((t) => !elsewhere(t.parentIndex)) } }
      : {}),
  };
}

/** Titles desktop windows go by, for when the window type cannot be read. */
const DESKTOP_TITLE = /^(?:desktop|desktop icons(?: \d+)?|x-(?:nautilus|caja)-desktop|pcmanfm)$/i;

/** The window manager's active window, by the id Cua lists it with; "0" when none is. */
function activeWindow(signal?: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "xprop",
      ["-root", "_NET_ACTIVE_WINDOW"],
      { timeout: 1000, ...(signal ? { signal } : {}) },
      (error, stdout) => {
        const id = error ? undefined : /window id # (0x[0-9a-f]+)/i.exec(String(stdout))?.[1];
        resolve(id === undefined ? undefined : String(Number(id)));
      },
    );
  });
}

/** The X11 window type says DESKTOP; undefined when xprop could not answer. */
function desktopType(id: string, signal?: AbortSignal): Promise<boolean | undefined> {
  return new Promise((resolve) => {
    execFile(
      "xprop",
      ["-id", id, "_NET_WM_WINDOW_TYPE"],
      { timeout: 1000, ...(signal ? { signal } : {}) },
      (error, stdout) =>
        resolve(error ? undefined : /_NET_WM_WINDOW_TYPE_DESKTOP/.test(String(stdout))),
    );
  });
}

/** Whether the desktop session is Wayland, where Cua cannot see or reach ordinary apps. */
export function waylandSession(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.XDG_SESSION_TYPE === "wayland" || (!env.XDG_SESSION_TYPE && !!env.WAYLAND_DISPLAY);
}
