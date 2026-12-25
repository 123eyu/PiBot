import { createTranslator, type Language, toBuiltinLanguage } from "@pibot/i18n";
import type { Logger } from "@pibot/observability";
import {
  DESKTOP_UPDATES_CHANNEL,
  DESKTOP_UPDATES_STATE_CHANNEL,
  DesktopUpdateActionSchema,
  type DesktopUpdateState,
} from "@pibot/protocol";
import {
  app,
  type BrowserWindow,
  ipcMain,
  Notification,
  nativeTheme,
  autoUpdater as nativeUpdater,
} from "electron";
import type { VoiceQuiet } from "../voice/voice-quiet.ts";
import { opaqueWindowColors } from "../window/theme-tokens.ts";
import { type AppUpdater, createAppUpdater, type UpdateChannel } from "./app-updater.ts";
import { dailyCheck } from "./daily-check.ts";
import {
  createMacSigningTracker,
  type MacSigningKind,
  macBundlePath,
  readMacSigningKind,
} from "./mac-signing.ts";
import { createUpdateProxy } from "./update-proxy.ts";
import { hasAppUpdateConfig, updateBlocker } from "./update-support.ts";
import { clearUpdatingWindow, showUpdatingWindow } from "./windows-updating-window.ts";

/**
 * In-app updates for the window's process (the GUI client on macOS / Linux, the embedded desktop
 * on Windows). The background owner never runs this, so it never loads electron-updater.
 */
