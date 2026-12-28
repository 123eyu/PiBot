/*
 * Isolated Electron utilityProcess that loads the optional native input guard module, so a native
 * crash cannot take down the main process; the main process owns its lifetime
 * (native-input-guard-host.ts).
 */
import { createRequire } from "node:module";
import { NativeBatchReportSchema, scrubDriverText } from "@pibot/computer";
import {
  type LevelsFailure,
  LevelsFailureSchema,
  type LevelsReply,
  type LevelsRequest,
} from "@pibot/protocol-base";
import { guardConsoleStreams } from "../../shared/console-guard.ts";
import { CAPTURE_FPS, capturePacing } from "./capture-pacing.ts";
import {
  NativeCaptureImageSchema,
  type NativeInputGuardReply,
  type NativeInputGuardRequest,
  NativeInputGuardRequestSchema,
  NativeSecureScanSchema,
} from "./native-input-guard-protocol.ts";

guardConsoleStreams([process.stdout, process.stderr]);

const parent = process.parentPort;
if (!parent) throw new Error("native input guard worker requires a utilityProcess parent");

interface Engine {
  start(): void;
  stop(): void;
  setGrantedPids(pids: number[]): void;
  runBatch(json: string): Promise<string>;
  /** Builds for all three platforms; older modules lack them (the driver keeps its own paths). */
  runBackgroundBatch?(
    pid: number,
    windowId: number,
    json: string,
    /** Older modules do not look at it. */
    meantJson?: string,
  ): Promise<string>;
  runBorrowedBatch?(pid: number, windowId: number, json: string): Promise<string>;
  /** Windows: text for a window that has to be in front and stay there; older modules lack it. */
  runBatchInWindow?(windowId: number, json: string, paceMs?: number): Promise<string>;
  /** Around input that the driver sends for us; older modules lack them. */
  beginOwnInput?(limitMs: number): void;
  endOwnInput?(): void;
  trip(reason: string): boolean;
  reset(): boolean;
  stats(): { listening: boolean; humanIdleMs?: number | null };
}
interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface CaptureSession {
  ongoingMotion?(): boolean;
  requestFrameRate?(fps: number): void;
  waitForSettle?(): Promise<boolean>;
  readonly displayId: number;
  readonly missingPids: number[];
  update(pids: number[], excludeWindows?: number[]): number[];
  snapshot(timeoutMs?: number): Promise<unknown>;
  snapshotImage(options: {
    timeoutMs?: number;
    region?: Region;
    maxEdge?: number;
    maxBytes?: number;
  }): Promise<{
    width: number;
    height: number;
    mimeType: string;
    data: Uint8Array;
    region: Region;
    coverage: number;
    uniform: boolean;
  }>;
  stop(): void;
}
interface EngineOutput {
  name?: string | null;
  volume?: number | null;
  muted?: boolean | null;
}
interface GuardModule {
  /** Volume; older modules lack it. */
  soundOutput?(): Promise<EngineOutput>;
  setSoundOutput?(change: {
    volume?: number;
    muted?: boolean;
  }): Promise<{ before: EngineOutput; after: EngineOutput }>;
  permissions(): { inputMonitoring: boolean; postEvents: boolean };
  requestInputMonitoring(): boolean;
  InputGuardEngine: new (overlayPids: number[]) => Engine;
  /** Older modules lack it; the driver then keeps its JXA scan. */
  secureFrames?(
    pid: number,
    window:
      | { title?: string; bounds?: { x: number; y: number; width: number; height: number } }
      | undefined,
    maxNodes: number,
    budgetMs: number,
  ): Promise<unknown>;
  backgroundWindows?(pid: number): Array<{ id: number }>;
  /** Live capture (macOS builds with snapshotImage); older modules lack it. */
  screenCapturePermission?(): boolean;
  displayAt?(x: number, y: number): number | null;
  CaptureSession?: {
    /** Older modules have the class without snapshotImage, which every capture here needs. */
    prototype?: Partial<CaptureSession>;
    start(options: {
      pids: number[];
      excludeWindows?: number[];
      displayId?: number;
      fps?: number;
    }): CaptureSession;
  };
}

