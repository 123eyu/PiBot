import type { HostComputerParams, HostComputerResults } from "@pibot/protocol-base";
import {
  type Call,
  forgetWindows,
  resolveApp,
  resolveWindow,
  type ServiceContext,
} from "../core/context.ts";
import { ComputerError, notDelivered } from "../core/errors.ts";
import type { Rect, WindowInfo } from "../core/types.ts";
import { offscreenDetail } from "../core/window-visibility.ts";
import { clock, shownNow } from "./aimed-at.ts";
import { aimProcess } from "./app-process.ts";
import { captureDisplay, intersect, regionPixels } from "./capture-mask.ts";
import { assertNotTheirsSince } from "./field-guard.ts";
import { clampRect, compressToBudget, crop, type RawImage } from "./image.ts";

type Params = HostComputerParams["host.computer.screenshot"];
type Result = HostComputerResults["host.computer.screenshot"];

const DEFAULT_MAX_BYTES = 800 * 1024;

// A failed capture of a visible window is retried once after this pause before falling back.
const RETRY_MS = 300;
// Below this share of the window's pixels left visible, the display fallback shows nothing useful.
const MIN_VISIBLE_SHARE = 0.05;

interface Shot {
  image: RawImage;
  bounds: Rect;
  masked: number;
  covered?: boolean;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(new ComputerError("cancelled", "screenshot_retry"));
    };
    signal.addEventListener("abort", stop, { once: true });
  });

/** The driver's capture of a window that is on screen, on this Space and not minimised. */
const unexplained = (error: unknown): error is ComputerError =>
  error instanceof ComputerError &&
  (error.detail === "window_not_capturable" || error.detail === "window_screenshot_empty");

/** Rejects zero-size, fully transparent, or completely flat single-color captures (empty surfaces). */
function isEmptyCapture(image: RawImage): boolean {
  const { width, height, data } = image;
  if (width < 2 || height < 2 || data.byteLength < width * height * 4) return true;
  const r0 = data[0];
  const g0 = data[1];
  const b0 = data[2];
  const a0 = data[3];
  let anyOpaque = a0 !== 0;
  let uniform = true;
  for (let i = 4; i < data.byteLength; i += 4) {
    const a = data[i + 3];
    if (a !== 0) anyOpaque = true;
    if (data[i] !== r0 || data[i + 1] !== g0 || data[i + 2] !== b0 || a !== a0) {
      uniform = false;
      if (anyOpaque) return false;
    }
  }
  return !anyOpaque || uniform;
}

type WindowCheck = NonNullable<HostComputerParams["host.computer.userActivity"]["windowCheck"]>;
const REFERENCE_MS = 10 * 60_000;

/** One bounding box for all changed pixels, including alpha, in native pixels. */
function samePixels(before: RawImage, now: RawImage) {
  const { width, height, data } = now;
  if (width !== before.width || height !== before.height) return false;
  let left = width;
  let right = -1;
  let top = height;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === before.data[i]) continue;
    const pixel = Math.floor(i / 4);
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    if (right - left >= 4 || y - top >= 60) return false;
  }
  return true;
}