export function startAppUpdates(options: {
  window: BrowserWindow;
  logger: Logger;
  /** Keeps the last day the first-today update check was counted. */
  dataDir: string;
  /** macOS packaged GUI only: true when `dataDir` held pre-0.2.2 data before this launch. */
  priorPreNotarizedData?: boolean;
  /** The AppImage runtime's APPIMAGE variable, read by the entry point. */
  appImage: string | undefined;
  /** Optional update channel override (PIBOT_UPDATE_CHANNEL=rc for release-candidate tests). */
  channel?: UpdateChannel;
  /** The UI language in use, for the Windows 「正在更新」 window. */
  language(): Language;
  /** %SystemRoot%, read by the entry point; Windows only. */
  systemRoot: string | undefined;
  shutdown(): Promise<boolean>;
  /** Conversation mode: the ready notice waits until it is over. */
  quiet?: VoiceQuiet;
}) {
  const { window, logger } = options;
  // Whichever version just started, an earlier 「立即重启」 is over: its updating window closes.
  if (process.platform === "win32")
    void clearUpdatingWindow(options.dataDir).catch(() => {
      // A leftover marker only keeps that window up until its own time limit.
      logger.warn("Update window marker could not be removed");
    });
  const proxy = createUpdateProxy();
  const lifetime = new AbortController();
  let proxyReady = false;
  let updater: AppUpdater | undefined;
  let disposed = false;
  let signatureNotice = false;
  let notifiedVersion: string | undefined;
  let readyNotice: Notification | undefined;
  const closeNotice = () => {
    const existing = readyNotice;
    readyNotice = undefined;
    existing?.removeAllListeners();
    existing?.close();
  };
  const macSigningTracker =
    process.platform === "darwin" && app.isPackaged
      ? createMacSigningTracker({
          dataDir: options.dataDir,
          priorPreNotarizedData: options.priorPreNotarizedData === true,
          logger,
        })
      : undefined;
  const withSignatureNotice = (state: DesktopUpdateState): DesktopUpdateState =>
    signatureNotice ? { ...state, signatureNotice: true } : state;
  // A ready update whose notice waits for the end of a conversation.
  let waiting = false;
  const push = (state: DesktopUpdateState) => {
    if (window.isDestroyed()) return;
    window.webContents.send(DESKTOP_UPDATES_STATE_CHANNEL, withSignatureNotice(state));
    if (state.phase !== "downloaded") {
      waiting = false;
      closeNotice();
      return;
    }
    if (!state.version || state.version === notifiedVersion || !state.notice) return;
    notifiedVersion = state.version;
    if (options.quiet?.active()) waiting = true;
    else showReady();
  };
  const showReady = () => {
    if (window.isFocused() || !Notification.isSupported()) return;
    closeNotice();
    try {
      const t = createTranslator(options.language());
      const notification = new Notification({
        title: "Pi Bot",
        body: t("globalNotice.updateReadyOpen"),
      });
      readyNotice = notification;
      notification.once("click", () => {
        if (window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        closeNotice();
      });
      notification.once("close", closeNotice);
      notification.once("failed", () => {
        logger.warn("update notification unavailable");
        closeNotice();
      });
      notification.show();
    } catch {
      logger.warn("update notification unavailable");
      closeNotice();
    }
  };
  const offQuiet = options.quiet?.onChange((quiet) => {
    if (quiet) {
      waiting = !!readyNotice;
      closeNotice();
    } else if (waiting) {
      waiting = false;
      if (!window.isDestroyed()) showReady();
    }
  });
  const ready = (async () => {
    let macSigningKind: MacSigningKind | undefined;
    if (macSigningTracker) {
      const bundle = macBundlePath(process.execPath);
      macSigningKind = bundle ? await readMacSigningKind(bundle, lifetime.signal) : "unsigned";
      if (!disposed) signatureNotice = await macSigningTracker.record(macSigningKind);
    }
    const blocker = await updateBlocker({
      packaged: app.isPackaged,
      platform: process.platform,
      execPath: process.execPath,
      appImage: options.appImage,
      resourcesPath: process.resourcesPath,
      macSigningKind,
    });
    if (blocker) logger.info(`In-app update unavailable (${blocker}); download page offered`);
    const created = createAppUpdater({
      logger,
      prepare: (instance) => {
        if (!proxyReady) throw new Error("update_proxy_unavailable");
        return proxy.apply(instance);
      },
      proxyLogin: proxy.login,
      platform: process.platform,
      currentVersion: app.getVersion(),
      channel: options.channel,
      blocker,
      ...(app.isPackaged
        ? { hasUpdateConfig: () => hasAppUpdateConfig(process.resourcesPath) }
        : {}),
      daily: dailyCheck(options.dataDir),
      load: () => import("electron-updater").then(commonJs),
      ...(process.platform === "darwin" ? { nativeUpdater } : {}),
      shutdown: options.shutdown,
      ...(process.platform === "win32"
        ? {
            updating: (installer: string | undefined) => {
              const language = options.language();
              const t = createTranslator(language);
              return showUpdatingWindow({
                systemRoot: options.systemRoot,
                dataDir: options.dataDir,
                appPid: process.pid,
                installer,
                icon: process.execPath,
                content: {
                  title: t("appMenu.update.updatingTitle"),
                  detail: t("appMenu.update.updatingDetail"),
                  colors: opaqueWindowColors(nativeTheme.shouldUseDarkColors),
                  font: toBuiltinLanguage(language) === "zh" ? "Microsoft YaHei UI" : "Segoe UI",
                },
                logger,
              });
            },
          }
        : {}),
      relaunch: () => {
        app.relaunch();
        app.quit();
      },
    });
    updater = created;
    created.subscribe(push);
    if (disposed) created.dispose();
    else {
      created.start();
      if (signatureNotice) push(created.state());
    }
    return created;
  })();
  ipcMain.handle(DESKTOP_UPDATES_CHANNEL, async (event, value: unknown) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
      throw new Error("updates_unavailable");
    const { action } = DesktopUpdateActionSchema.parse(value);
    const active = await ready;
    if (disposed) throw new Error("updates_unavailable");
    if (action === "dismissSignatureNotice") {
      signatureNotice = false;
      await macSigningTracker?.dismiss();
      const next = active.state();
      push(next);
      return withSignatureNotice(next);
    }
    return withSignatureNotice(await active.run(action));
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    lifetime.abort();
    offQuiet?.();
    closeNotice();
    app.off("will-quit", dispose);
    ipcMain.removeHandler(DESKTOP_UPDATES_CHANNEL);
    updater?.dispose();
    proxy.dispose();
  };
  app.once("will-quit", dispose);
  return {
    setProxy: async (url: string | null | undefined) => {
      proxy.set(url);
      proxyReady = url !== undefined;
    },
    /** True while a downloaded update waits to be installed when the app quits. */
    installPending: () => updater?.installPending() ?? false,
    dispose,
  };
}

/** Node hands an ES module the CommonJS exports object as its default export. */
function commonJs(module: typeof import("electron-updater")) {
  return (module as { default?: typeof import("electron-updater") }).default ?? module;
}
