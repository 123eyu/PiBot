import { join } from "node:path";
import type { AgentOverlayWindow, OverlayRect, OverlayRenderState } from "@pibot/computer-use/host";
import type { Logger } from "@pibot/observability";
import overlayCss from "@pibot/ui/agent-overlay.css?raw";
import tokens from "@pibot/ui/tokens.css?raw";
import { BrowserWindow, type IpcMainEvent, ipcMain, nativeTheme, screen, session } from "electron";
import {
  AGENT_OVERLAY_ACTION,
  AGENT_OVERLAY_HOVER,
  AGENT_OVERLAY_STATE,
  AgentOverlayActionSchema,
  AgentOverlayHoverSchema,
} from "../../shared/agent-overlay.ts";

const PARTITION = "pibot-agent-overlay";

// Only theme tokens and the shared overlay styles; images are the Bots' own re-encoded avatars.
const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>${tokens}
${overlayCss}
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;user-select:none;cursor:default}
#root{position:fixed;inset:0;border-radius:10px}
</style></head><body><div id="root"></div></body></html>`;

/**
 * macOS and Windows can lay a click-through window over another app, pass clicks to it except
 * over the pill (forwarded mouse moves), and keep it out of captures. Linux has no forwarded
 * moves and no capture exclusion, so its runs keep their controls in the island.
 */
export function agentOverlaySupported(platform: NodeJS.Platform = process.platform) {
  return platform === "darwin" || platform === "win32";
}

/**
 * One overlay window over the window a Bot operates: the glow, the Bot's cursor and the corner
 * pill. It never takes focus, takes clicks only over the pill, is excluded from screen capture
 * where the OS allows it, and steps out for Pi Bot's own screenshots (`conceal`).
 */
export function createAgentOverlayWindow(options: {
  outputDir: string;
  logger: Logger;
  onAction(raw: unknown): void;
}): AgentOverlayWindow | undefined {
  if (!agentOverlaySupported()) return undefined;
  let window: BrowserWindow | undefined;
  let ready = false;
  let latest: OverlayRenderState | undefined;
  let latestBounds: OverlayRect | undefined;
  let concealed = false;
  let overPill = false;

  const fromThis = (event: IpcMainEvent) => !!window && event.sender === window.webContents;
  const onAction = (event: IpcMainEvent, raw: unknown) => {
    if (!fromThis(event)) return;
    const parsed = AgentOverlayActionSchema.safeParse(raw);
    if (parsed.success) options.onAction(parsed.data);
  };
  const onHover = (event: IpcMainEvent, raw: unknown) => {
    if (!fromThis(event) || !window || window.isDestroyed()) return;
    const parsed = AgentOverlayHoverSchema.safeParse(raw);
    if (!parsed.success) return;
    overPill = parsed.data;
    if (!concealed) window.setIgnoreMouseEvents(!overPill, { forward: true });
  };
  const send = () => {
    if (!window || window.isDestroyed() || !ready || !latest) return;
    window.webContents.send(AGENT_OVERLAY_STATE, {
      ...latest,
      theme: nativeTheme.shouldUseDarkColors ? "dark" : "light",
    });
  };
  // The driver reports logical points; Windows reports physical pixels for per-monitor DPI.
  const place = () => {
    if (!window || window.isDestroyed() || !latestBounds) return;
    const raw = {
      x: Math.round(latestBounds.x),
      y: Math.round(latestBounds.y),
      width: Math.max(1, Math.round(latestBounds.width)),
      height: Math.max(1, Math.round(latestBounds.height)),
    };
    const bounds = process.platform === "win32" ? screen.screenToDipRect(null, raw) : raw;
    const current = window.getBounds();
    if (
      current.x !== bounds.x ||
      current.y !== bounds.y ||
      current.width !== bounds.width ||
      current.height !== bounds.height
    )
      window.setBounds(bounds);
  };
  const reveal = () => {
    if (!window || window.isDestroyed() || !ready || concealed || !latest) return;
    if (!window.isVisible()) window.showInactive();
    window.setOpacity(1);
    window.setIgnoreMouseEvents(!overPill, { forward: true });
  };

  const create = () => {
    session
      .fromPartition(PARTITION)
      .setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    const created = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      hasShadow: false,
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: {
        preload: join(options.outputDir, "..", "preload", "agent-overlay.cjs"),
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    window = created;
    created.setAlwaysOnTop(true, "floating");
    // Screen sharing and other capture tools skip it where the OS supports exclusion.
    created.setContentProtection(true);
    created.setIgnoreMouseEvents(true, { forward: true });
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    const fail = (reason: string) => {
      options.logger.warn(JSON.stringify({ module: "agent-overlay", event: "failed", reason }));
      if (window === created && !created.isDestroyed()) created.destroy();
    };
    created.webContents.on("preload-error", () => fail("preload_failed"));
    created.webContents.on("render-process-gone", () => fail("renderer_gone"));
    created.once("closed", () => {
      if (window === created) {
        window = undefined;
        ready = false;
      }
    });
    void created.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE_HTML)}`).then(
      () => {
        if (window !== created) return;
        ready = true;
        place();
        send();
        reveal();
      },
      () => fail("document_load_failed"),
    );
  };

  ipcMain.on(AGENT_OVERLAY_ACTION, onAction);
  ipcMain.on(AGENT_OVERLAY_HOVER, onHover);
  nativeTheme.on("updated", send);

  return {
    show(state, bounds) {
      latest = state;
      latestBounds = bounds;
      if (!window || window.isDestroyed()) {
        try {
          create();
        } catch {
          options.logger.warn(
            JSON.stringify({ module: "agent-overlay", event: "failed", reason: "create" }),
          );
        }
        return;
      }
      place();
      send();
      reveal();
    },
    conceal() {
      concealed = true;
      if (!window || window.isDestroyed()) return;
      // Alpha 0 drops the window from window lists and captures without a hide animation.
      window.setOpacity(0);
      window.setIgnoreMouseEvents(true);
    },
    reveal() {
      concealed = false;
      reveal();
    },
    destroy() {
      ipcMain.off(AGENT_OVERLAY_ACTION, onAction);
      ipcMain.off(AGENT_OVERLAY_HOVER, onHover);
      nativeTheme.off("updated", send);
      if (window && !window.isDestroyed()) window.destroy();
      window = undefined;
      latest = undefined;
    },
  };
}
