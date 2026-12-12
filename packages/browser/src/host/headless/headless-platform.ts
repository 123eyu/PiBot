import { EventEmitter } from "node:events";
import type { AddressPolicy, BrowserPlatform, BrowserWindow, Session } from "../platform.ts";
import { type HeadlessLaunch, HeadlessSession } from "./headless-session.ts";
import type { HeadlessWindow } from "./headless-window.ts";

export type { HeadlessProcess } from "./cdp-connection.ts";
export type { HeadlessLaunch } from "./headless-session.ts";

export interface HeadlessPlatformOptions {
  /** Starts one browser process on a profile folder (through `@pibot/execution`). */
  launch: HeadlessLaunch;
  /** The browser's full version, for the user agent sites see ("159.0.8154.59"). */
  version(): string | undefined;
  platform: NodeJS.Platform;
  languages: readonly string[];
  locale: string;
  address: AddressPolicy;
  htmlText: BrowserPlatform["htmlText"];
}

/** The reduced user agent Chrome itself sends: OS token fixed per platform, version major only. */
function userAgent(platform: NodeJS.Platform, version: string | undefined) {
  const os =
    platform === "darwin"
      ? "Macintosh; Intel Mac OS X 10_15_7"
      : platform === "win32"
        ? "Windows NT 10.0; Win64; x64"
        : "X11; Linux x86_64";
  const major = /^(\d+)\./.exec(version ?? "")?.[1] ?? "159";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * The Bot browser's platform port on a host without Electron: each Bot profile drives its own
 * headless Chromium over the DevTools pipe. Windows are never shown, so takeover happens only
 * through the screencast (the phone), and the window placement hooks do nothing.
 */
export function createHeadlessBrowserPlatform(options: HeadlessPlatformOptions): BrowserPlatform & {
  dispose(): Promise<void>;
} {
  const sessions = new Map<string, HeadlessSession>();
  const app = new EventEmitter();
  // The host sets it to the identity it chose (Electron's process-wide fallback); kept as given.
  let fallback: string | undefined;
  return {
    app: {
      get userAgentFallback() {
        return fallback ?? userAgent(options.platform, options.version());
      },
      set userAgentFallback(value: string) {
        fallback = value;
      },
      getPreferredSystemLanguages: () => [...options.languages],
      getLocale: () => options.locale,
      on: (event, listener) => app.on(event, listener),
      off: (event, listener) => app.off(event, listener),
    },
    sessionFromPath(path) {
      let session = sessions.get(path);
      if (!session) {
        session = new HeadlessSession(path, options.launch);
        sessions.set(path, session);
      }
      return session as unknown as Session;
    },
    createWindow(windowOptions) {
      const session = windowOptions.webPreferences.session as unknown as HeadlessSession;
      if (!(session instanceof HeadlessSession)) throw new Error("foreign_session");
      const window = session.createWindow(windowOptions) as HeadlessWindow;
      return window as unknown as BrowserWindow;
    },
    prepareTabWindow() {},
    takeoverBounds: () => ({ x: 0, y: 0, width: 1280, height: 800 }),
    bringToFront() {},
    sendToBack() {},
    drawsOnlyWhenShown: false,
    async redrawHidden(_window, redraw) {
      await redraw.drawn();
    },
    htmlText: options.htmlText,
    // Recording keyframes are kept as captured; no image codec without Electron.
    thumbnail: (data) => (data.length <= 512 * 1024 ? data : undefined),
    address: options.address,
    async dispose() {
      app.emit("before-quit");
      await Promise.allSettled([...sessions.values()].map((session) => session.dispose()));
      sessions.clear();
    },
  };
}
