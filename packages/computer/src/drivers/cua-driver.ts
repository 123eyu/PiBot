import { setTimeout } from "node:timers/promises";
import type { ComputerUiAction } from "@pibot/protocol-base";
import type {
  AppInfo as CuaAppInfo,
  CuaDriverLike,
  WindowInfo as CuaWindowInfo,
} from "@trycua/cua-driver";
import { z } from "zod";
import { ComputerError, deliveryUnknown, keyAfterText, notDelivered } from "../core/errors.ts";
import type {
  AppInfo,
  ComputerDriver,
  DriverFeatures,
  InstalledApp,
  KeysStep,
  Platform,
  Point,
  PointerStep,
  RawElement,
  SessionState,
  UiEffect,
  WindowCapture,
  WindowInfo,
} from "../core/types.ts";
import { offscreenDetail } from "../core/window-visibility.ts";
import {
  type CuaArgs,
  type CuaClient,
  createCuaClient,
  FOCUS_LEFT,
  keptSelected,
} from "../cua/client.ts";
import type { Cua } from "../cua/loader.ts";
import { assertAppShortcut } from "../guard/foreground.ts";
import { keyPresses } from "../guard/key-sequence.ts";
import { capturePrimaryDisplay } from "./display-capture.ts";
import { PERSON_CAME } from "./native-input.ts";
import { documentPlace } from "./window-document.ts";

export interface CuaDriverOptions {
  platform: Platform;
  load(): Promise<Cua>;
  connect?(module: Cua): Promise<CuaDriverLike>;
  features: DriverFeatures;
  /**
   * How this platform names an app for grants (bundle id / exe name / app name). `apps` is the
   * whole list the row came from: Windows needs it to give a running packaged process the same
   * id (AUMID) as its installed row.
   */
  appId(app: CuaAppInfo, apps: readonly CuaAppInfo[]): string;
  /**
   * Completes Cua's app rows before anything names them (Windows: image paths of running
   * packaged apps). Every list goes through it, so all callers see the same identities.
   */
  enrichApps?(apps: readonly CuaAppInfo[], signal?: AbortSignal): Promise<CuaAppInfo[]>;
  session(signal?: AbortSignal): Promise<SessionState>;
  timeoutMs?: number;
  /** Told the app and the menu's title when a menu the driver opened may still be open. */
  menuLeft?: (pid: number, title: string) => void;
}

/**
 * The running rows of one Cua app list, named by the platform's `appId`. Windows maps them itself
 * because a frame-hosted app's identity is proven by the installed rows of the same list, and a
 * second Cua call would cost another round trip.
 */
export function runningAppRows(
  apps: readonly CuaAppInfo[],
  appId: (app: CuaAppInfo, apps: readonly CuaAppInfo[]) => string,
): AppInfo[] {
  return apps
    .filter((a) => a.running && a.pid > 0)
    .map((a) => ({ id: appId(a, apps), name: a.name, pid: a.pid, active: a.active }));
}

/**
 * Win32 parks a minimized window at (-32000, -32000); frame-bounds readings land a few pixels
 * off it, and no display reaches that far. Cua's Windows rows document `minimized`, but the
 * position is Windows' own answer and costs nothing, so a row that leaves the flag out is not
 * taken for a visible window.
 */
const PARKED_AT_OR_BELOW = -31_900;

/** Whether a rectangle sits where Win32 parks a minimized window (nothing on screen reaches it). */
export function parkedRect(rect: { x: number; y: number }): boolean {
  return rect.x <= PARKED_AT_OR_BELOW && rect.y <= PARKED_AT_OR_BELOW;
}

/** Cua's ActionEffect: 0 confirmed, 3 suspected no-op; partial and unverifiable say neither. */
const uiEffect = (effect: number | undefined): UiEffect =>
  effect === 0 ? "confirmed" : effect === 3 ? "suspected_noop" : "unverified";

/** A press the driver carried out by selecting the item is "unverifiable" and says so in its evidence. */
const pressEffect = (
  action: { effect: number; evidence?: readonly { detail?: string }[] } | undefined,
): UiEffect => {
  const effect = uiEffect(action?.effect);
  const selected = action?.evidence?.some((e) => e.detail?.startsWith("selected:"));
  return effect === "unverified" && selected ? "selected" : effect;
};