/** Never use the model's live JPEG, frame registry, display fallback or screenshot result. */
async function privateWindow(ctx: ServiceContext, call: Call, check: WindowCheck) {
  await aimProcess(ctx, call, check, false);
  const app = await resolveApp(ctx, call, check.app);
  forgetWindows(ctx, app.pid);
  const window = await resolveWindow(ctx, call, app, check.window, true);
  if (window.id !== check.window || offscreenDetail(window)) return;
  const visible = await ctx.driver.onScreenWindows(call.signal);
  const target = visible.find((w) => w.pid === window.pid && w.id === window.id);
  if (!target || offscreenDetail(target) || target.title !== window.title) return;
  // Unknown stacking cannot prove an overlapping window is behind this one.
  if (
    visible.some(
      (w) =>
        w !== target &&
        !offscreenDetail(w) &&
        (w.z === undefined || target.z === undefined || w.z >= target.z) &&
        intersect(w.bounds, target.bounds),
    )
  )
    return;
  const shot = await ctx.driver.captureWindow(window, call.signal);
  // Windows and X11 report physical pixels. A 1x Mac bitmap cannot be distinguished here
  // from a downscaled Retina window when the driver inherits a session size cap.
  const scale = ctx.driver.platform === "darwin" ? 2 : 1;
  if (
    shot.mimeType !== "image/png" ||
    ("covered" in shot && shot.covered) ||
    ("masked" in shot && shot.masked) ||
    ("scope" in shot && shot.scope !== "window") ||
    ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => shot.bytes[i] === byte) ||
    shot.bounds.x !== target.bounds.x ||
    shot.bounds.y !== target.bounds.y ||
    shot.bounds.width !== target.bounds.width ||
    shot.bounds.height !== target.bounds.height ||
    shot.bounds.width !== window.bounds.width ||
    shot.bounds.height !== window.bounds.height ||
    shot.pixels.width !== shot.bounds.width * scale ||
    shot.pixels.height !== shot.bounds.height * scale
  )
    return;
  const image = ctx.codec.decode(shot.bytes);
  if (
    image.width !== shot.pixels.width ||
    image.height !== shot.pixels.height ||
    image.data.length !== image.width * image.height * 4 ||
    isEmptyCapture(image)
  )
    return;
  return { window, image };
}

/** The grant signal survives renewal and is aborted on every revoke path, including disposal. */
export function createWindowCheck(ctx: ServiceContext) {
  type Slot = {
    reference: string;
    at: number;
    picture?: Awaited<ReturnType<typeof privateWindow>>;
    drop(): void;
  };
  const slots = new WeakMap<AbortSignal, Slot>();
  function reserve(signal: AbortSignal, reference: string) {
    slots.get(signal)?.drop();
    const drop = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", drop);
      slot.picture = undefined;
      slots.delete(signal);
    };
    const slot: Slot = { reference, at: clock(ctx), drop };
    const timer = setTimeout(drop, REFERENCE_MS);
    timer.unref();
    signal.addEventListener("abort", drop, { once: true });
    slots.set(signal, slot);
    return slot;
  }
  return async (call: Call, check: WindowCheck): Promise<"same" | "different" | "unavailable"> => {
    const grant = call.scope.signal;
    const remember = check.mode === "remember";
    const slot = remember ? reserve(grant, check.reference) : slots.get(grant);
    if (!slot || slot.reference !== check.reference) return "unavailable";
    if (clock(ctx) - slot.at >= REFERENCE_MS) {
      slot.drop();
      return "unavailable";
    }
    try {
      const now = await privateWindow(ctx, call, check);
      // A replacement or revoke during capture must never resurrect an old reference.
      if (slots.get(grant) !== slot) return "unavailable";
      const age = clock(ctx) - slot.at;
      if (!now || call.signal.aborted || age < 0 || age >= REFERENCE_MS) {
        slot.drop();
        return "unavailable";
      }
      if (remember) {
        slot.picture = now;
        return "same";
      }
      const before = slot.picture;
      if (!before) return "unavailable";
      const { window } = now;
      // HID idle is global. Neither it nor the front app at poll time identifies the target of
      // a past click (including Allow in Pi Bot). Only count edits attributed to this window.
      try {
        assertNotTheirsSince(ctx, call, window, age);
      } catch (error) {
        if (error instanceof ComputerError && error.code === "unsupported") return "different";
        throw error;
      }
      return before.window.pid === window.pid &&
        before.window.id === window.id &&
        before.window.title === window.title &&
        before.window.bounds.width === window.bounds.width &&
        before.window.bounds.height === window.bounds.height &&
        samePixels(before.image, now.image)
        ? "same"
        : "different";
    } catch {
      // Even a driver/codec error must not put private capture diagnostics into the audit log.
      if (slots.get(grant) === slot) slot.drop();
      return "unavailable";
    }
  };
}

/**
 * A window capture. The owner's Notes / WeChat windows failed most of the time (Cua: "No content
 * produced") while visible, on this Space and not minimised, with tree reads of the same window
 * working; Pi Bot's probes could not reproduce it. So: a TCC preflight that says
 * no is reported as such, one retry covers a transient failure, then the window's area of the
 * display is captured and masked exactly like a display screenshot, which shows no
 * more than a window capture would.
 */
