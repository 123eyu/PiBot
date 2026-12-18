import { join } from "node:path";
import type { Logger } from "@pibot/observability";
import { tokens as uiTokens } from "@pibot/ui/tokens";
import * as electron from "electron";
import {
  TRAY_POPOVER_ACTION,
  TRAY_POPOVER_READY,
  TRAY_POPOVER_STATE,
  type TrayPopoverAction,
  TrayPopoverActionSchema,
  type TrayPopoverView,
} from "../../shared/tray-popover.ts";

function tokenBlock(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([key, value]) => `--${key}:${value};`)
    .join("");
}

const tokens = `:root{${tokenBlock(uiTokens.light)}}[data-theme="dark"]{${tokenBlock(uiTokens.dark)}}`;

const PARTITION = "pibot-tray-popover";
const INITIAL = { width: 336, height: 260 };
// Clicking the tray icon while the popover is open triggers `blur` immediately before the tray
// `click` event fires. Ignoring a re-open within this window makes clicking the icon a clean toggle.
const TOGGLE_DEBOUNCE_MS = 220;
const EDGE_MARGIN = 6;
const TOP_SHADOW_PAD = 8;
const BOTTOM_SHADOW_PAD = 14;

export const TRAY_POPOVER_PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>${tokens}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;background:transparent;overflow:hidden;font-family:var(--font-sans);user-select:none;cursor:default;-webkit-font-smoothing:antialiased}
#host{display:inline-flex;flex-direction:column;padding:${TOP_SHADOW_PAD}px 10px ${BOTTOM_SHADOW_PAD}px}
#host[data-platform="darwin"]{padding:0}
.popover{width:316px;padding:6px;border-radius:12px;background:var(--card);color:var(--text);
  border:1px solid var(--b2);box-shadow:var(--shadow-soft);display:flex;flex-direction:column;gap:1px}
