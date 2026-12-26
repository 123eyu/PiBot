import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Logger } from "@pibot/observability";
import type { LiveIslandPosition } from "@pibot/protocol";
import tokens from "@pibot/ui/tokens.css?raw";
import { BrowserWindow, ipcMain, nativeTheme, screen, session } from "electron";
import {
  type IslandAction,
  IslandActionSchema,
  type IslandPresentation,
  LIVE_ISLAND_ACTION,
  LIVE_ISLAND_READY,
  LIVE_ISLAND_STATE,
} from "../../shared/live-island.ts";
import { islandState } from "./island-state.ts";
import { ISLAND_VOICE_STYLE } from "./island-voice.ts";

const PARTITION = "pibot-island";
// The first frame before the preload reports the pill's laid-out size.
const INITIAL = { width: 660, height: 72 };
const TOP_GAP = 6;
// Let the OS compositor commit the hidden island on platforms without content protection.
const SCREENSHOT_SETTLE_MS = 40;
// Match --dur-move-out (220 ms) plus a small frame margin so the exit animation completes before hiding.
const HIDE_ANIMATION_MS = 230;
// The macOS panel needs to stay ordered in to avoid its show animation.
const FADE = process.platform === "darwin";
// macOS (NSWindowSharingNone) and Windows 10 2004+ / 11 (WDA_EXCLUDEFROMCAPTURE) exclude
// protected windows from captures directly; Linux has no reliable cross-compositor equivalent.
const SUPPORTS_CONTENT_PROTECTION = process.platform === "darwin" || process.platform === "win32";

export type IslandPriority = "normal" | "guard";
// Space between a dialog the island moves off and the island.
const AVOID_GAP = 12;

// The page colours invert (--prim pill, --bg text), paused computer-use uses --warn, finished uses
// --ok, expanded cards use --card / --text. Every colour and duration comes from the shared theme
// tokens. Images are the Bots' own re-encoded avatars, so `img-src data:` is the only source.
export const ISLAND_PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>${tokens}
html,body{margin:0;background:transparent;overflow:hidden;font-family:var(--font-sans);user-select:none;cursor:default}
#host{display:inline-flex;width:max-content;flex-direction:column;align-items:center;padding:4px 12px 14px;
  opacity:var(--island-opacity,1);
  transition:opacity var(--dur-quick) var(--ease-out)}
#host[data-state="visible"]{animation:island-in var(--dur-move) var(--ease-out) both}
#host[data-state="leaving"]{animation:island-out var(--dur-move-out) var(--ease-in) both;pointer-events:none}
.pill{display:flex;align-items:center;gap:10px;height:44px;box-sizing:border-box;padding:0 8px 0 9px;
  border-radius:var(--radius-pill);background:var(--prim);color:var(--bg);box-shadow:var(--shadow-island);
  font-size:var(--font-size-secondary);position:relative;z-index:2;cursor:grab;white-space:nowrap;
  transition:width var(--dur-move) var(--ease-out),height var(--dur-move) var(--ease-out),border-radius var(--dur-move) var(--ease-out),padding var(--dur-move) var(--ease-out),background-color var(--dur-move) var(--ease-out),color var(--dur-move) var(--ease-out)}