// Past the 5000 nodes a filtered read covers (tree-read.ts): a scan that ends before the read does
// withholds every text value in the window. With the JXA helper's 1500 a 400-row table came back
// without its row numbers, and a filter for one of them found nothing (B3 of a bench batch). The
// native walk took about 22 ms for 1500 nodes of a Safari page; the budget bounds slow apps.
const SCAN_MAX_NODES = 6000;
const SCAN_BUDGET_MS = 2500;

// A fresh frame normally arrives within one interval; past this the driver uses Cua instead.
const CAPTURE_WAIT_MS = 600;
// Stop streaming after a quiet minute: Screen Recording stays in use only while the Bot works,
// which also keeps macOS's periodic "still recording?" re-confirmation away from idle time.
const CAPTURE_IDLE_MS = 60_000;

const post = (reply: NativeInputGuardReply) => parent.postMessage(reply);
let loaded: GuardModule | undefined;
let engine: Engine | undefined;
let closing = false;

function load(modulePath: string) {
  loaded ??= createRequire(import.meta.url)(modulePath) as GuardModule;
  return loaded;
}

/** Checked before any session starts, so a module that cannot answer never shows the recording icon. */
const canCapture = (mod: GuardModule) =>
  typeof mod.CaptureSession?.prototype?.snapshotImage === "function" &&
  typeof mod.screenCapturePermission === "function";

function handlePermission(request: Extract<NativeInputGuardRequest, { type: "permission" }>) {
  const { id } = request;
  try {
    const mod = load(request.modulePath);
    post({
      type: "permission",
      id,
      inputMonitoring: request.prompt
        ? mod.requestInputMonitoring()
        : mod.permissions().inputMonitoring,
      capture: canCapture(mod),
    });
  } catch {
    post({ type: "permission", id, inputMonitoring: null });
  }
}

function handleStart(request: Extract<NativeInputGuardRequest, { type: "start" }>) {
  const { id } = request;
  if (engine) {
    const ready = engine.stats().listening;
    post(
      ready
        ? { type: "started", id, ready: true, ...features(engine) }
        : { type: "started", id, ready: false, reason: "start_failed" },
    );
    return;
  }

  let mod: GuardModule;
  let perms: { inputMonitoring: boolean; postEvents: boolean };
  try {
    mod = load(request.modulePath);
    perms = mod.permissions();
  } catch {
    post({ type: "started", id, ready: false, reason: "load_failed" });
    return;
  }

  if (!perms.postEvents) {
    post({ type: "started", id, ready: false, reason: "post_events" });
    return;
  }
  if (!perms.inputMonitoring) {
    post({ type: "started", id, ready: false, reason: "input_monitoring" });
    return;
  }

  let created: Engine;
  try {
    created = new mod.InputGuardEngine([]);
    created.start();
    engine = created;
  } catch {
    post({ type: "started", id, ready: false, reason: "start_failed" });
    return;
  }
  post({ type: "started", id, ready: true, ...features(created) });
}

function features(e: Engine) {
  return {
    background: typeof e.runBackgroundBatch === "function",
    borrow: typeof e.runBorrowedBatch === "function",
    // The macOS listener takes a program's input for the person's all the same.
    ownInput:
      process.platform !== "darwin" &&
      typeof e.beginOwnInput === "function" &&
      typeof e.endOwnInput === "function",
    typeOn: process.platform === "win32" && typeof e.runBatchInWindow === "function",
  };
}

