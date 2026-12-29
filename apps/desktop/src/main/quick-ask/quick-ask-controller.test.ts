import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@pibot/observability";
import { type BrowserWindow, globalShortcut } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { QUICK_ASK_FOCUS_CHANNEL } from "../../shared/quick-ask.ts";
import { createQuickAskController } from "./quick-ask-controller.ts";

const windows = vi.hoisted(() => ({ make: vi.fn() }));
vi.mock("electron", () => ({
  BrowserWindow: function BrowserWindow(options: unknown) {
    return windows.make(options);
  },
  globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
  ipcMain: { on: vi.fn(), off: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() },
  screen: {
    getCursorScreenPoint: () => ({ x: 1800, y: 100 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 1500, y: 0, width: 1200, height: 900 } }),
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(["darwin", "linux", "win32"])("opens and reuses Quick Ask on %s", (platform) => {
  vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
  const dataDir = mkdtempSync(join(tmpdir(), "quick-ask-"));
  let visible = false;
  const panel = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      send: vi.fn(),
      focus: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    }),
    setBounds: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    show: vi.fn(() => {
      visible = true;
    }),
    hide: vi.fn(() => {
      visible = false;
    }),
    isVisible: () => visible,
    focus: vi.fn(),
    isDestroyed: () => false,
    loadFile: async () => {},
    destroy: vi.fn(),
  });
  windows.make.mockReturnValue(panel);
  const openMainWindow = vi.fn();
  const controller = createQuickAskController({
    dataDir,
    outputDir: dataDir,
    dev: false,
    mainWindow: {
      isDestroyed: () => false,
      webContents: Object.assign(new EventEmitter(), { send: vi.fn() }),
    } as unknown as BrowserWindow,
    openMainWindow,
    logger: { warn: vi.fn() } as unknown as Logger,
  });
  try {
    const registration = vi.mocked(globalShortcut.register).mock.calls[0];
    if (!registration) throw new Error("Missing Quick Ask shortcut");
    const [key, press] = registration;
    expect(key).toBe("Alt+Space");
    press();
    panel.emit("ready-to-show");
    expect(visible).toBe(true);
    press();
    expect(visible).toBe(false);
    press();
    expect(visible).toBe(true);
    expect(windows.make).toHaveBeenCalledTimes(1);
    expect(panel.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ x: 1776 }));
    expect(panel.webContents.send).toHaveBeenLastCalledWith(QUICK_ASK_FOCUS_CHANNEL);
    expect(openMainWindow).not.toHaveBeenCalled();
    if (platform === "darwin") {
      expect(windows.make).toHaveBeenCalledWith(expect.objectContaining({ type: "panel" }));
      const reset = [false, { skipTransformProcessType: true }];
      const joinAll = [true, { visibleOnFullScreen: true, skipTransformProcessType: true }];
      expect(panel.setVisibleOnAllWorkspaces.mock.calls).toEqual([reset, joinAll, reset, joinAll]);
      expect(panel.show).not.toHaveBeenCalled();
      expect(panel.showInactive).toHaveBeenCalledTimes(2);
      expect(panel.showInactive).toHaveBeenCalledBefore(panel.focus);
      expect(panel.webContents.focus).toHaveBeenCalledTimes(2);
    } else {
      expect(panel.showInactive).not.toHaveBeenCalled();
      expect(panel.show).toHaveBeenCalledTimes(2);
      expect(panel.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(platform === "linux" ? 1 : 0);
    }
    panel.emit("blur");
    expect(visible).toBe(false);
  } finally {
    controller.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