async function windowShot(ctx: ServiceContext, call: Call, window: WindowInfo): Promise<Shot> {
  const fromDriver = async () => {
    const shot = await ctx.driver.captureWindow(window, call.signal);
    const image = ctx.codec.decode(shot.bytes);
    if (isEmptyCapture(image)) {
      const detail = offscreenDetail(window);
      if (detail)
        throw notDelivered(
          "window_not_found",
          window.minimized ? "window_minimized_stale_screenshot" : detail,
          "blank_window_capture",
        );
      throw new ComputerError(
        "window_not_found",
        "window_screenshot_empty",
        "blank_window_capture",
      );
    }
    return { image, bounds: shot.bounds, masked: 0 };
  };
  let first: ComputerError;
  try {
    return await fromDriver();
  } catch (error) {
    if (!unexplained(error)) throw error;
    first = error;
  }
  if (ctx.screenAccess?.() === "denied")
    throw new ComputerError("permission_missing", "screen_recording", first.diagnostic);
  await pause(RETRY_MS, call.signal);
  try {
    return await fromDriver();
  } catch (error) {
    if (!unexplained(error)) throw error;
  }
  return displayRegion(ctx, call, window, first);
}

async function displayRegion(
  ctx: ServiceContext,
  call: Call,
  window: WindowInfo,
  failed: ComputerError,
): Promise<Shot> {
  // macOS only: the failure was seen there, and on Linux / Wayland a display capture can raise
  // the desktop portal's picker dialog, which must not appear behind a window screenshot.
  const index =
    ctx.driver.platform === "darwin" ? ctx.displays?.displayFor?.(window.bounds) : undefined;
  const fallbackDetail =
    failed.detail === "window_screenshot_empty"
      ? "window_screenshot_empty"
      : "window_not_capturable";
  if (!ctx.displays || index === undefined)
    throw new ComputerError("window_not_found", fallbackDetail, failed.diagnostic);
  let shot: Awaited<ReturnType<typeof captureDisplay>>;
  try {
    shot = await captureDisplay(ctx, call, index);
  } catch (error) {
    // The OS says Screen Recording is on, yet neither capture path got a picture: typically a
    // grant left over from an earlier install that no longer matches this app's signature.
    if (error instanceof ComputerError && error.code === "permission_missing")
      throw new ComputerError(
        "permission_missing",
        "screen_recording_not_effective",
        [failed.diagnostic, "display capture empty"].filter(Boolean).join("; "),
      );
    throw error;
  }
  const hit = intersect(window.bounds, shot.bounds);
  if (!hit) throw new ComputerError("window_not_found", fallbackDetail, failed.diagnostic);
  const { masked, covered, keep } = shot;
  const pixels = clampRect(
    regionPixels(
      { ...hit, x: hit.x - shot.bounds.x, y: hit.y - shot.bounds.y },
      shot.bounds,
      shot.image,
    ),
    shot.image,
  );
  let shown = 0;
  for (let row = pixels.y; row < pixels.y + pixels.height; row++)
    for (let at = row * shot.image.width + pixels.x, end = at + pixels.width; at < end; at++)
      shown += keep[at] ?? 0;
  if (shown < pixels.width * pixels.height * MIN_VISIBLE_SHARE)
    throw new ComputerError(
      "window_not_found",
      "window_covered_by_other_windows",
      failed.diagnostic,
    );
  return { image: crop(shot.image, pixels), bounds: hit, masked, covered };
}

/**
 * Screenshots: a granted app's window only (Cua captures the window itself, so
 * other apps' windows never appear), or — only with "allow screenshot clicks" — a whole
 * display with everything outside the granted apps' windows painted over. Always
 * re-encoded (drops metadata) and fitted into maxEdge and the byte budget; the frame is
 * remembered for pointer calls.
 */
export async function screenshot(ctx: ServiceContext, call: Call, params: Params): Promise<Result> {
  if (params.app !== undefined) {
    const app = await resolveApp(ctx, call, params.app);
    const window = await resolveWindow(ctx, call, app, params.window);
    const asked = clock(ctx);
    const live = await liveShot(ctx, call, app.pid, window, params, asked);
    if (live) return live;
    return capture(ctx, call, params, { pid: app.pid, window, asked });
  }
  return capture(ctx, call, params);
}