async function handleBatch(
  request: Extract<
    NativeInputGuardRequest,
    { type: "batch" | "background" | "borrow" | "type_on" }
  >,
) {
  const { id } = request;
  const current = engine;
  if (!current) {
    post({ type: "error", id, detail: "not_started" });
    return;
  }
  try {
    const json = JSON.stringify(request.actions);
    const { pid } = request;
    let run: (() => Promise<string>) | undefined;
    if (request.type === "batch") run = () => current.runBatch(json);
    else if (request.type === "type_on") {
      const typeOn = current.runBatchInWindow?.bind(current);
      if (typeOn) run = () => typeOn(request.windowId, json);
    } else {
      const windowed = (
        request.type === "background" ? current.runBackgroundBatch : current.runBorrowedBatch
      )?.bind(current);
      const meant = request.type === "background" && request.meant;
      if (windowed)
        run = () =>
          meant
            ? windowed(pid, request.windowId, json, JSON.stringify(meant))
            : windowed(pid, request.windowId, json);
    }
    if (!run) {
      post({ type: "error", id, detail: "unsupported" });
      return;
    }
    current.setGrantedPids([pid]);
    // A text that goes on: a key the person pressed since its start has to stop it still.
    if (request.type !== "type_on") current.reset();
    const raw = await run();
    const parsed = NativeBatchReportSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      post({ type: "report", id, report: parsed.data });
    } else {
      post({ type: "error", id, detail: "invalid_report" });
    }
  } catch (error) {
    post({
      type: "error",
      id,
      detail: scrubDriverText(error instanceof Error ? error.message : String(error), 200),
    });
  }
}

async function handleScan(request: Extract<NativeInputGuardRequest, { type: "scan" }>) {
  const { id } = request;
  try {
    const mod = load(request.modulePath);
    if (!mod.secureFrames) {
      post({ type: "error", id, detail: "unsupported" });
      return;
    }
    const parsed = NativeSecureScanSchema.safeParse(
      await mod.secureFrames(request.pid, request.window, SCAN_MAX_NODES, SCAN_BUDGET_MS),
    );
    post(
      parsed.success
        ? { type: "scan", id, scan: parsed.data }
        : { type: "error", id, detail: "invalid_scan" },
    );
  } catch (error) {
    post({
      type: "error",
      id,
      detail: scrubDriverText(error instanceof Error ? error.message : String(error), 200),
    });
  }
}

interface LiveCapture {
  pacing: ReturnType<typeof capturePacing>;
  windowId: number;
  session: CaptureSession;
  pid: number;
  displayId: number;
  /** The app's other windows, cut out of the frame (sorted ids). */
  excluded: string;
}
let live: LiveCapture | undefined;
let liveIdle: ReturnType<typeof setTimeout> | undefined;
// One capture request at a time: switching app or display must not race a snapshot.
let captureQueue = Promise.resolve();

function stopCapture() {
  clearTimeout(liveIdle);
  liveIdle = undefined;
  const current = live;
  live = undefined;
  try {
    current?.pacing.reset();
    current?.session.stop();
  } catch {
    // Already stopped.
  }
}

/**
 * The capture for window `windowId` of `pid` on the display showing `region`: started on demand,
 * its filter moved with `update` when the app or the app's window list changes (only that app is
 * ever in the frame, minus its other windows, which could cover the target), restarted for
 * another display. Throws "missing" when the system does not list the app yet.
 */
