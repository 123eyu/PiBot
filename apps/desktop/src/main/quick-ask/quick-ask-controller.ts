import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Logger } from "@pibot/observability";
import { BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen } from "electron";
import { z } from "zod";
import {
  QUICK_ASK_ACCELERATOR,
  QUICK_ASK_CAPTURE_SCREEN_CHANNEL,
  QUICK_ASK_FOCUS_CHANNEL,
  QUICK_ASK_HIDE_CHANNEL,
  QUICK_ASK_REQUEST_STATE_CHANNEL,
  QUICK_ASK_RESIZE_CHANNEL,
  QUICK_ASK_SHORTCUT_SET_CHANNEL,
  QUICK_ASK_SHORTCUT_STATUS_CHANNEL,
  QUICK_ASK_STATE_CHANNEL,
  QUICK_ASK_SUBMIT_CHANNEL,
  QUICK_ASK_SUBMIT_RESULT_CHANNEL,
  QUICK_ASK_TALK_CHANNEL,
  QUICK_ASK_TALK_FIRST_SET_CHANNEL,
  QUICK_ASK_TALK_STATE_CHANNEL,
  type QuickAskCaptureResult,
  QuickAskResizeSchema,
  type QuickAskShortcutStatus,
  type QuickAskState,
  QuickAskStateSchema,
  QuickAskSubmitResultSchema,
  QuickAskSubmitSchema,
  type QuickAskTalk,
  type QuickAskTalkCommand,
  QuickAskTalkCommandSchema,
  QuickAskTalkSchema,
} from "../../shared/quick-ask.ts";

const CARD_WINDOW_WIDTH = 648;
const INITIAL_WINDOW_HEIGHT = 216;
const SCREENSHOT_SETTLE_MS = 60;
const PNG_SOFT_LIMIT_BYTES = 4 * 1024 * 1024;
const IMAGE_HARD_LIMIT_BYTES = 10 * 1024 * 1024;
const SUBMIT_TIMEOUT_MS = 20_000;
/** Longer than any system waits before it repeats a held key. */
const SHORTCUT_REPEAT_MS = 1200;

const PersistedQuickAskSchema = z.strictObject({
  enabled: z.boolean(),
  talkFirst: z.boolean().optional(),
});

type PersistedQuickAsk = {
  enabled: boolean;
  talkFirst: boolean;
};

function readQuickAskPrefs(file: string, logger: Logger): PersistedQuickAsk {
  try {
    const parsed = PersistedQuickAskSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    return { enabled: parsed.enabled, talkFirst: parsed.talkFirst ?? false };
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      logger.warn(JSON.stringify({ module: "quick-ask", event: "state_read_failed" }));
    }
    return { enabled: true, talkFirst: false };
  }
}

function writeQuickAskPrefs(file: string, prefs: PersistedQuickAsk, logger: Logger): boolean {
  try {
    const tmp = `${file}.tmp`;
    // Only while on: a version from before this setting would discard the whole file.
    const saved = prefs.talkFirst ? prefs : { enabled: prefs.enabled };
    writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    logger.warn(JSON.stringify({ module: "quick-ask", event: "state_write_failed" }));
    return false;
  }
}

function quickAskUrl(devUrl: string): string {
  const url = new URL(devUrl);
  url.hash = "quick-ask";
  return url.toString();
}