#host[data-platform="darwin"] .popover{
  background:color-mix(in srgb,var(--card) 36%,transparent);
  border:1px solid color-mix(in srgb,var(--glass-edge) 60%,transparent);
  box-shadow:none;
}
[data-theme="dark"] #host[data-platform="darwin"] .popover{
  background:color-mix(in srgb,var(--card) 42%,transparent);
  border:1px solid color-mix(in srgb,var(--b2) 85%,transparent);
}
#host[data-platform="darwin"] .subpanel{
  background:color-mix(in srgb,var(--tert) 62%,transparent);
}
#host[data-platform="darwin"] .divider{
  background:color-mix(in srgb,var(--text) 11%,transparent);
}
#host[data-visible="true"][data-platform="darwin"] .popover{animation:popover-down var(--dur-quick) var(--ease-out) both}
#host[data-visible="true"][data-platform="win32"] .popover{animation:popover-up var(--dur-quick) var(--ease-out) both}
.section-header{padding:6px 10px 4px;font-size:var(--font-size-small);font-weight:500;line-height:1.3;
  color:var(--text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.divider{height:1px;background:var(--b1);margin:5px 6px}
.status-banner{padding:6px 10px;border-radius:8px;font-size:var(--font-size-small);line-height:1.35;
  color:var(--text2);background:var(--tert);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.status-banner.tone-warn{background:var(--warnBg);color:var(--warn)}
.status-banner.tone-danger{background:var(--dangerBg);color:var(--danger)}
.row{display:flex;align-items:center;gap:10px;width:100%;border:0;padding:7px 10px;border-radius:8px;
  background:transparent;color:var(--text);font:inherit;text-align:left;cursor:pointer;min-width:0;
  transition:background-color var(--dur-quick) var(--ease-out),color var(--dur-quick) var(--ease-out)}
.row:hover,.row:focus-visible{background:var(--hover);outline:none}
.row:focus-visible{box-shadow:inset 0 0 0 2px var(--accent)}
.row.notice{font-weight:600}
.row.notice.danger{background:var(--dangerBg);color:var(--danger)}
.row.notice.danger:hover,.row.notice.danger:focus-visible{background:color-mix(in srgb,var(--danger) 18%,transparent)}
.row.notice.warn{background:var(--warnBg);color:var(--warn)}
.row.notice.warn:hover,.row.notice.warn:focus-visible{background:color-mix(in srgb,var(--warn) 18%,transparent)}
.notice-icon{width:18px;height:18px;flex:none;display:inline-flex;align-items:center;justify-content:center}
.notice-icon svg{width:15px;height:15px}
.leading{width:24px;height:24px;flex:none;display:inline-flex;align-items:center;justify-content:center}
.face{width:24px;height:24px;display:inline-flex;border-radius:50%;overflow:hidden;flex:none}
.face svg,.face img{width:100%;height:100%;display:block}
.fallback-badge{width:24px;height:24px;border-radius:50%;background:var(--tert);color:var(--text2);
  display:inline-flex;align-items:center;justify-content:center}
.fallback-badge svg{width:13px;height:13px}
.row-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.row-title{font-size:var(--font-size-secondary);font-weight:500;line-height:1.35;color:inherit;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.action-row .row-title{font-weight:400}
.row-sub{font-size:var(--font-size-small);line-height:1.35;color:var(--text2);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tabular{font-variant-numeric:tabular-nums}
.open-hint{flex:none;font-size:var(--font-size-small);font-weight:500;opacity:0;white-space:nowrap;
  transition:opacity var(--dur-quick) var(--ease-out)}
.inbox-row:hover,.inbox-row:focus-visible{background:var(--userBubble-blue);color:var(--onUser-blue);box-shadow:none}
.inbox-row:hover .row-sub,.inbox-row:focus-visible .row-sub{color:color-mix(in srgb,var(--onUser-blue) 84%,transparent)}
.inbox-row:hover .fallback-badge,.inbox-row:focus-visible .fallback-badge{background:color-mix(in srgb,var(--onUser-blue) 18%,transparent);color:var(--onUser-blue)}
.inbox-row:hover .open-hint,.inbox-row:focus-visible .open-hint{opacity:1}
.more-row{font-size:var(--font-size-small);color:var(--text2);padding:5px 10px;justify-content:center}
.more-row:hover,.more-row:focus-visible{color:var(--text)}
.running-row{display:flex;align-items:center;gap:4px;border-radius:8px;min-width:0;
  transition:background-color var(--dur-quick) var(--ease-out)}
.running-row:hover{background:var(--hover)}
.running-main{display:flex;align-items:center;gap:10px;flex:1;min-width:0;border:0;padding:7px 4px 7px 10px;
  border-radius:8px;background:transparent;color:var(--text);font:inherit;text-align:left;cursor:pointer}
.running-main:focus-visible{outline:none;box-shadow:inset 0 0 0 2px var(--accent)}
.pulse-ring{width:18px;height:18px;border-radius:50%;background:var(--accentBg);
  display:inline-flex;align-items:center;justify-content:center;
  animation:tray-ring var(--dur-breathe) ease-in-out infinite}
.pulse-dot{width:8px;height:8px;border-radius:50%;background:var(--accent)}
.stop-btn{flex:none;border:0;margin-right:6px;padding:4px 8px;border-radius:6px;background:transparent;
  color:var(--text2);font:inherit;font-size:var(--font-size-small);font-weight:500;cursor:pointer;white-space:nowrap;
  transition:background-color var(--dur-quick) var(--ease-out),color var(--dur-quick) var(--ease-out)}
.stop-btn:hover,.stop-btn:focus-visible{background:var(--b2);color:var(--text);outline:none}
.stop-btn:disabled{opacity:.45;cursor:default}
.chevron{width:16px;height:16px;flex:none;display:inline-flex;align-items:center;justify-content:center;
  color:var(--text2);transition:transform var(--dur-quick) var(--ease-out)}
.chevron svg{width:14px;height:14px}
.chevron.expanded{transform:rotate(90deg)}
.subpanel{margin:2px 4px 4px 10px;padding:4px;border-radius:8px;background:var(--tert);
  border:1px solid var(--b1);display:flex;flex-direction:column;gap:1px}
.sub-header{padding:4px 8px 2px;font-size:var(--font-size-small);color:var(--text2);font-weight:500}
.sub-row{display:block;width:100%;border:0;padding:6px 8px;border-radius:6px;background:transparent;
  color:var(--text);font:inherit;font-size:var(--font-size-secondary);text-align:left;cursor:pointer;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  transition:background-color var(--dur-quick) var(--ease-out)}
.sub-row:hover,.sub-row:focus-visible{background:var(--hover);outline:none}
.sub-row:focus-visible{box-shadow:inset 0 0 0 2px var(--accent)}
.sub-row.accent{color:var(--accent);font-weight:500}
.sub-row:disabled{opacity:.45;cursor:default}
.shortcut{flex:none;font-size:var(--font-size-small);color:var(--text2);font-variant-numeric:tabular-nums;
  letter-spacing:.02em;padding-left:8px}
@keyframes popover-down{from{opacity:0;transform:translateY(-4px) scale(.985)}to{opacity:1;transform:none}}
@keyframes popover-up{from{opacity:0;transform:translateY(4px) scale(.985)}to{opacity:1;transform:none}}
@keyframes tray-ring{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(.88);opacity:.65}}
@media (prefers-reduced-motion:reduce){
  #host[data-visible="true"][data-platform="darwin"] .popover,
  #host[data-visible="true"][data-platform="win32"] .popover{animation:tray-fade var(--dur-reduced-motion) ease both}
  .pulse-ring{animation:none!important}
  .chevron{transition:none}
}
@keyframes tray-fade{from{opacity:0}to{opacity:1}}
</style></head><body><div id="host"></div></body></html>`;

function positionPopover(
  screen: typeof electron.screen,
  anchor: Electron.Rectangle | undefined,
  size: { width: number; height: number },
) {
  const validAnchor = anchor && (anchor.width > 0 || anchor.height > 0) ? anchor : undefined;
  const cursor = screen.getCursorScreenPoint();
  const display = validAnchor
    ? screen.getDisplayMatching(validAnchor)
    : screen.getDisplayNearestPoint(cursor);
  const area = display.workArea;
  const width = Math.max(1, Math.min(size.width, area.width - EDGE_MARGIN * 2));
  const height = Math.max(1, Math.min(size.height, area.height - EDGE_MARGIN * 2));

  const anchorX = validAnchor ? validAnchor.x + Math.round(validAnchor.width / 2) : cursor.x;
  const anchorTop = validAnchor ? validAnchor.y : cursor.y;
  const anchorBottom = validAnchor ? validAnchor.y + validAnchor.height : cursor.y;
  const isMac = process.platform === "darwin";
  // Align popover's right side near the tray icon (matching Design 12), clamped cleanly inside workArea.
  const desiredX = validAnchor
    ? validAnchor.x + validAnchor.width - width + (isMac ? 6 : 16)
    : anchorX - Math.round(width / 2);
  const x = Math.round(
    Math.min(
      Math.max(desiredX, area.x + EDGE_MARGIN),
      Math.max(area.x + EDGE_MARGIN, area.x + area.width - width - EDGE_MARGIN),
    ),
  );

  // Top bar (macOS menu bar / top panel) opens downward; bottom bar (Windows taskbar) opens upward.
  const inBottomHalf = anchorTop > area.y + area.height / 2;
  const desiredY = inBottomHalf
    ? Math.min(anchorTop, area.y + area.height) - height + (isMac ? -6 : BOTTOM_SHADOW_PAD - 6)
    : Math.max(anchorBottom, area.y) + (isMac ? 6 : -TOP_SHADOW_PAD + 4);
  const y = Math.round(
    Math.min(Math.max(desiredY, area.y), Math.max(area.y, area.y + area.height - height)),
  );
  return { x, y, width, height };
}

/**
 * Custom Design 12 menu-bar / tray popover window for macOS and Windows.
 * Uses the same script-less CSP + sandboxed preload architecture as the live island so it runs
 * identically inside both the macOS background owner and the embedded Windows desktop.
 */
export function createTrayPopoverWindow(options: {
  outputDir: string;
  logger?: Logger;
  onAction(action: Exclude<TrayPopoverAction, { kind: "size" | "close" }>): void;
  onWillShow?(): void;
}) {
  const { BrowserWindow, ipcMain, nativeTheme, screen, session } = electron;
  // Lightweight headless test fixtures mock only Tray/Menu; fall back to the native menu there.
  if (!BrowserWindow || !ipcMain || !screen || !session) return undefined;
  let window: Electron.BrowserWindow | undefined;
  let ready = false;
  let sized = false;
  let visible = false;
  let pendingShow = false;
  let showFallbackTimer: ReturnType<typeof setTimeout> | undefined;
  let openId = 0;
  let lastHiddenAt = 0;
  let anchor: Electron.Rectangle | undefined;
  let latestView: TrayPopoverView | undefined;
  let size = INITIAL;
  let destroyed = false;

  const logWarn = (event: string) => {
    options.logger?.warn(
      JSON.stringify({ module: "tray-popover", event, platform: process.platform }),
    );
  };

  const fromWindow = (event: Electron.IpcMainEvent) =>
    !!window &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame;

  const sendState = () => {
    if (!window || window.isDestroyed() || !ready || !latestView) return;
    window.webContents.send(TRAY_POPOVER_STATE, {
      ...latestView,
      theme: nativeTheme.shouldUseDarkColors ? "dark" : "light",
      visible,
      openId,
    });
  };

  const hide = () => {
    pendingShow = false;
    clearTimeout(showFallbackTimer);
    showFallbackTimer = undefined;
    if (!visible && (!window || window.isDestroyed() || !window.isVisible())) return;
    visible = false;
    lastHiddenAt = Date.now();
    sendState();
    if (window && !window.isDestroyed() && window.isVisible()) window.hide();
  };

  const reveal = () => {
    if (destroyed || !window || window.isDestroyed()) return;
    pendingShow = false;
    clearTimeout(showFallbackTimer);
    showFallbackTimer = undefined;
    visible = true;
    openId++;
    sendState();
    window.setBounds(positionPopover(screen, anchor, size));
    try {
      window.setAlwaysOnTop(true, "pop-up-menu");
    } catch {
      // Some window managers reject pop-up-menu level; show still works.
    }
    window.show();
    window.focus();
  };

  const ensureWindow = () => {
    if (destroyed) return;
    if (window && !window.isDestroyed()) return;
    session
      .fromPartition(PARTITION)
      .setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    const isMac = process.platform === "darwin";
    const created = new BrowserWindow({
      ...positionPopover(screen, anchor, size),
      show: false,
      frame: false,
      transparent: !isMac,
      ...(isMac
        ? {
            type: "panel",
            vibrancy: "menu",
            visualEffectState: "active",
            backgroundColor: "#00000000",
            roundedCorners: true,
            hasShadow: true,
          }
        : {
            hasShadow: false,
          }),
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: true,
      alwaysOnTop: true,
      webPreferences: {
        preload: join(options.outputDir, "..", "preload", "tray-popover.cjs"),
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    window = created;
    ready = false;
    sized = false;
    if (process.platform !== "win32") {
      try {
        // skipTransformProcessType keeps the dock-less background owner from becoming a regular app.
        created.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      } catch {
        // Compositors without cross-workspace pinning keep the popover on the active workspace.
      }
    }
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    created.webContents.on("preload-error", () => {
      logWarn("preload_failed");
      if (window === created && !created.isDestroyed()) created.destroy();
    });
    created.webContents.on("render-process-gone", () => {
      logWarn("renderer_gone");
      if (window === created && !created.isDestroyed()) created.destroy();
    });
    created.on("blur", () => {
      if (window === created && !created.isDestroyed()) hide();
    });
    created.once("closed", () => {
      if (window === created) {
        window = undefined;
        ready = false;
        sized = false;
        visible = false;
        pendingShow = false;
        clearTimeout(showFallbackTimer);
        showFallbackTimer = undefined;
      }
    });
    void created
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(TRAY_POPOVER_PAGE_HTML)}`)
      .catch(() => {
        logWarn("document_load_failed");
        if (window === created && !created.isDestroyed()) created.destroy();
      });
  };

  const onReady = (event: Electron.IpcMainEvent) => {
    if (!fromWindow(event)) return;
    ready = true;
    sendState();
    if (pendingShow) {
      if (sized) reveal();
      else {
        clearTimeout(showFallbackTimer);
        showFallbackTimer = setTimeout(() => {
          if (pendingShow) reveal();
        }, 200);
      }
    }
  };

  const onAction = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!fromWindow(event)) return;
    const parsed = TrayPopoverActionSchema.safeParse(raw);
    if (!parsed.success) return;
    if (parsed.data.kind === "size") {
      size = { width: parsed.data.width, height: parsed.data.height };
      sized = true;
      if (pendingShow) {
        reveal();
        return;
      }
      if (window && !window.isDestroyed()) {
        window.setBounds(positionPopover(screen, anchor, size));
      }
      return;
    }
    if (parsed.data.kind === "close") {
      hide();
      return;
    }
    // Keep the popover open for inline run-stop and routine pause/resume so the user sees feedback;
    // hide immediately for actions that open or close the app window.
    const keepOpen =
      parsed.data.kind === "stopRun" ||
      parsed.data.kind === "pauseRoutines" ||
      parsed.data.kind === "resumeRoutines";
    if (!keepOpen) hide();
    options.onAction(parsed.data);
  };

  ipcMain.on(TRAY_POPOVER_READY, onReady);
  ipcMain.on(TRAY_POPOVER_ACTION, onAction);
  nativeTheme.on("updated", sendState);

  return {
    update(view: TrayPopoverView) {
      if (destroyed) return;
      latestView = view;
      sendState();
    },
    toggle(nextAnchor?: Electron.Rectangle) {
      if (destroyed) return;
      if (visible && window && !window.isDestroyed() && window.isVisible()) {
        hide();
        return;
      }
      if (Date.now() - lastHiddenAt < TOGGLE_DEBOUNCE_MS) return;
      anchor = nextAnchor;
      options.onWillShow?.();
      if (!window || window.isDestroyed()) {
        pendingShow = true;
        ensureWindow();
        return;
      }
      if (!ready) {
        pendingShow = true;
        return;
      }
      reveal();
    },
    hide,
    isVisible: () => visible,
    destroy() {
      destroyed = true;
      visible = false;
      pendingShow = false;
      clearTimeout(showFallbackTimer);
      showFallbackTimer = undefined;
      ipcMain.off(TRAY_POPOVER_READY, onReady);
      ipcMain.off(TRAY_POPOVER_ACTION, onAction);
      nativeTheme.off("updated", sendState);
      if (window && !window.isDestroyed()) window.destroy();
      window = undefined;
    },
  };
}