async function captureFor(
  mod: GuardModule,
  start: NonNullable<GuardModule["CaptureSession"]>["start"],
  pid: number,
  windowId: number,
  region: Region,
  remaining: () => number,
): Promise<CaptureSession> {
  const cx = region.x + region.width / 2;
  const cy = region.y + region.height / 2;
  const displayId = mod.displayAt?.(cx, cy) ?? undefined;
  // Accessibility windows only: menus, popovers and sheets are not among them and stay visible,
  // as they would on screen.
  const others = (mod.backgroundWindows?.(pid) ?? [])
    .map((w) => w.id)
    .filter((id) => id !== windowId)
    .sort((a, b) => a - b);
  const excluded = others.join(",");
  if (live && displayId !== undefined && live.displayId !== displayId) stopCapture();
  remaining();
  let fresh = false;
  if (!live) {
    const session = start({
      pids: [pid],
      fps: CAPTURE_FPS,
      excludeWindows: others,
      ...(displayId === undefined ? {} : { displayId }),
    });
    live = {
      session,
      pacing: capturePacing(session),
      pid,
      windowId,
      displayId: session.displayId,
      excluded,
    };
    fresh = true;
    if (session.missingPids.includes(pid)) {
      stopCapture();
      throw new Error("missing");
    }
  } else if (live.pid !== pid || live.windowId !== windowId || live.excluded !== excluded) {
    live.pacing.reset();
    const missing = live.session.update([pid], others);
    // Invalidate outstanding hints even if the target changes away and back.
    live = { ...live, pid, windowId, excluded };
    fresh = true;
    if (missing.includes(pid)) {
      stopCapture();
      throw new Error("missing");
    }
  }
  // The first delivery after a start or a filter change can predate the new filter (a black or
  // previous-app frame): let one pass before the image that is used.
  if (fresh) await live.session.snapshot(remaining()).catch(() => undefined);
  return live.session;
}

async function handleCapture(request: Extract<NativeInputGuardRequest, { type: "capture" }>) {
  const { id } = request;
  const started = performance.now();
  // A cold native load may outlive the host's fallback. Do not start a
  // recording for an expired request or leave its stream alive for a minute.
  const remaining = () => {
    const ms = request.deadlineMs - Date.now();
    if (ms <= 0) throw new Error("capture_deadline");
    return Math.min(CAPTURE_WAIT_MS, ms);
  };
  let usable = false;
  try {
    remaining();
    const mod = load(request.modulePath);
    remaining();
    if (!canCapture(mod) || !mod.CaptureSession || !mod.screenCapturePermission) {
      post({ type: "error", id, detail: "unsupported" });
      return;
    }
    if (!mod.screenCapturePermission()) {
      post({ type: "error", id, detail: "screen_recording" });
      return;
    }
    clearTimeout(liveIdle);
    const { CaptureSession } = mod;
    remaining();
    const session = await captureFor(
      mod,
      (options) => CaptureSession.start(options),
      request.pid,
      request.windowId,
      request.region,
      remaining,
    );
    const shot = await session.snapshotImage({
      timeoutMs: remaining(),
      region: request.region,
      maxEdge: request.maxEdge,
      maxBytes: request.maxBytes,
    });
    remaining();
    const parsed = NativeCaptureImageSchema.safeParse({
      bytes: shot.data,
      mimeType: shot.mimeType,
      width: shot.width,
      height: shot.height,
      region: shot.region,
      coverage: shot.coverage,
      uniform: shot.uniform,
      ms: performance.now() - started,
    });
    usable = parsed.success;
    post(
      parsed.success
        ? { type: "image", id, image: parsed.data }
        : { type: "error", id, detail: "invalid_image" },
    );
  } catch (error) {
    post({
      type: "error",
      id,
      detail: scrubDriverText(error instanceof Error ? error.message : String(error), 200),
    });
  } finally {
    // A failed update can leave an unknown filter; a stalled stream may
    // never deliver another frame. Fall back for this request, then open
    // a fresh, permission-checked session only if asked again.
    if (!usable) stopCapture();
    else if (live) {
      clearTimeout(liveIdle);
      liveIdle = setTimeout(stopCapture, CAPTURE_IDLE_MS);
    }
  }
}