export function createQuickAskController(options: {
  dataDir: string;
  outputDir: string;
  dev: boolean;
  rendererUrl?: string;
  mainWindow: BrowserWindow;
  openMainWindow(): void;
  logger: Logger;
}) {
  const stateFile = join(options.dataDir, "quick-ask-state.json");
  const initialPrefs = readQuickAskPrefs(stateFile, options.logger);
  let enabled = initialPrefs.enabled;
  let talkFirst = initialPrefs.talkFirst;
  let registered = false;
  let disposed = false;
  let quickWindow: BrowserWindow | undefined;
  let windowReady = false;
  let pendingShow = false;
  let currentHeight = INITIAL_WINDOW_HEIGHT;
  let capturingScreen = false;
  let lastState: QuickAskState | undefined;
  let lastTalk: QuickAskTalk | undefined;
  let lastShortcutAt = 0;
  const pendingSubmits = new Map<
    string,
    {
      resolve(result: z.infer<typeof QuickAskSubmitResultSchema>): void;
      timer: ReturnType<typeof setTimeout>;
      openAfterSend: boolean;
    }
  >();

  const fromMain = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    !disposed &&
    !options.mainWindow.isDestroyed() &&
    event.sender === options.mainWindow.webContents &&
    event.senderFrame === options.mainWindow.webContents.mainFrame;

  const fromQuick = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    !disposed &&
    Boolean(quickWindow) &&
    !quickWindow?.isDestroyed() &&
    event.sender === quickWindow?.webContents &&
    event.senderFrame === quickWindow?.webContents.mainFrame;

  const computeBounds = (height: number) => {
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    const width = Math.max(320, Math.min(CARD_WINDOW_WIDTH, area.width - 24));
    const clampedHeight = Math.max(120, Math.min(height, area.height - 48));
    const x = Math.round(area.x + (area.width - width) / 2);
    const y = Math.round(area.y + Math.min(Math.max(48, area.height * 0.18), 160));
    return { x, y, width, height: clampedHeight };
  };

  const pushStateToQuick = () => {
    if (!lastState || !quickWindow || quickWindow.isDestroyed()) return;
    quickWindow.webContents.send(QUICK_ASK_STATE_CHANNEL, {
      ...lastState,
      ...(lastTalk ? { talk: lastTalk } : {}),
      talkFirst,
    });
  };

  const requestStateFromMain = () => {
    if (options.mainWindow.isDestroyed()) return;
    options.mainWindow.webContents.send(QUICK_ASK_REQUEST_STATE_CHANNEL);
  };

  const hide = () => {
    pendingShow = false;
    if (!quickWindow || quickWindow.isDestroyed()) return;
    if (quickWindow.isVisible()) quickWindow.hide();
  };

  const presentWindow = (target: BrowserWindow) => {
    if (disposed || target.isDestroyed()) return;
    pendingShow = false;
    const bounds = computeBounds(currentHeight);
    target.setBounds(bounds);
    try {
      // On macOS, "pop-up-menu" level on a panel keeps Quick-Ask above fullscreen apps without
      // activating the main application or switching away from the fullscreen Space. Not
      // "screen-saver": that level can also cover the system's own password dialogs.
      target.setAlwaysOnTop(true, process.platform === "darwin" ? "pop-up-menu" : "floating");
    } catch {
      // Wayland compositors may reject always-on-top pinning; show still works.
    }
    if (process.platform === "darwin") {
      // A reused NSPanel can retain the all-Spaces flag while WindowServer has dropped
      // its membership in existing fullscreen Spaces. Reapply it while the panel is hidden.
      try {
        target.setVisibleOnAllWorkspaces(false, { skipTransformProcessType: true });
      } catch {
        // Still attempt to join all Spaces below.
      }
      try {
        target.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      } catch {
        options.logger.warn(JSON.stringify({ module: "quick-ask", event: "workspace_pin_failed" }));
      }
      // Order the panel on the current Space before asking it for keyboard focus.
      target.showInactive();
      target.focus();
      target.webContents.focus();
    } else {
      target.show();
      target.focus();
    }
    pushStateToQuick();
    requestStateFromMain();
    target.webContents.send(QUICK_ASK_FOCUS_CHANNEL);
  };

  const ensureWindow = (): BrowserWindow | undefined => {
    if (disposed) return undefined;
    if (quickWindow && !quickWindow.isDestroyed()) return quickWindow;
    windowReady = false;
    const created = new BrowserWindow({
      ...computeBounds(currentHeight),
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      focusable: true,
      // A non-activating panel on macOS appears directly over other fullscreen apps without
      // switching Spaces back to Pi Bot's main window until the user explicitly opens it.
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: {
        preload: join(options.outputDir, "..", "preload", "index.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    quickWindow = created;
    if (process.platform === "linux") {
      try {
        created.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      } catch {
        // Compositors without cross-workspace pinning keep the window on the active workspace.
      }
    }
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    created.on("blur", () => {
      if (!capturingScreen && quickWindow === created && !created.isDestroyed()) hide();
    });
    created.once("closed", () => {
      if (quickWindow === created) {
        quickWindow = undefined;
        windowReady = false;
        pendingShow = false;
      }
    });
    const finishReady = () => {
      if (quickWindow !== created || created.isDestroyed()) return;
      windowReady = true;
      pushStateToQuick();
      if (pendingShow) presentWindow(created);
    };
    created.once("ready-to-show", finishReady);
    created.webContents.once("did-finish-load", () => {
      if (!windowReady) finishReady();
    });
    const load =
      options.dev && options.rendererUrl
        ? created.loadURL(quickAskUrl(options.rendererUrl))
        : created.loadFile(join(options.outputDir, "..", "renderer", "index.html"), {
            hash: "quick-ask",
          });
    void load.catch(() => {
      options.logger.warn(JSON.stringify({ module: "quick-ask", event: "window_load_failed" }));
      if (quickWindow === created && !created.isDestroyed()) created.destroy();
    });
    return created;
  };

  const toggle = () => {
    if (disposed) return;
    if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) {
      hide();
      return;
    }
    const target = ensureWindow();
    if (!target) return;
    if (windowReady) presentWindow(target);
    else {
      pendingShow = true;
      requestStateFromMain();
    }
  };

  const sendTalk = (command: QuickAskTalkCommand) => {
    if (!options.mainWindow.isDestroyed())
      options.mainWindow.webContents.send(QUICK_ASK_TALK_CHANNEL, command);
  };

  const onShortcut = () => {
    if (disposed) return;
    // Windows and Linux repeat a held key. Ending always counts; listening only starts with a new
    // press, so holding the key can close the microphone but never open it a second time.
    const now = Date.now();
    const repeated = now - lastShortcutAt < SHORTCUT_REPEAT_MS;
    lastShortcutAt = now;
    if (!talkFirst) return toggle();
    if (lastTalk?.state === "talking") {
      hide();
      // Until the main window reports again, a further press is not a second "end".
      lastTalk = { state: "ready" };
      return sendTalk({ action: "end" });
    }
    if (quickWindow && !quickWindow.isDestroyed() && quickWindow.isVisible()) return toggle();
    if (!lastState?.ready || lastTalk?.state !== "ready") return toggle();
    if (repeated) return;
    // The next press ends it, even before the main window has said that it listens.
    lastTalk = { state: "talking" };
    sendTalk({ action: "toggle" });
  };

  const syncShortcut = (): QuickAskShortcutStatus => {
    if (disposed) return { enabled, registered: false, talkFirst };
    if (typeof globalShortcut?.register !== "function") {
      registered = false;
      return { enabled, registered, talkFirst };
    }
    if (!enabled) {
      if (registered) {
        try {
          globalShortcut.unregister(QUICK_ASK_ACCELERATOR);
        } catch {
          // Best-effort cleanup on shortcut disable.
        }
        registered = false;
      }
      return { enabled, registered, talkFirst };
    }
    if (registered) return { enabled, registered, talkFirst };
    try {
      registered = globalShortcut.register(QUICK_ASK_ACCELERATOR, onShortcut);
      if (!registered) {
        options.logger.warn(
          JSON.stringify({
            module: "quick-ask",
            event: "shortcut_register_failed",
            accelerator: QUICK_ASK_ACCELERATOR,
          }),
        );
      }
    } catch {
      registered = false;
      options.logger.warn(
        JSON.stringify({
          module: "quick-ask",
          event: "shortcut_register_failed",
          accelerator: QUICK_ASK_ACCELERATOR,
        }),
      );
    }
    return { enabled, registered, talkFirst };
  };

  const onHide = (event: Electron.IpcMainEvent) => {
    if (!fromQuick(event)) return;
    hide();
  };

  const onResize = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!fromQuick(event)) return;
    const parsed = QuickAskResizeSchema.safeParse(raw);
    if (!parsed.success || !quickWindow || quickWindow.isDestroyed()) return;
    currentHeight = parsed.data.height;
    const current = quickWindow.getBounds();
    const area = screen.getDisplayMatching(current).workArea;
    const clampedHeight = Math.max(120, Math.min(currentHeight, area.height - 48));
    if (current.height !== clampedHeight) {
      quickWindow.setBounds({
        x: current.x,
        y: current.y,
        width: current.width,
        height: clampedHeight,
      });
    }
  };

  const onRequestState = (event: Electron.IpcMainEvent) => {
    if (!fromQuick(event)) return;
    pushStateToQuick();
    requestStateFromMain();
  };

  const onMainState = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!fromMain(event)) return;
    const parsed = QuickAskStateSchema.safeParse(raw);
    if (!parsed.success) return;
    lastState = parsed.data;
    pushStateToQuick();
  };

  const onMainSubmitResult = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!fromMain(event)) return;
    const parsed = QuickAskSubmitResultSchema.safeParse(raw);
    if (!parsed.success) return;
    const entry = pendingSubmits.get(parsed.data.requestId);
    if (!entry) return;
    pendingSubmits.delete(parsed.data.requestId);
    clearTimeout(entry.timer);
    if (parsed.data.ok) {
      hide();
      if (entry.openAfterSend) options.openMainWindow();
    }
    entry.resolve(parsed.data);
  };

  const onMainTalkState = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!fromMain(event)) return;
    const parsed = QuickAskTalkSchema.safeParse(raw);
    if (!parsed.success) return;
    const { choose, ...talk } = parsed.data;
    lastTalk = talk;
    pushStateToQuick();
    // The shortcut could not tell which Bot is meant: the panel asks.
    if (choose && !quickWindow?.isVisible()) toggle();
  };

  const onQuickTalk = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!fromQuick(event)) return;
    const parsed = QuickAskTalkCommandSchema.safeParse(raw);
    if (!parsed.success || parsed.data.action === "toggle") return;
    // Only the panel the person sees may open the microphone.
    if (parsed.data.action === "start" && !quickWindow?.isVisible()) return;
    hide();
    if (parsed.data.action === "settings") options.openMainWindow();
    sendTalk(parsed.data);
  };

  // A navigated or crashed renderer no longer holds the microphone state it reported.
  const clearTalk = () => {
    lastTalk = undefined;
    pushStateToQuick();
  };

  if (!options.mainWindow.isDestroyed()) {
    options.mainWindow.webContents.on("did-navigate", clearTalk);
    options.mainWindow.webContents.on("render-process-gone", clearTalk);
  }

  ipcMain.on(QUICK_ASK_HIDE_CHANNEL, onHide);
  ipcMain.on(QUICK_ASK_RESIZE_CHANNEL, onResize);
  ipcMain.on(QUICK_ASK_REQUEST_STATE_CHANNEL, onRequestState);
  ipcMain.on(QUICK_ASK_STATE_CHANNEL, onMainState);
  ipcMain.on(QUICK_ASK_SUBMIT_RESULT_CHANNEL, onMainSubmitResult);
  ipcMain.on(QUICK_ASK_TALK_STATE_CHANNEL, onMainTalkState);
  ipcMain.on(QUICK_ASK_TALK_CHANNEL, onQuickTalk);

  ipcMain.handle(QUICK_ASK_SHORTCUT_STATUS_CHANNEL, (event) => {
    if (!fromMain(event)) return { enabled: false, registered: false, talkFirst: false };
    return { enabled, registered, talkFirst };
  });

  ipcMain.handle(QUICK_ASK_SHORTCUT_SET_CHANNEL, (event, value: unknown) => {
    if (!fromMain(event)) return { enabled: false, registered: false, talkFirst: false };
    if (typeof value !== "boolean") return { enabled, registered, talkFirst };
    enabled = value;
    writeQuickAskPrefs(stateFile, { enabled, talkFirst }, options.logger);
    return syncShortcut();
  });

  ipcMain.handle(QUICK_ASK_TALK_FIRST_SET_CHANNEL, (event, value: unknown) => {
    if (!fromMain(event)) return { enabled: false, registered: false, talkFirst: false };
    if (typeof value !== "boolean") return { enabled, registered, talkFirst };
    // Unsaved, "off" would be "on" again at the next start: the switch then stays where it was.
    if (writeQuickAskPrefs(stateFile, { enabled, talkFirst: value }, options.logger)) {
      talkFirst = value;
      pushStateToQuick();
    }
    return { enabled, registered, talkFirst };
  });

  ipcMain.handle(
    QUICK_ASK_CAPTURE_SCREEN_CHANNEL,
    async (event): Promise<QuickAskCaptureResult> => {
      if (!fromQuick(event) || !quickWindow || quickWindow.isDestroyed()) {
        return { ok: false, reason: "unavailable" };
      }
      const target = quickWindow;
      const wasVisible = target.isVisible();
      capturingScreen = true;
      try {
        // Hide the Quick-Ask bar momentarily so it does not cover the user's screen capture.
        if (wasVisible) {
          if (process.platform === "linux") target.hide();
          else target.setOpacity(0);
          await delay(SCREENSHOT_SETTLE_MS);
        }
        const cursor = screen.getCursorScreenPoint();
        const activeDisplay = screen.getDisplayNearestPoint(cursor);
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 1920, height: 1080 },
        });
        const chosen =
          sources.find((source) => source.display_id === String(activeDisplay.id)) ?? sources[0];
        if (!chosen) return { ok: false, reason: "denied" };
        const image = chosen.thumbnail;
        if (image.isEmpty()) return { ok: false, reason: "empty" };
        const { width, height } = image.getSize();
        if (width <= 0 || height <= 0) return { ok: false, reason: "empty" };
        let mimeType: "image/png" | "image/jpeg" = "image/png";
        let bytes = image.toPNG();
        if (bytes.byteLength > PNG_SOFT_LIMIT_BYTES) {
          const jpeg = image.toJPEG(88);
          if (jpeg.byteLength > 0 && jpeg.byteLength <= IMAGE_HARD_LIMIT_BYTES) {
            mimeType = "image/jpeg";
            bytes = jpeg;
          }
        }
        if (bytes.byteLength === 0 || bytes.byteLength > IMAGE_HARD_LIMIT_BYTES) {
          return { ok: false, reason: "empty" };
        }
        const base64 = bytes.toString("base64");
        return {
          ok: true,
          screenshot: {
            name: mimeType === "image/png" ? "screen.png" : "screen.jpg",
            mimeType,
            base64,
            dataUrl: `data:${mimeType};base64,${base64}`,
            width,
            height,
          },
        };
      } catch {
        options.logger.warn(
          JSON.stringify({ module: "quick-ask", event: "screen_capture_failed" }),
        );
        return { ok: false, reason: "unavailable" };
      } finally {
        if (!disposed && !target.isDestroyed() && wasVisible) {
          if (process.platform === "linux") target.show();
          else target.setOpacity(1);
          target.focus();
        }
        capturingScreen = false;
      }
    },
  );

  ipcMain.handle(QUICK_ASK_SUBMIT_CHANNEL, async (event, raw: unknown) => {
    if (!fromQuick(event)) {
      return { requestId: "", ok: false, error: "unavailable" as const };
    }
    const parsed = QuickAskSubmitSchema.safeParse(raw);
    if (!parsed.success) {
      return { requestId: "", ok: false, error: "send_failed" as const };
    }
    if (options.mainWindow.isDestroyed()) {
      return { requestId: parsed.data.requestId, ok: false, error: "unavailable" as const };
    }
    return new Promise<z.infer<typeof QuickAskSubmitResultSchema>>((resolve) => {
      const timer = setTimeout(() => {
        if (!pendingSubmits.delete(parsed.data.requestId)) return;
        resolve({ requestId: parsed.data.requestId, ok: false, error: "timeout" });
      }, SUBMIT_TIMEOUT_MS);
      pendingSubmits.set(parsed.data.requestId, {
        resolve,
        timer,
        openAfterSend: parsed.data.openAfterSend,
      });
      options.mainWindow.webContents.send(QUICK_ASK_SUBMIT_CHANNEL, parsed.data);
    });
  });

  syncShortcut();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (registered && typeof globalShortcut?.unregister === "function") {
      try {
        globalShortcut.unregister(QUICK_ASK_ACCELERATOR);
      } catch {
        // App may already be tearing down global shortcuts on quit.
      }
    }
    registered = false;
    for (const [requestId, entry] of pendingSubmits) {
      clearTimeout(entry.timer);
      entry.resolve({ requestId, ok: false, error: "unavailable" });
    }
    pendingSubmits.clear();
    ipcMain.off(QUICK_ASK_HIDE_CHANNEL, onHide);
    ipcMain.off(QUICK_ASK_RESIZE_CHANNEL, onResize);
    ipcMain.off(QUICK_ASK_REQUEST_STATE_CHANNEL, onRequestState);
    ipcMain.off(QUICK_ASK_STATE_CHANNEL, onMainState);
    ipcMain.off(QUICK_ASK_SUBMIT_RESULT_CHANNEL, onMainSubmitResult);
    ipcMain.off(QUICK_ASK_TALK_STATE_CHANNEL, onMainTalkState);
    ipcMain.off(QUICK_ASK_TALK_CHANNEL, onQuickTalk);
    ipcMain.removeHandler(QUICK_ASK_SHORTCUT_STATUS_CHANNEL);
    ipcMain.removeHandler(QUICK_ASK_SHORTCUT_SET_CHANNEL);
    ipcMain.removeHandler(QUICK_ASK_TALK_FIRST_SET_CHANNEL);
    ipcMain.removeHandler(QUICK_ASK_CAPTURE_SCREEN_CHANNEL);
    ipcMain.removeHandler(QUICK_ASK_SUBMIT_CHANNEL);
    if (!options.mainWindow.isDestroyed()) {
      options.mainWindow.webContents.off("did-navigate", clearTalk);
      options.mainWindow.webContents.off("render-process-gone", clearTalk);
    }
    if (quickWindow && !quickWindow.isDestroyed()) quickWindow.destroy();
    quickWindow = undefined;
  };

  return {
    toggle,
    hide,
    dispose,
  };
}