body[data-dragging="true"] .pill{cursor:grabbing}
.pill.full{width:520px;max-width:calc(var(--island-room,100vw) - 24px)}
.pill.avatars{gap:6px;padding:0 12px 0 9px}
.pill.guard{width:640px;max-width:calc(var(--island-room,100vw) - 24px);gap:8px;padding:0 7px 0 9px}
.pill.guard.clickable{cursor:pointer}
.pill.guard .face{background:transparent}
.pill.guard + .pill.guard{margin-top:6px}
.pill.guard.paused{background:var(--warn);color:var(--on-tone)}
.pill.guard.done{background:var(--ok);color:var(--on-tone)}
.pill.feedback{width:auto;min-width:220px;padding:0 16px;gap:8px}
.pill + .pill.feedback,.island-card + .pill.feedback,.peek + .pill.feedback{margin-top:6px;animation:card-drop var(--dur-move) var(--ease-out) both}
.pill.feedback[data-leaving="true"]{animation:card-collapse var(--dur-move-out) var(--ease-in) both;pointer-events:none}
.pill.feedback[data-tone="ok"]{background:var(--ok);color:var(--on-tone)}
.pill.feedback[data-tone="error"]{background:var(--danger);color:var(--on-tone)}
.face{width:26px;height:26px;flex:none;display:inline-flex;border-radius:50%;background:var(--bg);overflow:hidden}
.face.sm{width:18px;height:18px}
.face svg,.face img{width:100%;height:100%;display:block}
.details{display:flex;align-items:baseline;flex:1;min-width:0}
.text,.runner{min-width:0;overflow:hidden;text-overflow:ellipsis}
.runner{flex:none;max-width:38%;margin-left:4px}
.text b{font-weight:600}
.sep{opacity:.6}
.time{opacity:.72;font-variant-numeric:tabular-nums;font-size:var(--font-size-small);flex:none}
.dot{width:8px;height:8px;border-radius:50%;background:var(--avatar-pink);flex:none;
  animation:pulse var(--dur-pulse) ease-in-out infinite}