const soundOutput = ({ name, volume, muted }: EngineOutput) => ({
  ...(name ? { name: name.slice(0, 200) } : {}),
  ...(volume == null ? {} : { volume }),
  ...(muted == null ? {} : { muted }),
});
/** The engine starts every message with its code. */
function levelsFailure(said: string, request: LevelsRequest): LevelsFailure {
  const code = LevelsFailureSchema.safeParse(/^levels_(\w+)/.exec(said)?.[1]);
  if (code.success) return code.data;
  // A fault nobody foresaw says nothing about whether the change went through.
  return request.action.startsWith("set_") ? "unconfirmed" : "failed";
}
async function levelsReply(mod: GuardModule, request: LevelsRequest): Promise<LevelsReply> {
  if (request.action === "read_volume")
    return mod.soundOutput
      ? { output: soundOutput(await mod.soundOutput()) }
      : { failed: "unsupported" };
  if (!mod.setSoundOutput) return { failed: "unsupported" };
  const { volume, muted } = request;
  const change = await mod.setSoundOutput({
    ...(volume === undefined ? {} : { volume }),
    ...(muted === undefined ? {} : { muted }),
  });
  return { before: soundOutput(change.before), after: soundOutput(change.after) };
}

async function handleLevels({
  id,
  modulePath,
  request,
}: Extract<NativeInputGuardRequest, { type: "levels" }>) {
  let reply: LevelsReply;
  try {
    reply = await levelsReply(load(modulePath), request);
  } catch (error) {
    reply = { failed: levelsFailure(error instanceof Error ? error.message : "", request) };
  }
  post({ type: "levels", id, reply });
}

function handleIdle(id: number) {
  if (!engine) {
    post({ type: "idle", id, humanIdleMs: null, listening: false });
    return;
  }
  const s = engine.stats();
  post({ type: "idle", id, humanIdleMs: s.humanIdleMs ?? null, listening: s.listening });
}

function handleShutdown() {
  if (closing) return;
  closing = true;
  stopCapture();
  let refused = false;
  try {
    // stop() fails while a batch runs, and the batch would keep this process and go on. The trip
    // ends it.
    engine?.trip("host_stop");
    engine?.stop();
  } catch {
    refused = true;
  }
  engine = undefined;
  post({ type: "shutdown_ack", ...(refused ? { refused } : {}) });
  process.exit(0);
}

async function handle(request: NativeInputGuardRequest) {
  switch (request.type) {
    case "start":
      handleStart(request);
      return;
    case "batch":
    case "background":
    case "borrow":
    case "type_on":
      await handleBatch(request);
      return;
    case "own_input_begin":
      if (request.anew) engine?.reset();
      engine?.beginOwnInput?.(request.limitMs);
      post({ type: "own_input", id: request.id });
      return;
    case "own_input_end":
      engine?.endOwnInput?.();
      return;
    case "idle":
      handleIdle(request.id);
      return;
    case "scan":
      await handleScan(request);
      return;
    case "levels":
      await handleLevels(request);
      return;
    case "settle": {
      // Do not queue behind captures, start one, or keep it alive. A late reply from
      // a different filter cannot speed up the current step.
      const current = live;
      let stable = false;
      if (current?.pid === request.pid && current.windowId === request.windowId) {
        try {
          stable =
            (await current.pacing.wait()) === true &&
            current === live &&
            current.pid === request.pid &&
            current.windowId === request.windowId;
        } catch {
          // Stopped or unsupported. The caller uses the ordinary delay.
        }
      }
      post({ type: "settled", id: request.id, stable });
      return;
    }
    case "capture": {
      const next = captureQueue.then(() => handleCapture(request));
      captureQueue = next.catch(() => undefined);
      await next;
      return;
    }
    case "capture_stop":
      // After the captures already asked for, so none of them restarts the session.
      captureQueue = captureQueue.then(stopCapture);
      return;
    case "permission":
      handlePermission(request);
      return;
    case "stop":
      engine?.trip("host_stop");
      return;
    case "shutdown":
      handleShutdown();
      return;
  }
}

parent.on("message", (event) => {
  const parsed = NativeInputGuardRequestSchema.safeParse(event.data);
  if (!parsed.success) return;
  void handle(parsed.data).catch(() => {
    // Each handler already replies on its own errors.
  });
});
