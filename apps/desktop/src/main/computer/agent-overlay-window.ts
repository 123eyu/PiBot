import { join } from "node:path";
import type { AgentOverlayWindow, OverlayRect, OverlayRenderState } from "@pibot/computer-use/host";
import type { Logger } from "@pibot/observability";
import overlayCss from "@pibot/ui/agent-overlay.css?raw";
import tokens from "@pibot/ui/tokens.css?raw";
import { BrowserWindow, nativeTheme, screen, session } from "electron";
import { AGENT_OVERLAY_PERSON, AGENT_OVERLAY_STATE } from "../../shared/agent-overlay.ts";

const PARTITION = "pibot-agent-overlay";

/**
 * How often the overlay re-stacks above the operated window while shown. The window it sits on
 * moves in the stack on its own (the person clicks it, a borrowed step brings it forward, another
 * app comes forward); re-stacking in place is a single window-server call and changes nothing on
 * screen. The person's mouse is looked at as often: the page hides the avatar when it comes near.
 */
const RESTACK_MS = 250;

// Only theme tokens and the shared overlay styles; images are the Bots' own re-encoded avatars.
const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>${tokens}
${overlayCss}
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;user-select:none;cursor:default}
#root{position:fixed;inset:0;border-radius:10px}
</style></head><body><div id="root"></div></body></html>`;

/**
 * macOS and Windows can lay a click-through window over another app and keep it out of captures.
 * Linux has no capture exclusion, so its runs show in the island only.
 */
export function agentOverlaySupported(platform: NodeJS.Platform = process.platform) {
  return platform === "darwin" || platform === "win32";
}

/**
 * One overlay window over the window a Bot operates: the glow, the Bot's cursor and its avatar.
 * It never takes focus or a click (its corner is where many apps have "Send"), is excluded from
 * screen capture where the OS allows it, and steps out for Pi Bot's own screenshots (`conceal`).
 *
 * It is stacked just above the operated window, not above every app: a Bot now often works in a
 * window behind the person's app, and a glow floating over their app looked like the Bot had
 * taken their screen. Whatever covers the operated window covers the overlay, and it comes
 * forward with that window. The stop control is in the island, on the shortcut and in the tray.
 */
export function createAgentOverlayWindow(options: {
  outputDir: string;
  logger: Logger;
}): AgentOverlayWindow | undefined {
  if (!agentOverlaySupported()) return undefined;
  let window: BrowserWindow | undefined;
  let ready = false;
  let latest: OverlayRenderState | undefined;
  let latestBounds: OverlayRect | undefined;
  let concealed = false;
  let person: { x: number; y: number } | undefined;
  let latestWindowId: string | undefined;
  /** The operated window is out of sight: so is the overlay. */
  let latestHidden = false;
  /** Stacking above the operated window failed (it is gone, or the OS refused): stay hidden. */
  let unstackable = false;
  let restack: ReturnType<typeof setInterval> | undefined;

  const send = () => {
    if (!window || window.isDestroyed() || !ready || !latest) return;
    window.webContents.send(AGENT_OVERLAY_STATE, {
      ...latest,
      theme: nativeTheme.shouldUseDarkColors ? "dark" : "light",
    });
  };
  /** Tells the page where the person's mouse is over this window; both are in screen points. */
  const lookForPerson = () => {
    if (!window || window.isDestroyed() || !ready) return;
    const at = screen.getCursorScreenPoint();
    const box = window.getBounds();
    const x = at.x - box.x;
    const y = at.y - box.y;
    const over = x >= 0 && y >= 0 && x < box.width && y < box.height ? { x, y } : undefined;
    if (over?.x === person?.x && over?.y === person?.y) return;
    person = over;
    window.webContents.send(AGENT_OVERLAY_PERSON, over ?? null);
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
  /**
   * Orders the overlay just above the operated window (macOS: that CGWindowID; Windows: that
   * HWND). Electron throws when the id names no window. A window that cannot be stacked keeps
   * the overlay hidden rather than floating it over the person's app: the island has the stop.
   */
  const stack = () => {
    if (!window || window.isDestroyed()) return;
    // A caller that names no window keeps the old floating overlay.
    const floating = latestWindowId === undefined;
    if (window.isAlwaysOnTop() !== floating) window.setAlwaysOnTop(floating, "floating");
    if (!latestWindowId) return;
    try {
      window.moveAbove(`window:${latestWindowId}:0`);
      unstackable = false;
    } catch {
      if (!unstackable)
        options.logger.warn(JSON.stringify({ module: "agent-overlay", event: "unstackable" }));
      unstackable = true;
    }
  };
  const stopRestack = () => {
    if (restack) clearInterval(restack);
    restack = undefined;
  };
  const reveal = () => {
    if (!window || window.isDestroyed() || !ready || concealed || !latest) return;
    if (!window.isVisible()) {
      // Shown transparent first: showing orders a window to the front of its level, and it
      // must not flash over the person's app before it is stacked down onto its window.
      window.setOpacity(0);
      window.showInactive();
    }
    stack();
    if (unstackable || latestHidden) {
      window.setOpacity(0);
      return;
    }
    lookForPerson();
    window.setOpacity(1);
    restack ??= setInterval(() => {
      if (!window || window.isDestroyed() || concealed || latestHidden || !window.isVisible())
        return;
      lookForPerson();
      const was = unstackable;
      stack();
      // Only a change of state touches opacity.
      if (unstackable !== was) {
        if (unstackable) window.setOpacity(0);
        else reveal();
      }
    }, RESTACK_MS);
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
    // Normal window level: stacking is relative to the operated window, which lives there too.
    created.setAlwaysOnTop(false);
    // Screen sharing and other capture tools skip it where the OS supports exclusion.
    created.setContentProtection(true);
    // For good: whatever lies under it gets every click, the person's and the Bot's.
    created.setIgnoreMouseEvents(true);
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
        stopRestack();
        window = undefined;
        ready = false;
        person = undefined;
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

  nativeTheme.on("updated", send);

  return {
    show(state, bounds, on) {
      latest = state;
      latestBounds = bounds;
      latestWindowId = on?.windowId;
      latestHidden = on?.hidden === true;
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
      // macOS: alpha 0 drops the window from window lists and captures without a hide animation.
      window.setOpacity(0);
      // Windows keeps listing a transparent window. It lies exactly over the operated one, so a
      // picture of the screen had that whole window painted over as another app's.
      if (process.platform === "win32") window.hide();
    },
    reveal() {
      concealed = false;
      reveal();
    },
    destroy() {
      nativeTheme.off("updated", send);
      stopRestack();
      if (window && !window.isDestroyed()) window.destroy();
      window = undefined;
      latest = undefined;
    },
  };
}