.dot.wait{background:var(--avatar-amber);animation:none}
.guard-dot{width:8px;height:8px;border-radius:50%;background:var(--avatar-pink);flex:none}
.pill.guard.background .guard-dot,.pill.guard.foreground .guard-dot{animation:pulse var(--dur-pulse) ease-in-out infinite}
.pill.guard.paused .guard-dot,.pill.guard.waiting .guard-dot,.pill.guard.done .guard-dot,.pill.guard.stopped .guard-dot{background:currentColor;animation:none}
.guard-text{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.guard-hint{flex:none;font-size:var(--font-size-small);opacity:.72;margin-right:2px;font-variant-numeric:tabular-nums}
.guard-btn{height:30px;padding:0 13px;border:0;border-radius:var(--radius-pill);font:inherit;font-size:var(--font-size-secondary);
  cursor:pointer;flex:none;background:color-mix(in srgb,currentColor 16%,transparent);color:inherit;
  transition:background-color var(--dur-quick) var(--ease-out),opacity var(--dur-quick) var(--ease-out)}
.guard-btn:hover{background:color-mix(in srgb,currentColor 26%,transparent)}
.guard-btn:focus-visible,.pager:focus-visible,.card-btn:focus-visible,.card-link:focus-visible,.guard-cycle:focus-visible{
  outline:2px solid var(--accent);outline-offset:2px}
.guard-btn.primary{background:var(--bg);color:var(--prim);font-weight:600;padding:0 15px}
.pill.guard.paused .guard-btn.primary,.pill.guard.done .guard-btn.primary{background:var(--on-tone);color:var(--avatar-ink)}
.guard-btn.primary:hover{opacity:.92}
.pager{display:inline-flex;align-items:center;gap:4px;margin-left:4px;padding:0 10px;height:28px;border:0;
  border-radius:var(--radius-pill);background:color-mix(in srgb,var(--bg) 18%,transparent);color:inherit;
  font:inherit;font-size:var(--font-size-small);font-variant-numeric:tabular-nums;cursor:pointer;flex:none;
  transition:background-color var(--dur-quick) var(--ease-out)}
.pager:hover{background:color-mix(in srgb,var(--bg) 28%,transparent)}
.pager svg{width:12px;height:12px;flex:none}
.island-card{width:540px;max-width:calc(var(--island-room,100vw) - 24px);box-sizing:border-box;
  margin-top:8px;padding:14px 16px;border-radius:var(--radius-card);
  background:var(--card);color:var(--text);border:1px solid var(--b2);box-shadow:var(--shadow-island);
  position:relative;z-index:2;display:flex;flex-direction:column;gap:10px;
  animation:card-drop var(--dur-move) var(--ease-out) both}
.island-card[data-leaving="true"],.tip-bar[data-leaving="true"]{animation:card-collapse var(--dur-move-out) var(--ease-in) both;pointer-events:none}
.card-head{display:flex;align-items:flex-start;gap:10px;min-width:0}
.card-icon{width:28px;height:28px;border-radius:8px;flex:none;display:inline-flex;align-items:center;
  justify-content:center;color:var(--on-tone);background:var(--accent)}
.card-icon[data-tone="amber"]{background:var(--avatar-amber);color:var(--avatar-ink)}
.card-icon[data-tone="pink"]{background:var(--avatar-pink)}
.card-icon[data-tone="danger"]{background:var(--danger)}
.card-icon svg{width:15px;height:15px}
.card-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.card-title{font-size:var(--font-size-body);font-weight:600;line-height:1.35;color:var(--text);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.island-card[data-full] .card-title{white-space:normal;overflow-wrap:anywhere}
.card-sub{font-size:var(--font-size-secondary);line-height:1.45;color:var(--text2);
  overflow-wrap:anywhere}
.ring{position:relative;width:36px;height:36px;flex:none;display:inline-flex;align-items:center;justify-content:center}
.ring[hidden]{display:none}
.ring svg{width:36px;height:36px;transform:rotate(-90deg)}
.ring-track{fill:none;stroke:var(--b2);stroke-width:2.5}
.ring-bar{fill:none;stroke:var(--accent);stroke-width:2.5;stroke-linecap:round;
  transition:stroke-dashoffset var(--dur-base) linear}
.ring-text{position:absolute;font-size:var(--font-size-small);font-variant-numeric:tabular-nums;
  color:var(--text);font-weight:600;letter-spacing:-0.02em}
.card-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:2px}
.card-left{display:flex;align-items:center;gap:8px;min-width:0}
.card-link{border:0;padding:4px 6px;margin-left:-6px;border-radius:8px;background:transparent;
  color:var(--text2);font:inherit;font-size:var(--font-size-secondary);cursor:pointer;white-space:nowrap;
  transition:background-color var(--dur-quick) var(--ease-out),color var(--dur-quick) var(--ease-out)}
.card-link:hover{background:var(--hover);color:var(--text)}
.card-check{display:inline-flex;align-items:center;gap:6px;font-size:var(--font-size-secondary);
  color:var(--text2);cursor:pointer;white-space:nowrap}
.card-check input{margin:0;width:14px;height:14px;accent-color:var(--prim)}
.card-actions{display:flex;align-items:center;gap:8px;margin-left:auto}
.card-btn{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 14px;border:1px solid var(--b2);border-radius:var(--radius-pill);
  background:var(--tert);color:var(--text);font:inherit;font-size:var(--font-size-secondary);font-weight:500;
  cursor:pointer;white-space:nowrap;transition:background-color var(--dur-quick) var(--ease-out),opacity var(--dur-quick) var(--ease-out)}
.card-btn:hover{background:var(--hover)}
.card-btn:disabled{opacity:.5;cursor:default}
.card-btn.primary{border-color:transparent;background:var(--prim);color:var(--onPrim);font-weight:600}
.card-btn.primary:hover{opacity:.92}
.card-kbd{font-family:var(--font-mono);font-size:var(--font-size-small);line-height:1.1;padding:1px 5px;
  border-radius:5px;border:1px solid var(--b2);background:color-mix(in srgb,var(--text) 6%,transparent);
  color:var(--text2);font-weight:500}
.card-btn.primary .card-kbd{border-color:color-mix(in srgb,var(--onPrim) 28%,transparent);
  background:color-mix(in srgb,var(--onPrim) 14%,transparent);color:inherit;opacity:.86}
.tip-bar{display:flex;align-items:center;gap:10px;max-width:calc(var(--island-room,100vw) - 24px);
  box-sizing:border-box;margin-top:8px;padding:8px 10px 8px 14px;border-radius:var(--radius-pill);
  background:var(--prim);color:var(--bg);box-shadow:var(--shadow-island);font-size:var(--font-size-secondary);
  position:relative;z-index:2;animation:card-drop var(--dur-move) var(--ease-out) both}
.tip-text{display:flex;align-items:center;gap:6px;flex-wrap:wrap;line-height:1.4}
.tip-text svg{width:16px;height:16px;flex:none}
.tip-bar kbd{font-family:var(--font-mono);font-size:var(--font-size-small);padding:1px 7px;
  border-radius:6px;background:color-mix(in srgb,var(--bg) 16%,transparent);color:inherit}
.guard-others{display:flex;align-items:center;gap:8px;width:596px;max-width:calc(var(--island-room,100vw) - 68px);
  box-sizing:border-box;margin-top:-10px;padding:15px 14px 8px;border-radius:0 0 16px 16px;
  background:color-mix(in srgb,var(--prim) 72%,var(--bg));color:var(--bg);box-shadow:var(--shadow-island);
  font-size:var(--font-size-small);position:relative;z-index:1;white-space:nowrap}
.guard-others-list{display:flex;align-items:center;gap:10px;flex:1;min-width:0;overflow:hidden}
.guard-other-chip{display:inline-flex;align-items:center;gap:5px;min-width:0;border:0;padding:0;
  background:transparent;color:inherit;font:inherit;cursor:pointer;opacity:.92;overflow:hidden;text-overflow:ellipsis}
.guard-other-chip:hover{opacity:1;text-decoration:underline}
.guard-cycle{border:0;padding:2px 8px;margin:-2px -4px -2px 0;border-radius:var(--radius-pill);
  background:transparent;color:inherit;font:inherit;font-size:var(--font-size-small);opacity:.88;cursor:pointer;flex:none}
.guard-cycle:hover{background:color-mix(in srgb,var(--bg) 16%,transparent);opacity:1}
.count{opacity:.85;margin-left:2px}
.peek{width:480px;height:10px;margin-top:-4px;border-radius:0 0 14px 14px;
  background:color-mix(in srgb,var(--prim) 55%,var(--bg));box-shadow:var(--shadow)}
.tooltip{box-sizing:border-box;max-width:560px;margin-top:6px;padding:5px 10px;
  border-radius:var(--radius-pill);background:var(--prim);color:var(--bg);font-size:var(--font-size-secondary);
  overflow-wrap:anywhere;pointer-events:none}
.details.flip{animation:flip var(--dur-small) var(--ease-out)}
@keyframes island-in{from{opacity:0;transform:translateY(calc(-1 * var(--move-card))) scale(.98)}to{opacity:var(--island-opacity,1);transform:none}}
@keyframes island-out{from{opacity:var(--island-opacity,1);transform:none}to{opacity:0;transform:translateY(calc(-1 * var(--move-card))) scale(.98)}}
@keyframes card-drop{from{opacity:0;transform:translateY(calc(-1 * var(--move-card))) scale(.98)}to{opacity:1;transform:none}}
@keyframes card-collapse{from{opacity:1;transform:none}to{opacity:0;transform:translateY(calc(-1 * var(--move-card))) scale(.98)}}
@keyframes pulse{50%{opacity:.35}}
@keyframes flip{from{opacity:0;transform:translateY(var(--move-menu))}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){
  #host{transition:opacity var(--dur-reduced-motion) ease}
  #host[data-state="visible"]{animation:island-fade-in var(--dur-reduced-motion) ease both}
  #host[data-state="leaving"]{animation:island-fade-out var(--dur-reduced-motion) ease both}
  .pill{transition:opacity var(--dur-reduced-motion) ease,background-color var(--dur-reduced-motion) ease,color var(--dur-reduced-motion) ease}
  .island-card,.tip-bar,.pill + .pill.feedback,.island-card + .pill.feedback,.peek + .pill.feedback{animation:fade-in var(--dur-reduced-motion) ease both}
  .island-card[data-leaving="true"],.tip-bar[data-leaving="true"],.pill.feedback[data-leaving="true"]{animation:fade-out var(--dur-reduced-motion) ease both}
  .details.flip{animation:fade-in var(--dur-reduced-motion) ease both}
  .dot,.guard-dot{animation:none!important}
}
@keyframes island-fade-in{from{opacity:0}to{opacity:var(--island-opacity,1)}}
@keyframes island-fade-out{from{opacity:var(--island-opacity,1)}to{opacity:0}}
@keyframes fade-in{from{opacity:0}to{opacity:1}}
@keyframes fade-out{from{opacity:1}to{opacity:0}}
${ISLAND_VOICE_STYLE}
</style></head><body><div id="host" role="status" aria-live="polite"></div></body></html>`;

/**
 * The live island window shows without taking focus (`showInactive`). On macOS and Windows it
 * enables OS content protection (`setContentProtection(true)`) so computer-use screenshots never
 * see it without hiding or flickering; Linux has no reliable cross-compositor exclusion and keeps
 * hiding during screenshots.
 */
export function createIslandWindow(options: {
  dataDir?: string;
  outputDir: string;
  logger: Logger;
  open(key: string): void | Promise<void>;
  onGuardAction?(action: unknown): void;
  onIslandAction?(
    action: Exclude<IslandAction, { kind: "size" | "drag" | "guard" | "open" | "focus" }>,
  ): void;
}) {
  const persisted = options.dataDir ? islandState(options.dataDir, options.logger) : undefined;
  let window: BrowserWindow | undefined;
  let ready = false;
  let canShow = false;
  let contentProtectionActive = false;
  let focusableForCard = false;
  let latest: IslandPresentation["view"] | undefined;
  let priority: IslandPriority = "normal";
  let suppressedCount = 0;
  let size = INITIAL;
  let customPosition: LiveIslandPosition | null = persisted?.position ?? null;
  let anchorWidth: number | undefined;
  let drag: { cursor: Electron.Point; origin: Electron.Rectangle } | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const hasInteractiveCard = (view: IslandPresentation["view"] | undefined) =>
    Boolean(
      view?.guard?.rows.some((row) => !!row.confirm) || view?.items.some((item) => !!item.card),
    );
  const resetFocusable = (target: BrowserWindow) => {
    if (!focusableForCard || process.platform === "win32" || target.isDestroyed()) return;
    focusableForCard = false;
    target.setFocusable(false);
  };
  const clearHideTimer = () => {
    if (!hideTimer) return;
    clearTimeout(hideTimer);
    hideTimer = undefined;
  };
  const report = (event: "create" | "show" | "failed", reason: string) => {
    const line = JSON.stringify({
      module: "live-island",
      event,
      platform: process.platform,
      reason,
    });
    if (event === "failed") options.logger.warn(line);
    else options.logger.info(line);
  };
  const clampToDisplay = (
    x: number,
    y: number,
    width: number,
    height: number,
    refPoint: { x: number; y: number },
  ) => {
    const area = screen.getDisplayNearestPoint(refPoint).workArea;
    const clampedWidth = Math.max(1, Math.min(width, area.width));
    const clampedHeight = Math.max(1, Math.min(height, area.height));
    return {
      x: Math.round(
        Math.min(Math.max(x, area.x), Math.max(area.x, area.x + area.width - clampedWidth)),
      ),
      y: Math.round(
        Math.min(Math.max(y, area.y), Math.max(area.y, area.y + area.height - clampedHeight)),
      ),
      width: clampedWidth,
      height: clampedHeight,
    };
  };
  /**
   * Keeps the island off a dialog the person has to answer (a "needs you" card names it): below
   * the dialog when there is room on its display, else above it, else where it was. The island's
   * own place is not changed; it returns there once the card is gone.
   */
  const offDialog = (rect: Electron.Rectangle): Electron.Rectangle => {
    const avoid = latest?.items.find(
      (item) => item.card?.cardType === "handoff" && item.card.avoid,
    )?.card;
    const box = avoid?.cardType === "handoff" ? avoid.avoid : undefined;
    if (!box) return rect;
    const overlaps =
      rect.x < box.x + box.width &&
      box.x < rect.x + rect.width &&
      rect.y < box.y + box.height &&
      box.y < rect.y + rect.height;
    if (!overlaps) return rect;
    const area = screen.getDisplayMatching({
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.max(1, Math.round(box.width)),
      height: Math.max(1, Math.round(box.height)),
    }).workArea;
    const below = Math.round(box.y + box.height + AVOID_GAP);
    if (below + rect.height <= area.y + area.height) return { ...rect, y: below };
    const above = Math.round(box.y - AVOID_GAP - rect.height);
    if (above >= area.y) return { ...rect, y: above };
    return rect;
  };
  const bounds = () => offDialog(placed());
  const placed = () => {
    if (customPosition) {
      const refWidth = anchorWidth ?? size.width;
      const x = customPosition.x + Math.round((refWidth - size.width) / 2);
      return clampToDisplay(x, customPosition.y, size.width, size.height, {
        x: customPosition.x + Math.round(refWidth / 2),
        y: customPosition.y + Math.round(size.height / 2),
      });
    }
    const area = screen.getPrimaryDisplay().workArea;
    const gap = Math.min(TOP_GAP, Math.max(0, area.height - 1));
    const width = Math.max(1, Math.min(size.width, area.width));
    return {
      width,
      height: Math.max(1, Math.min(size.height, area.height - gap)),
      x: Math.round(area.x + (area.width - width) / 2),
      y: area.y + gap,
    };
  };
  const applyLevel = (target: BrowserWindow) => {
    try {
      target.setAlwaysOnTop(true, priority === "guard" ? "screen-saver" : "pop-up-menu");
    } catch {
      // Wayland compositors may reject always-on-top pinning; degrade gracefully.
    }
  };
  const applyHiddenVisual = (target: BrowserWindow) => {
    if (!FADE) {
      if (target.isVisible()) target.hide();
      return;
    }
    // Setting alpha to 0 avoids macOS's panel open/close animation and drops the window from
    // CGWindowListCopyWindowInfo / screenWindows occlusion checks (`kCGWindowAlpha === 0`).
    target.setOpacity(0);
    target.setIgnoreMouseEvents(true);
  };
  const applyVisibleVisual = (target: BrowserWindow) => {
    if (suppressedCount > 0 || !latest || !canShow || target.isDestroyed()) return;
    if (!target.isVisible()) {
      try {
        target.showInactive();
        if (target.isVisible()) report("show", "shown_inactive");
        else report("failed", "window_not_visible");
      } catch {
        report("failed", "show_inactive_failed");
      }
    }
    if (FADE) {
      target.setIgnoreMouseEvents(false);
      target.setOpacity(1);
    }
  };
  const send = () => {
    if (!window || window.isDestroyed() || !ready) return;
    window.webContents.send(
      LIVE_ISLAND_STATE,
      latest ? { ...latest, theme: nativeTheme.shouldUseDarkColors ? "dark" : "light" } : null,
    );
  };
  const fromWindow = (event: Electron.IpcMainEvent) =>
    !!window && !window.isDestroyed() && event.sender === window.webContents;
  const onReady = (event: Electron.IpcMainEvent) => {
    if (!fromWindow(event)) return;
    ready = true;
    send();
    // The X11 owner can start with no mapped windows. The preload is ready even when
    // Chromium hasn't produced the hidden window's first compositor frame.
    if (process.platform === "linux" && window) {
      canShow = true;
      applyVisibleVisual(window);
    }
  };
  const open = async (clicked: BrowserWindow, key: string) => {
    if (process.platform === "win32" && !clicked.isDestroyed() && !clicked.isFocused()) {
      // A click on a focusable window already activates the owner; reinforce if focus slipped.
      clicked.focus();
    }
    await options.open(key);
  };
  const onAction = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!latest || !fromWindow(event)) return;
    const parsed = IslandActionSchema.safeParse(raw);
    if (!parsed.success) return;
    if (parsed.data.kind === "size") {
      size = { width: parsed.data.width, height: parsed.data.height };
      if (customPosition && anchorWidth === undefined) anchorWidth = size.width;
      if (!drag && window && !window.isDestroyed()) window.setBounds(bounds());
      return;
    }
    if (parsed.data.kind === "drag") {
      if (!window || window.isDestroyed()) {
        drag = undefined;
        return;
      }
      if (parsed.data.phase === "start") {
        drag = { cursor: screen.getCursorScreenPoint(), origin: window.getBounds() };
        return;
      }
      if (!drag) return;
      const cursor = screen.getCursorScreenPoint();
      const next = clampToDisplay(
        drag.origin.x + (cursor.x - drag.cursor.x),
        drag.origin.y + (cursor.y - drag.cursor.y),
        drag.origin.width,
        drag.origin.height,
        cursor,
      );
      window.setBounds(next);
      if (parsed.data.phase === "end") {
        drag = undefined;
        customPosition = { x: next.x, y: next.y };
        anchorWidth = next.width;
        persisted?.save(customPosition);
      }
      return;
    }
    if (parsed.data.kind === "guard") {
      options.onGuardAction?.(parsed.data.action);
      return;
    }
    if (parsed.data.kind === "focus") {
      if (window && !window.isDestroyed() && hasInteractiveCard(latest)) {
        if (process.platform !== "win32" && !focusableForCard) {
          window.setFocusable(true);
          focusableForCard = true;
        }
        if (!window.isFocused()) window.focus();
      }
      return;
    }
    if (parsed.data.kind === "open") {
      const { key } = parsed.data;
      if (window && latest.items.some((item) => item.key === key))
        void open(window, key).catch(() => report("failed", "open_failed"));
      return;
    }
    if (
      parsed.data.kind === "guardOpen" &&
      process.platform === "win32" &&
      window &&
      !window.isDestroyed() &&
      !window.isFocused()
    ) {
      window.focus();
    }
    options.onIslandAction?.(parsed.data);
  };
  // The work area moves with the menu bar, Dock, taskbar and display changes.
  const onDisplay = () => {
    if (!drag && window && !window.isDestroyed()) window.setBounds(bounds());
  };
  ipcMain.on(LIVE_ISLAND_READY, onReady);
  ipcMain.on(LIVE_ISLAND_ACTION, onAction);
  nativeTheme.on("updated", send);
  screen.on("display-metrics-changed", onDisplay);
  screen.on("display-added", onDisplay);
  screen.on("display-removed", onDisplay);

  const create = (title: string) => {
    session
      .fromPartition(PARTITION)
      .setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    const created = new BrowserWindow({
      ...bounds(),
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // Windows blocks SetForegroundWindow after clicking a WS_EX_NOACTIVATE window when another
      // app holds foreground lock; showing with showInactive() still keeps display non-activating.
      focusable: process.platform === "win32",
      alwaysOnTop: true,
      hasShadow: false,
      title,
      // A non-activating panel on macOS: clicks work without pulling focus from the user's app.
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: {
        preload: join(options.outputDir, "..", "preload", "live-island.cjs"),
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    window = created;
    contentProtectionActive = false;
    report("create", "window_created");
    const fail = (reason: string) => {
      if (window !== created || created.isDestroyed()) return;
      report("failed", reason);
      created.destroy();
    };
    try {
      applyLevel(created);
      if (SUPPORTS_CONTENT_PROTECTION) {
        try {
          // Exclude Live Island from screen captures (macOS NSWindowSharingNone / Windows
          // WDA_EXCLUDEFROMCAPTURE) so screenshots never see or flicker-hide the control bar.
          created.setContentProtection(true);
          contentProtectionActive = true;
        } catch {
          // If the OS rejects content protection, withHiddenForScreenshot falls back to hiding.
          contentProtectionActive = false;
        }
      }
      if (process.platform !== "win32") {
        try {
          // skipTransformProcessType keeps the dock-less background owner from becoming a regular app.
          created.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
          });
        } catch {
          // Wayland compositors may not support cross-workspace pinning; keep the window usable.
        }
      }
      created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      created.webContents.on("will-navigate", (event) => event.preventDefault());
      created.webContents.on("preload-error", () => fail("preload_failed"));
      created.webContents.on("render-process-gone", () => fail("renderer_gone"));
      created.on("blur", () => resetFocusable(created));
      created.once("closed", () => {
        if (window === created) {
          window = undefined;
          ready = false;
          canShow = false;
          contentProtectionActive = false;
          focusableForCard = false;
          drag = undefined;
        }
      });
      const showWhenReady = () => {
        if (window !== created || created.isDestroyed()) return;
        canShow = true;
        applyVisibleVisual(created);
      };
      if (process.platform === "darwin") created.once("ready-to-show", showWhenReady);
      // Windows can defer a hidden transparent window's first paint. Its document load does
      // not need a compositor frame, and showing the transparent page won't steal focus.
      void created
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(ISLAND_PAGE_HTML)}`)
        .then(
          () => {
            if (process.platform === "win32") showWhenReady();
          },
          () => fail("document_load_failed"),
        );
    } catch {
      fail("window_setup_failed");
      window = undefined;
    }
  };

  return {
    show({ title, view }: IslandPresentation, nextPriority: IslandPriority = "normal") {
      clearHideTimer();
      latest = view;
      const levelChanged = priority !== nextPriority;
      priority = nextPriority;
      if (!window || window.isDestroyed()) {
        try {
          create(title);
        } catch {
          report("failed", "window_create_failed");
        }
      } else {
        if (window.getTitle() !== title) window.setTitle(title);
        if (levelChanged) applyLevel(window);
        if (!hasInteractiveCard(view)) resetFocusable(window);
        applyVisibleVisual(window);
      }
      send();
    },
    hide() {
      drag = undefined;
      priority = "normal";
      if (!latest) return;
      latest = undefined;
      // Opacity and click-through do not necessarily dispatch pointerleave to the document.
      send();
      if (!window || window.isDestroyed()) return;
      resetFocusable(window);
      if (FADE) window.setIgnoreMouseEvents(true);
      clearHideTimer();
      const target = window;
      hideTimer = setTimeout(() => {
        hideTimer = undefined;
        if (!latest && window === target && !target.isDestroyed()) applyHiddenVisual(target);
      }, HIDE_ANIMATION_MS);
    },
    /**
     * Steps aside while a Bot presses, drags or scrolls at a point the island covers (macOS): it
     * floats above every app and can be put anywhere, so it would take the click itself, and the
     * input guard refuses the step. Anywhere else it stays, with its stop button in reach.
     */
    async withHiddenAt<T>(points: { x: number; y: number }[], fn: () => Promise<T>): Promise<T> {
      const target = window;
      if (!FADE || !target || target.isDestroyed() || !target.isVisible()) return fn();
      const at = target.getBounds();
      const covered = points.some(
        (p) => p.x >= at.x && p.x < at.x + at.width && p.y >= at.y && p.y < at.y + at.height,
      );
      if (!covered) return fn();
      suppressedCount++;
      clearHideTimer();
      applyHiddenVisual(target);
      try {
        return await fn();
      } finally {
        suppressedCount = Math.max(0, suppressedCount - 1);
        if (suppressedCount === 0 && !target.isDestroyed() && latest && canShow)
          applyVisibleVisual(target);
      }
    },
    async withHiddenForScreenshot<T>(fn: () => Promise<T>): Promise<T> {
      // On macOS and Windows with OS content protection active, screen captures already exclude
      // Live Island natively, so no hiding or settle delay is needed. Linux keeps hiding.
      if (contentProtectionActive) return fn();
      suppressedCount++;
      const shouldHide =
        suppressedCount === 1 && !!window && !window.isDestroyed() && !!latest && canShow;
      if (shouldHide && window) {
        clearHideTimer();
        applyHiddenVisual(window);
        await delay(SCREENSHOT_SETTLE_MS);
      }
      try {
        return await fn();
      } finally {
        suppressedCount = Math.max(0, suppressedCount - 1);
        if (suppressedCount === 0 && window && !window.isDestroyed() && latest && canShow) {
          applyVisibleVisual(window);
        }
      }
    },
    resetPosition() {
      drag = undefined;
      customPosition = null;
      anchorWidth = undefined;
      persisted?.save(null);
      if (window && !window.isDestroyed()) window.setBounds(bounds());
    },
    destroy() {
      clearHideTimer();
      drag = undefined;
      suppressedCount = 0;
      ipcMain.off(LIVE_ISLAND_READY, onReady);
      ipcMain.off(LIVE_ISLAND_ACTION, onAction);
      nativeTheme.off("updated", send);
      screen.off("display-metrics-changed", onDisplay);
      screen.off("display-added", onDisplay);
      screen.off("display-removed", onDisplay);
      if (window && !window.isDestroyed()) window.destroy();
      window = undefined;
    },
  };
}