function windowOf(w: CuaWindowInfo): WindowInfo {
  return {
    id: w.windowId.toString(),
    pid: w.pid ?? 0,
    title: w.title,
    bounds: { x: w.bounds.x, y: w.bounds.y, width: w.bounds.width, height: w.bounds.height },
    onScreen: w.isOnScreen,
    minimized: w.minimized === true || parkedRect(w.bounds),
    onCurrentSpace: w.onCurrentSpace ?? w.isOnScreen,
    layer: w.layer ?? 0,
    ...(w.zIndex == null ? {} : { z: Number(w.zIndex) }),
  };
}

/** The window answered, and named nothing that is in it. */
const TREE_EMPTY = "window_tree_empty";

/**
 * Why Cua returned no tree. Windows on another Space / full-screen app cannot be read in the
 * background; a just-launched app answers empty for a moment (ax_app_launching). A tree that came
 * back empty for no known reason has its own name: the advice behind it mentions a launch, and an
 * app that had been open for long was reported as still starting.
 */
function degraded(reason: string): ComputerError {
  if (/^(?:ax|atspi)_tree_empty\b/i.test(reason))
    return new ComputerError("driver_error", TREE_EMPTY);
  const code = reason.replace(/[^a-z0-9_]/gi, "").slice(0, 60);
  // Cua cannot map a window id to its AX window. A just-created window settles within a
  // moment, which is why `waitUntilVisible` keeps polling on SETTLING details — keep that prefix
  // (`ax_window_unresolved`) so an app that is still starting up is retried instead of refused.
  // The lasting causes (Stage Manager's side strip, another desktop Space, anything else that keeps
  // the AX window away) are indistinguishable here: this layer only has the window id, and Stage
  // Manager is a user setting it does not read. So the detail names the symptom rather than guessing
  // one cause; failureText lists the common ones for the model.
  if (/unresolved/i.test(reason))
    return new ComputerError("needs_foreground", "ax_window_unresolved_background_unreadable");
  if (/space|offscreen|minimi/i.test(reason)) return new ComputerError("needs_foreground", code);
  if (/launch/i.test(reason)) return new ComputerError("driver_error", "app_launching_retry");
  if (/permission|trust/i.test(reason)) return new ComputerError("permission_missing", code);
  return new ComputerError("window_not_found", code);
}

/**
 * Why a window gave no picture, as a hint the model can act on (restore / open a window). The
 * owner's Notes screenshots failed this way as an opaque driver_error.
 */
function uncapturable(window: WindowInfo): string {
  return offscreenDetail(window) ?? "window_not_capturable";
}

function decodeBase64(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, "base64"));
}

/**
 * Cua gives each element 2 s to answer and then goes on without what is inside it. A read that
 * took less than that as a whole cannot have run into it.
 */
const AX_ANSWER_MS = 1_900;
/**
 * Keys that may go out as one run. A sheet that opens half way counts as the same window for the
 * driver, so a key that could press a button there (return, space) is always sent on its own.
 */
const RUN_KEYS = new Set(["up", "down", "left", "right", "pageup", "pagedown"]);
/** About half a second of keys: "stop" is only heard between two runs. */
const RUN_PRESSES = 25;
/** Progress bars and spinners (AX, UIA and AT-SPI role names). */
const BUSY_ROLE = /^(?:AX(?:BusyIndicator|ProgressIndicator)|ProgressBar|progress bar)$/i;
/** What the Linux driver puts there when a field's text could not be read; it is not the text. */
const UNREAD_VALUE = "value could not be read";
/** Containers without a row of their own can go deeper than the deepest row; far from the limit. */
const DEPTH_MARGIN = 16;
/** The least of the driver's reasons, so when it is the one given it is the only one. */
const MENUS_COLLAPSED = "menus_collapsed";

/** How the entry of the evidence starts that says where the element was and is. */
const REVEAL = "reveal: ";
const RevealSchema = z.object({
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  rect_before: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  settled: z.literal(true),
  in_view: z.boolean().nullish(),
});

/**
 * An element that did not move may only not have moved yet, unless the driver saw it in view. A web
 * page may also answer with a thin strip at its edge for an element that is out of view.
 */
function cameToRest(action: { evidence?: readonly { detail?: string }[] } | undefined) {
  const said = action?.evidence?.find((e) => e.detail?.startsWith(REVEAL))?.detail;
  if (!said || said.length > 4096) return false;
  try {
    const answer = RevealSchema.parse(JSON.parse(said.slice(REVEAL.length)));
    const { rect, rect_before: before } = answer;
    const moved = rect.some((n, i) => Math.abs(n - (before[i] ?? n)) >= 1);
    return rect[2] > 2 && rect[3] > 2 && (moved || answer.in_view === true);
  } catch {
    return false;
  }
}