/**
 * The window from the driver's live capture: the frame is already the model's picture (fitted to
 * maxEdge and the byte budget, encoded fresh, so no metadata), taken after this call. Undefined
 * when the driver has none it can vouch for; the window is then captured as before.
 */
async function liveShot(
  ctx: ServiceContext,
  call: Call,
  pid: number,
  window: WindowInfo,
  params: Params,
  asked: number,
): Promise<Result | undefined> {
  if (!ctx.driver.captureWindowImage) return undefined;
  let want = window.bounds;
  if (params.region) {
    const local = intersect(params.region, {
      x: 0,
      y: 0,
      width: window.bounds.width,
      height: window.bounds.height,
    });
    if (!local) throw new ComputerError("driver_error", "region_outside_capture");
    want = { ...local, x: window.bounds.x + local.x, y: window.bounds.y + local.y };
  }
  const shot = await ctx.driver.captureWindowImage(
    window,
    { region: want, maxEdge: params.maxEdge, maxBytes: params.maxBytes ?? DEFAULT_MAX_BYTES },
    call.signal,
  );
  if (!shot) return undefined;
  const screenshotId = ctx.frames.add({
    kind: "window",
    grantKey: call.grantKey,
    pid,
    windowId: window.id,
    shown: shownNow(ctx, call, window, asked),
    origin: { x: shot.region.x, y: shot.region.y },
    size: { width: shot.region.width, height: shot.region.height },
    pixels: { width: shot.width, height: shot.height },
  });
  return {
    ok: true,
    screenshotId,
    image: {
      type: "image",
      data: Buffer.from(shot.bytes).toString("base64"),
      mimeType: shot.mimeType,
    },
    width: shot.width,
    height: shot.height,
    scope: "window",
    masked: 0,
  };
}

async function capture(
  ctx: ServiceContext,
  call: Call,
  params: Params,
  target?: { pid: number; window: WindowInfo; asked: number },
): Promise<Result> {
  let image: RawImage;
  let logical: Rect;
  let kind: "window" | "display";
  let pid: number | undefined;
  let windowId: string | undefined;
  let masked = 0;
  let covered: boolean | undefined;
  if (target) {
    const shot = await windowShot(ctx, call, target.window);
    image = shot.image;
    logical = shot.bounds;
    masked = shot.masked;
    covered = shot.covered;
    kind = "window";
    pid = target.pid;
    windowId = target.window.id;
  } else {
    if (!call.scope.allowCoordinates)
      throw new ComputerError("coordinates_not_allowed", "display_screenshot");
    if (!ctx.displays) throw new ComputerError("unsupported", "display_capture_unavailable");
    const shot = await captureDisplay(ctx, call, params.display ?? 0);
    image = shot.image;
    logical = shot.bounds;
    kind = "display";
    masked = shot.masked;
    covered = shot.covered;
  }
  let origin = { x: logical.x, y: logical.y };
  let size = { width: logical.width, height: logical.height };
  if (params.region) {
    const local = intersect(params.region, {
      x: 0,
      y: 0,
      width: logical.width,
      height: logical.height,
    });
    if (!local) throw new ComputerError("driver_error", "region_outside_capture");
    image = crop(image, regionPixels(local, logical, image));
    origin = { x: logical.x + local.x, y: logical.y + local.y };
    size = { width: local.width, height: local.height };
  }
  const encoded = compressToBudget(
    ctx.codec,
    image,
    params.maxEdge,
    params.maxBytes ?? DEFAULT_MAX_BYTES,
  );
  const screenshotId = ctx.frames.add({
    kind,
    grantKey: call.grantKey,
    pid,
    windowId,
    shown: target && shownNow(ctx, call, target.window, target.asked),
    origin,
    size,
    pixels: { width: encoded.width, height: encoded.height },
  });
  return {
    ok: true,
    screenshotId,
    image: {
      type: "image",
      data: Buffer.from(encoded.bytes).toString("base64"),
      mimeType: encoded.mimeType,
    },
    width: encoded.width,
    height: encoded.height,
    scope: kind,
    masked,
    ...(covered ? { covered: true } : {}),
  };
}