/**
 * The Cua-backed parts shared by every platform: apps, windows, tree, element actions,
 * window screenshots, keys and window-local pixel input. Platform files override what Cua
 * does badly there (macOS: coordinate clicks).
 */
export function createCuaComputerDriver(options: CuaDriverOptions) {
  let client: CuaClient | undefined;
  let starting: Promise<CuaClient> | undefined;
  // Cua pixel input is window-local in its own screenshot's pixels; remember each window's
  // pixels-per-point from the last capture so pointer steps need no extra capture.
  const scales = new Map<string, number>();
  // On macOS Cua holds each action's answer for up to 1 s while it watches for windows the
  // action opens. Pi Bot never reads that report (it reads the window again before acting on it),
  // so the wait was most of an action's latency: typing one character took 1.2 s, a scroll 0.5 s.
  // "none" answers once the input is delivered; the watch, and the focus-steal lease that sends
  // a stolen activation back, keep running detached. Linux and Windows refuse the argument.
  const quick: CuaArgs = options.platform === "darwin" ? { post_action_wait: "none" } : {};

  const cua = async (): Promise<CuaClient> => {
    if (client?.retired) {
      const previous = client;
      await previous.shutdown();
      if (client === previous) client = undefined;
      scales.clear();
    }
    if (client) return client;
    starting ??= options.load().then(async (module) => {
      const driver = await options.connect?.(module);
      const raw = createCuaClient(module, {
        timeoutMs: options.timeoutMs,
        driver,
        menuLeft: options.menuLeft,
      }).client;
      const enrich = options.enrichApps;
      // Only listApps changes; lifetime state (retired) and every other call stay the client's.
      const created: CuaClient = enrich
        ? Object.create(raw, {
            listApps: {
              value: async (signal?: AbortSignal) => {
                const out = await raw.listApps(signal);
                return { ...out, apps: await enrich(out.apps, signal) };
              },
            },
          })
        : raw;
      // Cua draws its own "agent cursor" overlay by default; Pi Bot has its own indicator.
      await created.tool("set_agent_cursor_enabled", { enabled: false }).catch(() => {
        // Older/newer builds may not know the switch; the overlay is cosmetic.
      });
      client = created;
      return created;
    });
    try {
      return await starting;
    } finally {
      starting = undefined;
    }
  };
  const target = (window: WindowInfo): CuaArgs => ({
    // A frame-hosted store app's window belongs to ApplicationFrameHost; native calls address it
    // through that process, while the app identity stays in `pid`.
    pid: window.hostPid ?? window.pid,
    window_id: BigInt(window.id),
  });
  const remember = (window: WindowInfo, pixelsWide: number) => {
    if (window.bounds.width > 0) scales.set(window.id, pixelsWide / window.bounds.width);
    if (scales.size > 64) scales.delete(scales.keys().next().value as string);
  };

  async function captureWindow(window: WindowInfo, signal?: AbortSignal): Promise<WindowCapture> {
    const c = await cua();
    let state: Awaited<ReturnType<CuaClient["windowState"]>>;
    try {
      state = await c.windowState(
        {
          pid: window.hostPid ?? window.pid,
          windowId: BigInt(window.id),
          tree: false,
          screenshot: true,
        },
        signal,
      );
    } catch (error) {
      if (
        error instanceof ComputerError &&
        (!error.disposition || error.disposition.retry === "safe") &&
        !/drain_unconfirmed|client_retired/.test(error.detail ?? "") &&
        (error.code === "window_not_found" ||
          (offscreenDetail(window) &&
            ["needs_foreground", "driver_error", "target_moved"].includes(error.code)))
      )
        throw notDelivered("window_not_found", uncapturable(window), error.diagnostic);
      throw error;
    }
    const image = state.images[0];
    if (
      !image?.dataBase64 ||
      !state.screenshotWidth ||
      !state.screenshotHeight ||
      state.screenshotWidth < 2 ||
      state.screenshotHeight < 2
    )
      throw notDelivered(
        "window_not_found",
        uncapturable(window),
        `cua degraded: ${(state.degradedReason ?? "no_image").replace(/[^a-z0-9_ ]/gi, "").slice(0, 80)}`,
      );
    const bounds = state.windowBounds ?? window.bounds;
    // A minimized window parked off screen (e.g. Win32 -32000,-32000) cannot yield live clickable
    // coordinates or a fresh surface; reject after attempting capture so recovery can restore it.
    if (parkedRect(bounds) || bounds.width < 2 || bounds.height < 2)
      throw notDelivered("window_not_found", "window_minimized_stale_screenshot");
    remember({ ...window, bounds }, state.screenshotWidth);
    return {
      bytes: decodeBase64(image.dataBase64),
      mimeType: image.mimeType,
      pixels: { width: state.screenshotWidth, height: state.screenshotHeight },
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    };
  }

  async function localPixel(window: WindowInfo, at: Point, signal?: AbortSignal) {
    let scale = scales.get(window.id);
    if (scale === undefined) {
      await captureWindow(window, signal);
      scale = scales.get(window.id) ?? 1;
    }
    return { x: (at.x - window.bounds.x) * scale, y: (at.y - window.bounds.y) * scale };
  }

  /** One window-local pointer step through Cua, in the pixels of its last capture. */
  async function sendPointer(
    c: CuaClient,
    window: WindowInfo,
    step: PointerStep,
    mode: "background",
    signal?: AbortSignal,
  ): Promise<"background"> {
    const at = await localPixel(window, step.at, signal);
    const base = {
      target: { kind: "window", ...target(window) },
      x: at.x,
      y: at.y,
      delivery_mode: mode,
    };
    switch (step.kind) {
      case "click":
      case "doubleClick":
      case "rightClick": {
        // The typed click has no post_action_wait; on macOS it held each click ~0.3 s for a
        // window watch Pi Bot never reads (see quick: 580 -> 245 ms a click). The tool form
        // takes it and keeps the same refusal and foreground-receipt checks.
        if (quick.post_action_wait) {
          const sent = await c.tool(
            "click",
            {
              ...base,
              ...(step.kind === "doubleClick" ? { count: 2 } : {}),
              ...(step.kind === "rightClick" ? { button: "right" } : {}),
              ...quick,
            },
            signal,
          );
          if (uiEffect(sent.action?.effect) === "suspected_noop") step.suspectedNoop?.();
          break;
        }
        const sent = await c.click(
          {
            target: { pid: window.hostPid ?? window.pid, windowId: BigInt(window.id) },
            position: at,
            delivery: mode,
            count: step.kind === "doubleClick" ? 2 : 1,
            button: step.kind === "rightClick" ? "right" : "left",
          },
          signal,
        );
        if (uiEffect(sent.effect) === "suspected_noop") step.suspectedNoop?.();
        break;
      }
      case "drag": {
        if (!step.to) throw notDelivered("driver_error", "drag_needs_to");
        const to = await localPixel(window, step.to, signal);
        await c.tool(
          "drag",
          {
            target: { kind: "window", ...target(window) },
            from_x: at.x,
            from_y: at.y,
            to_x: to.x,
            to_y: to.y,
            delivery_mode: mode,
            ...quick,
          },
          signal,
        );
        break;
      }
      case "scroll": {
        const dy = step.dy ?? 0;
        const dx = step.dx ?? 0;
        const vertical = Math.abs(dy) >= Math.abs(dx);
        const amount = Math.max(1, Math.min(50, Math.abs(vertical ? dy : dx) || 3));
        const direction = vertical ? (dy < 0 ? "up" : "down") : dx < 0 ? "left" : "right";
        // Cua waits 30 ms after every notch, one line each; by "page" a notch carries five.
        const by = step.coarse && options.platform === "darwin" ? { by: "page" } : {};
        await c.tool("scroll", { ...base, direction, amount, ...by, ...quick }, signal);
        break;
      }
      case "move":
        // Cua's move_cursor drives its overlay cursor, not a hover; nothing useful to offer.
        throw new ComputerError("unsupported", "move_unsupported");
    }
    return mode;
  }

  const driver: ComputerDriver = {
    platform: options.platform,
    features: options.features,
    async unavailableReason(signal) {
      try {
        const c = await cua();
        await c.listWindows({ onScreenOnly: true }, signal);
        return undefined;
      } catch (error) {
        if (error instanceof ComputerError) return error.code;
        // Load/create failures (dlopen, non-interactive Windows session) arrive as plain errors.
        return "driver_unavailable";
      }
    },
    async listApps(signal) {
      const out = await (await cua()).listApps(signal);
      return runningAppRows(out.apps, options.appId);
    },
    // Windows / Linux: Cua's list includes installed, not running apps. The ids are checked
    // against Start-menu shortcuts / AUMIDs (Windows) and XDG .desktop ids (Linux).
    async installedApps(limit, signal) {
      const out = await (await cua()).listApps(signal);
      const seen = new Set<string>();
      const apps: InstalledApp[] = [];
      for (const a of out.apps) {
        const id = options.appId(a, out.apps);
        if (!id || seen.has(id.toLowerCase())) continue;
        seen.add(id.toLowerCase());
        apps.push({ id, name: a.name || id });
      }
      return { apps: apps.slice(0, limit), truncated: apps.length > limit };
    },
    async launchPath(appId, signal) {
      const out = await (await cua()).listApps(signal);
      const id = appId.toLowerCase();
      return (
        out.apps.find((a) => options.appId(a, out.apps)?.toLowerCase() === id)?.launchPath ??
        undefined
      );
    },
    async frontmostApp(signal) {
      return (await driver.listApps(signal)).find((a) => a.active) ?? null;
    },
    async windows(pid, signal) {
      const out = await (await cua()).listWindows({ pid, onScreenOnly: false }, signal);
      return out.windows.map(windowOf).filter((w) => w.pid === pid);
    },
    async onScreenWindows(signal) {
      const out = await (await cua()).listWindows({ onScreenOnly: true }, signal);
      return out.windows
        .slice()
        .sort((a, b) => Number((a.zIndex ?? 0n) - (b.zIndex ?? 0n)))
        .map(windowOf);
    },
    captureWindow,
    captureDisplay: async (index, signal) => capturePrimaryDisplay(await cua(), index, signal),
    async readTree(window, { maxNodes, maxDepth, noWait }, signal) {
      let tookMs = 0;
      const readState = async () => {
        const c = await cua();
        const started = performance.now();
        const state = await c.windowState(
          {
            pid: window.hostPid ?? window.pid,
            windowId: BigInt(window.id),
            tree: true,
            screenshot: false,
            maxElements: maxNodes,
            maxDepth,
          },
          signal,
        );
        tookMs = performance.now() - started;
        return state;
      };
      const read = async () => {
        try {
          return await readState();
        } catch (error) {
          const detail = offscreenDetail(window);
          if (
            detail &&
            error instanceof ComputerError &&
            (!error.disposition || error.disposition.retry === "safe") &&
            !/drain_unconfirmed|client_retired/.test(error.detail ?? "") &&
            ["window_not_found", "needs_foreground", "driver_error", "target_moved"].includes(
              error.code,
            )
          )
            throw notDelivered("window_not_found", detail, error.diagnostic);
          throw error;
        }
      };
      let state = await read();
      // Task asks about a window Cua cannot find yet (ax_window_unresolved). A window that was just
      // created is registered with the window server before Accessibility, and answers a moment
      // later; only a window in Stage Manager's side strip keeps failing. One short retry tells the
      // two apart, so "still starting up" is not reported as "cannot be read in the background".
      if (
        !noWait &&
        !(state.elements ?? []).length &&
        /unresolved/i.test(state.degradedReason ?? "")
      ) {
        // Cancellable: this wait sits inside an action the user can stop, and a bare timer would
        // keep the read alive for another 400 ms after that.
        await setTimeout(400, undefined, { signal });
        state = await read();
      }
      let hadParkedFrame = false;
      const elements = (state.elements ?? []).map((e): RawElement => {
        const rawFrame = e.frame && {
          x: e.frame.x,
          y: e.frame.y,
          width: e.frame.w,
          height: e.frame.h,
        };
        // Minimized classic Win32 windows can still expose readable text while parking every
        // element near (-32000, -32000). Keep the text for the model, but drop parked coordinates
        // so nothing treats them as clickable screen positions.
        const parked = !!rawFrame && parkedRect(rawFrame);
        if (parked) hadParkedFrame = true;
        return {
          token: e.elementToken,
          index: Number(e.elementIndex),
          parentIndex: e.parentIndex === undefined ? undefined : Number(e.parentIndex),
          depth: e.depth,
          role: e.role,
          label: e.label,
          value: e.value,
          ...(e.value === undefined && e.valueDescription === UNREAD_VALUE
            ? { valueUnread: true as const }
            : { valueDescription: e.valueDescription }),
          enabled: e.enabled,
          // Its value is the state; without one, `selected` is AXSelected, which is something else.
          selected: !/^AX(?:CheckBox|Switch)$/.test(e.role)
            ? e.selected
            : e.value === "1" || (e.value === "0" ? false : undefined),
          actions: e.actions ?? [],
          frame: parked ? undefined : rawFrame,
        };
      });
      if (!elements.length && state.degradedReason) {
        const error = degraded(state.degradedReason);
        const detail = offscreenDetail(window);
        // Cua on Windows answers an empty tree from a window that is not shown with a "launching"
        // reason. For a window known to be minimized or hidden that is not a start-up the app will
        // finish on its own; naming the real cause lets the user bring it forward.
        if (
          detail &&
          (error.code === "needs_foreground" ||
            error.code === "window_not_found" ||
            error.detail === "app_launching_retry" ||
            error.detail === TREE_EMPTY)
        )
          throw notDelivered("window_not_found", detail);
        throw error;
      }
      if (!elements.length) {
        const detail = offscreenDetail(window);
        if (detail) throw notDelivered("window_not_found", detail);
      }
      // If every coordinate was parked off screen and the tree holds no readable content either,
      // treat the read as unusable rather than handing an empty shell back as success.
      const hasReadableContent = elements.some((e) =>
        Boolean(
          e.value?.trim() || (e.depth > 0 && (e.label?.trim() || e.valueDescription?.trim())),
        ),
      );
      if (hadParkedFrame && !hasReadableContent && !elements.some((e) => e.frame))
        throw notDelivered("window_not_found", offscreenDetail({ ...window, minimized: true }));
      // No Mac read was ever vouched for by the driver before it could say why. The password scan
      // and the record of the person's fields are built on that, so they go on as they were even
      // for a read the driver calls complete; `whole` is what says it is.
      const truncated =
        state.truncated === true ||
        state.elementsComplete === false ||
        (options.platform === "darwin" && state.elementsComplete === true);
      const texts = state.observations;
      const deepest = [...elements, ...(texts ?? [])].reduce((d, e) => Math.max(d, e.depth), 0);
      const reason = state.truncationReason || undefined;
      // A driver that names what it left out is believed: nothing, or only closed menus, which are
      // not part of the window. Cua 0.71.1 names no reason and answers `elementsComplete: false`
      // for every read: it does not report a depth cut, and reads an element that did not answer
      // as one without children. Both can be told from the rest of the answer.
      const nothingCut =
        state.elementsComplete === true ||
        (reason === undefined
          ? tookMs < AX_ANSWER_MS && deepest < maxDepth - DEPTH_MARGIN
          : reason === MENUS_COLLAPSED);
      const whole =
        options.platform === "darwin" &&
        state.elementsComplete !== undefined &&
        state.truncated === false &&
        nothingCut &&
        // Rows without an action are not in `elements`; what they say has to be known too.
        texts !== undefined &&
        state.observationsTruncated !== true;
      // A driver that reads it gives the window's file as the address of the window's own row.
      const document =
        options.platform === "darwin"
          ? documentPlace(state.elements?.find((e) => e.role === "AXWindow")?.url)
          : undefined;
      const total = state.totalElementCount === undefined ? NaN : Number(state.totalElementCount);
      return {
        elements,
        truncated,
        // Often without an action, so on macOS it can be among the rows that are only displayed.
        ...([...elements, ...(texts ?? [])].some((e) => BUSY_ROLE.test(e.role))
          ? { busy: true }
          : {}),
        ...(document ? { document } : {}),
        ...(whole
          ? {
              whole: {
                texts: texts.map((row) => ({
                  text: [row.label, row.value].filter(Boolean).join("\n"),
                  ...(row.parentIndex === undefined
                    ? {}
                    : { parentIndex: Number(row.parentIndex) }),
                })),
              },
            }
          : {}),
        ...(truncated
          ? {
              truncation: {
                reason: /max_elements|node|element_limit/i.test(state.truncationReason ?? "")
                  ? ("node_limit" as const)
                  : /depth/i.test(state.truncationReason ?? "")
                    ? ("depth_limit" as const)
                    : ("driver" as const),
                depthReached: elements.reduce((depth, e) => Math.max(depth, e.depth), 0),
                remainingNodes:
                  Number.isSafeInteger(total) && total >= elements.length
                    ? total - elements.length
                    : null,
              },
            }
          : {}),
      };
    },
    async clipboardLook(signal) {
      const empty = await (await cua()).clipboardEmpty(signal);
      return empty === null ? null : { empty };
    },
    async uiAction(window, token, action: ComputerUiAction, value, signal) {
      const c = await cua();
      const press = (clickAction: string) =>
        c.tool(
          "click",
          {
            ...target(window),
            element_token: token,
            action: clickAction,
            delivery_mode: "background",
            ...quick,
          },
          signal,
        );
      // The typed click cannot skip the report wait; the tool form of the same AX press can.
      if ((action === "press" || action === "focus") && options.platform === "darwin") {
        const result = await c.tool(
          "click",
          { ...target(window), element_token: token, delivery_mode: "background", ...quick },
          signal,
        );
        return pressEffect(result.action);
      }
      if (action === "press" || action === "focus" || action === "showMenu") {
        const result = await c.click(
          {
            target: { pid: window.hostPid ?? window.pid, windowId: BigInt(window.id) },
            position: { elementToken: token },
            delivery: "background",
            button: action === "showMenu" ? "right" : "left",
          },
          signal,
        );
        return uiEffect(result.effect);
      }
      let result: Awaited<ReturnType<CuaClient["tool"]>>;
      switch (action) {
        case "select":
          // Windows never reaches this: its driver selects through UI Automation's SelectionItem
          // pattern instead, because this "pick" click moves the real pointer.
          result =
            value === undefined
              ? await press("pick")
              : await c.tool(
                  "set_value",
                  { ...target(window), element_token: token, value, ...quick },
                  signal,
                );
          break;
        case "setValue":
          if (value === undefined) throw notDelivered("driver_error", "value_required");
          result = await c.tool(
            "set_value",
            { ...target(window), element_token: token, value, ...quick },
            signal,
          );
          break;
        case "scrollTo":
          throw new ComputerError("unsupported", "scroll_to_use_pointer_scroll");
      }
      return pressEffect(result.action);
    },
    async selectRows(window, [first, ...others], signal) {
      const c = await cua();
      if (!(await c.takes("click", "also_select"))) return undefined;
      const result = await c.tool(
        "click",
        {
          ...target(window),
          element_token: first,
          also_select: others,
          delivery_mode: "background",
          ...quick,
        },
        signal,
      );
      return uiEffect(result.action?.effect);
    },
    async scrollToElement(window, token, signal) {
      if (options.platform !== "darwin") return undefined;
      const c = await cua();
      if (!(await c.takes("scroll", "reveal_only"))) return undefined;
      try {
        const result = await c.tool(
          "scroll",
          {
            ...target(window),
            element_token: token,
            // Required by the schema; revealing has no direction.
            direction: "down",
            reveal_only: true,
            delivery_mode: "background",
            ...quick,
          },
          signal,
        );
        return { still: cameToRest(result.action) };
      } catch (error) {
        if (!(error instanceof ComputerError) || /^(?:cancelled|timeout)$/.test(error.code))
          throw error;
        // Refused: nothing was sent, and the wheel is still there to try.
        if (error.detail === "reveal_unavailable" || error.disposition?.delivered !== "unknown")
          return undefined;
        // The app reported an error, perhaps after it had scrolled: only a read can tell.
        return { still: false };
      }
    },
    // Cua 0.35.2 has invoke_menu on Windows / Linux too, but Pi Bot has only verified it on
    // macOS (invoke-menu probe); elsewhere the model uses keys for menu commands.
    async invokeMenu() {
      throw new ComputerError("unsupported", "menu_unsupported_on_this_platform");
    },
    async pointer(window, step: PointerStep, signal) {
      const mode = step.delivery === "foreground" ? "foreground" : "background";
      if (mode === "foreground")
        throw new ComputerError("unsupported", "foreground_occlusion_check_unavailable");
      const c = await cua();
      try {
        return await sendPointer(c, window, step, mode, signal);
      } catch (error) {
        // Cua 0.71 places coordinates against its own latest screenshot of the window and refuses
        // when that snapshot has no picture (seen on Windows after a tree read of the window).
        // The refusal comes before any input is sent, so one fresh capture and one retry are
        // safe; a second refusal reaches the model as "take a new screenshot".
        if (!(error instanceof ComputerError) || error.detail !== "screenshot_context_missing")
          throw error;
        await captureWindow(window, signal);
        return await sendPointer(c, window, step, mode, signal);
      }
    },
    async keys(window, step: KeysStep, signal) {
      const c = await cua();
      const mode = step.delivery === "foreground" ? "foreground" : "background";
      if (mode === "foreground") assertAppShortcut(options.platform, step.combo);
      // Once one send succeeded, a later failure cannot be retried as a whole — the
      // text or key already went in, and repeating the call would type it twice.
      let sent = false;
      let pressed = false;
      let left: ComputerError | undefined;
      const send = async (name: string, args: CuaArgs) => {
        // The key before opened something: the next one was not meant for that.
        if (left) throw left;
        // A ComputerError, not the raw abort reason: the catch below turns a later failure into
        // "already delivered" only when it can see a ComputerError.
        if (signal?.aborted) throw new ComputerError("cancelled", "keys_aborted");
        // The app counts as frontmost through either process: a frame-hosted store app's window
        // is owned by ApplicationFrameHost but the foreground app is the hosted one.
        if (mode === "foreground" && step.inFront) {
          if (!(await step.inFront()))
            throw notDelivered("needs_foreground", "window_not_in_front");
        } else if (mode === "foreground" && options.platform !== "linux") {
          // On Linux nobody names the front app, and the driver itself brings the window forward
          // for these keys, makes sure of it and gives the front back.
          const front = (await driver.frontmostApp(signal))?.pid;
          if (front !== window.pid && front !== window.hostPid)
            throw notDelivered("target_moved", "target_app_not_frontmost");
        }
        // Asked here and not in `inject`: an error from there gives up the driver.
        if (await step.cameSinceText?.()) throw deliveryUnknown("cancelled", PERSON_CAME);
        const result = await c
          .tool(
            name,
            { ...args, ...quick },
            signal,
            mode === "foreground" ? step.inject : undefined,
          )
          .catch((error: unknown) => {
            if (!(error instanceof ComputerError) || error.detail !== FOCUS_LEFT) throw error;
            left = error;
            return undefined;
          });
        sent = true;
        pressed ||= name !== "type_text";
        step.seen?.(uiEffect(result?.action?.effect) === "confirmed");
        // The driver looks at the field only before the first key, so a click of the person's may
        // have sent the rest elsewhere. Nothing more of this step follows.
        if (step.personCame?.()) throw deliveryUnknown("cancelled", PERSON_CAME);
        return result;
      };
      const where: CuaArgs = step.elementToken
        ? {
            target: { kind: "window", ...target(window) },
            element_token: step.elementToken,
            delivery_mode: mode,
          }
        : { target: { kind: "window", ...target(window) }, delivery_mode: mode };
      try {
        if (step.text !== undefined) {
          const typed = await send("type_text", { ...where, text: step.text });
          if (keptSelected(typed?.structuredJson)) step.keptSelected?.();
        }
        if (step.combo) {
          // Checked as a whole before the first press: a sequence must not stop half-way on a
          // shape it could have refused up front.
          const presses = keyPresses(step.combo, step.repeat);
          const [only] = step.combo;
          // Each press on its own costs a call of about 24 ms; the driver checks the window and
          // the person's own input before every key of a run.
          if (
            mode === "background" &&
            presses.length > 1 &&
            step.combo.length === 1 &&
            only !== undefined &&
            RUN_KEYS.has(only.toLowerCase()) &&
            (await c.takes("press_key", "repeat"))
          ) {
            for (let left = presses.length; left > 0; left -= RUN_PRESSES)
              await send("press_key", {
                ...where,
                key: presses[0]?.[0],
                ...(left > 1 ? { repeat: Math.min(left, RUN_PRESSES) } : {}),
              });
            return mode;
          }
          for (const keys of presses) {
            const [key] = keys;
            if (keys.length === 1 && key !== undefined) await send("press_key", { ...where, key });
            else await send("hotkey", { ...where, keys });
          }
        }
      } catch (error) {
        if (sent && error instanceof ComputerError && error.detail !== PERSON_CAME) {
          if (step.text !== undefined) throw keyAfterText(error, pressed);
          throw new ComputerError(
            error.code,
            error.detail,
            error.diagnostic,
            undefined,
            undefined,
            {
              delivered: "yes",
              retry: "unsafe",
            },
          );
        }
        throw error;
      }
      return mode;
    },
    async secureFocus(_pid, _at, _signal, _windowId) {
      return "unknown";
    },
    session: (signal) => options.session(signal),
    async drain() {
      const current = client ?? (starting ? await starting : undefined);
      await current?.drain();
    },
    async release() {
      const current = client ?? (starting ? await starting : undefined);
      await current?.shutdown();
      if (client === current) client = undefined;
      scales.clear();
    },
  };
  /** Cua's invoke_menu on this window's app (background; never activates the app). */
  async function invokeMenu(window: WindowInfo, path: string[], signal?: AbortSignal) {
    const result = await (await cua()).tool("invoke_menu", { ...target(window), path }, signal);
    // Cua reports a menu press as "unverifiable" (it cannot see what the command did).
    return result.action?.effect === 0 ? ("confirmed" as const) : ("unverified" as const);
  }

  return { driver, cua, captureWindow, localPixel, invokeMenu };
}
