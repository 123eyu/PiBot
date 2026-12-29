import { execFile } from "node:child_process";
import { basename, join } from "node:path";
import {
  ComputerError,
  type ForegroundBorrow,
  type MeantElement,
  type NativeBatchReport,
  type NativeInputAction,
  type NativeInputGuard,
  nativeInputFailure,
} from "@pibot/computer";
import type { Logger } from "@pibot/observability";
import { utilityProcess } from "electron";
import {
  type NativeInputGuardReply,
  NativeInputGuardReplySchema,
  type NativeInputGuardRequest,
} from "./native-input-guard-protocol.ts";

const START_TIMEOUT_MS = 5_000;
const IDLE_TIMEOUT_MS = 2_000;
/**
 * The driver's own keys wait no longer than this for the engine to know about them. The answer
 * takes a few ms, but without it nobody hears that the person came, so a busy computer gets time.
 */
const OWN_INPUT_TIMEOUT_MS = 500;
/** The engine forgets a step of the driver whose end never reaches it. */
const OWN_INPUT_LIMIT_MS = 10_000;
/** A long text takes the driver longer than that, so the engine hears that it still goes on. */
const OWN_INPUT_AGAIN_MS = 4_000;
/** No longer than this in all: past it, input that programs make counts as the person's again. */
const OWN_INPUT_MOST_MS = 30_000;
/**
 * Input this short before a step still counts as the person's. Never less than the engine's own
 * limit (PERSON_ACTIVE, 5 s): up to there, input stops a step in an app that is already in front,
 * and the model must not be told that nobody was there. Some apps also take seconds to show a window.
 */
const SWITCHING_MS = 5_000;
const PROMPT_TIMEOUT_MS = 15_000;
const BATCH_TIMEOUT_MS = 15_000;
// The engine types about 200 characters a second on Windows (one per event, so the XAML
// Notepad and IMEs keep them in order); a 10 000 character text needs about 50 s.
const TYPE_MS_PER_CHAR = 8;
// After a line break or a Tab the engine lets the app catch up for 50 ms.
const TYPE_MS_PER_BREAK = 60;
const NOT_READY_RETRY_MS = 30_000;
// The worker's scan budget (2.5 s) plus room for the process hop; past it the JXA scan takes over.
const SCAN_TIMEOUT_MS = 4_000;
// The worker waits up to 600 ms for a fresh frame (twice after switching app); past this the
// driver captures through Cua instead.
const CAPTURE_TIMEOUT_MS = 2_500;
const SHUTDOWN_GRACE_MS = 2_000;
const MAX_UNEXPECTED_EXITS = 3;

interface ManagedWorker {
  proc: Electron.UtilityProcess;
  exited: Promise<void>;
  ready: boolean;
  /** What its module offers, from its `started` answer. */
  features: { background: boolean; borrow: boolean; ownInput: boolean; typeOn: boolean };
}

interface PendingCall {
  resolve(reply: NativeInputGuardReply): void;
  reject(error: ComputerError): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface NativeInputGuardHost extends NativeInputGuard {
  /** Input Monitoring for the guard without starting it; undefined when the module is unusable. */
  inputMonitoring(prompt: boolean): Promise<boolean | undefined>;
  /** Whether the module can serve captureImage; known once inputMonitoring has answered. */
  captureSupported(): boolean;
  /** The user's switch for captureImage, off at first. Off also ends a running capture. */
  setLiveCapture(enabled: boolean): void;
  /** Permanently shuts it down (host stop / quit). */
  dispose(): Promise<void>;
}

/** The app a process belongs to, by its program path only (never a window title). */
function appOfProcess(pid: number): Promise<string | undefined> {
  if (process.platform === "win32") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile("ps", ["-p", String(pid), "-o", "comm="], { timeout: 500 }, (error, out) => {
      if (error) return resolve(undefined);
      const path = String(out).trim();
      const name = /([^/]+)\.app\//.exec(path)?.[1] ?? basename(path);
      resolve(name.replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 60) || undefined);
    });
  });
}

/**
 * Says which app's window took the point. Without it the refusal reads the same for a tooltip,
 * another app's panel and a window that moved, to the model and in the log.
 */
async function nameCoveringApp(failure: ComputerError, report: NativeBatchReport) {
  const pid = /^policy denied: pid (\d+) not granted$/.exec(report.error ?? "")?.[1];
  if (failure.detail !== "point_not_on_app_window" || !pid) return failure;
  const app = await appOfProcess(Number(pid));
  return new ComputerError(
    failure.code,
    app ? `${failure.detail}: covered by ${app}` : failure.detail,
    `covered_by_pid ${pid}`,
    undefined,
    undefined,
    failure.disposition,
  );
}

/**
 * A background step stops when its app comes to the front, and the engine takes that for the
 * person. An app also comes forward by itself, when its button is pressed for example. "The person
 * took over" would then make the task end early, so what the engine's clock saw decides: with input
 * since shortly before the step, or without an answer from the clock, it stays the person.
 */
function cameByItself(failure: ComputerError, idle: NativeInputGuardReply | undefined, ms: number) {
  if (idle?.type !== "idle" || !idle.listening) return failure;
  if (idle.humanIdleMs !== null && idle.humanIdleMs < ms + SWITCHING_MS) return failure;
  return new ComputerError(
    failure.code,
    "window_came_forward",
    failure.diagnostic,
    undefined,
    undefined,
    failure.disposition,
  );
}

/** Every screen point a batch presses, drags between or scrolls at. */
function pointsOf(actions: readonly NativeInputAction[]) {
  return actions.flatMap((action) =>
    "from" in action
      ? [action.from, action.to]
      : "x" in action
        ? [{ x: action.x, y: action.y }]
        : [],
  );
}

export function createNativeInputGuardHost(options: {
  outputDir: string;
  modulePath: string;
  logger: Pick<Logger, "info" | "warn">;
  /** Wraps each borrowed step (the overlay steps out of the way; see computer-host). */
  duringBorrow?<T>(fn: () => Promise<T>, points: { x: number; y: number }[]): Promise<T>;
}): NativeInputGuardHost {
  const entry = join(options.outputDir, "native-input-guard-worker.js");
  const pending = new Map<number, PendingCall>();
  const warned = new Set<string>();
  let worker: ManagedWorker | undefined;
  let starting: Promise<boolean> | undefined;
  let stopping: Promise<void> | undefined;
  let queue = Promise.resolve();
  let nextId = 1;
  let unexpectedExits = 0;
  let notReadyAt: number | undefined;
  let disposed = false;
  let scanUnsupported = false;
  let captureUnsupported = false;
  let captureSupported = false;
  let captureEnabled = false;
  let generation = 0;

  const unavailable = (reason: string) => {
    if (warned.has(reason)) return;
    warned.add(reason);
    options.logger.warn(
      JSON.stringify({ module: "computer", event: "input_guard_unavailable", reason }),
    );
  };

  const detach = (error: ComputerError) => {
    // Only the current worker owns pending calls. Late exits after shutdown or kill are expected.
    worker = undefined;
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    pending.clear();
  };

  const kill = (target: ManagedWorker) => {
    try {
      target.proc.kill();
    } catch {
      // The process may already have exited.
    }
  };

  const shutdown = (): Promise<void> => {
    const target = worker;
    if (!target) return stopping ?? Promise.resolve();
    detach(new ComputerError("cancelled", "native_input_released"));
    stopping = (async () => {
      let grace: ReturnType<typeof setTimeout> | undefined;
      try {
        target.proc.postMessage({ type: "shutdown" } satisfies NativeInputGuardRequest);
        await Promise.race([
          target.exited,
          new Promise<void>((resolve) => {
            grace = setTimeout(() => {
              kill(target);
              resolve();
            }, SHUTDOWN_GRACE_MS);
          }),
        ]);
      } catch {
        kill(target);
      } finally {
        clearTimeout(grace);
      }
    })().finally(() => {
      stopping = undefined;
    });
    return stopping;
  };

  const spawnWorker = (): ManagedWorker => {
    const proc = utilityProcess.fork(entry, [], {
      serviceName: "Pi Bot Input Guard",
      stdio: "ignore",
    });
    const exited = new Promise<void>((resolve) => {
      proc.once("exit", () => {
        resolve();
        if (worker !== target) return;
        detach(new ComputerError("driver_error", "native_input_exited"));
        if (++unexpectedExits === MAX_UNEXPECTED_EXITS)
          options.logger.warn(
            JSON.stringify({ module: "computer", event: "input_guard_disabled" }),
          );
      });
    });
    const target: ManagedWorker = {
      proc,
      exited,
      ready: false,
      features: { background: false, borrow: false, ownInput: false, typeOn: false },
    };
    worker = target;
    proc.on("message", (raw: unknown) => {
      const parsed = NativeInputGuardReplySchema.safeParse(raw);
      if (!parsed.success) {
        options.logger.warn(
          JSON.stringify({ module: "computer", event: "input_guard_invalid_reply" }),
        );
        if (worker === target)
          detach(new ComputerError("driver_error", "native_input_invalid_reply"));
        kill(target);
        return;
      }
      const reply = parsed.data;
      if (reply.type === "shutdown_ack") {
        if (reply.refused)
          options.logger.warn(
            JSON.stringify({ module: "computer", event: "input_guard_stop_refused" }),
          );
        return;
      }
      if (worker !== target) return;
      const call = pending.get(reply.id);
      if (!call) return;
      pending.delete(reply.id);
      clearTimeout(call.timer);
      call.resolve(reply);
    });
    return target;
  };

  const request = (
    target: ManagedWorker,
    message: Extract<NativeInputGuardRequest, { id: number }>,
    timeout: number,
  ): Promise<NativeInputGuardReply> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(message.id);
        reject(new ComputerError("timeout", "native_input_timeout"));
        // A slow answer to a question is not a stuck batch: keep the worker.
        if (
          message.type === "idle" ||
          message.type === "own_input_begin" ||
          message.type === "permission" ||
          message.type === "scan" ||
          message.type === "settle" ||
          message.type === "capture"
        )
          return;
        if (message.type === "start") notReadyAt = Date.now();
        detach(new ComputerError("driver_error", "native_input_exited"));
        kill(target);
      }, timeout);
      pending.set(message.id, { resolve, reject, timer });
      try {
        target.proc.postMessage(message);
      } catch {
        detach(new ComputerError("driver_error", "native_input_refused"));
        kill(target);
      }
    });

  const start = async (current: number): Promise<boolean> => {
    try {
      if (stopping) await stopping;
      if (current !== generation) return false;
      const target = worker ?? spawnWorker();
      const reply = await request(
        target,
        { type: "start", id: nextId++, modulePath: options.modulePath },
        START_TIMEOUT_MS,
      );
      if (worker !== target) return false;
      if (reply.type === "started" && reply.ready) {
        target.ready = true;
        target.features = {
          background: !!reply.background,
          borrow: !!reply.borrow,
          ownInput: !!reply.ownInput,
          typeOn: !!reply.typeOn,
        };
        return true;
      }
      notReadyAt = Date.now();
      unavailable(reply.type === "started" ? (reply.reason ?? "start_failed") : "start_error");
      await shutdown();
    } catch {
      if (current === generation) unavailable("start_error");
    }
    return false;
  };

  const ready = (signal?: AbortSignal): Promise<boolean> => {
    if (disposed || unexpectedExits >= MAX_UNEXPECTED_EXITS) return Promise.resolve(false);
    if (starting) return starting;
    if (worker?.ready) return Promise.resolve(true);
    if (
      signal?.aborted ||
      (notReadyAt !== undefined && Date.now() - notReadyAt < NOT_READY_RETRY_MS)
    )
      return Promise.resolve(false);
    const current = generation;
    starting = start(current).finally(() => {
      if (current === generation) starting = undefined;
    });
    return starting;
  };

  const runBatch = async (
    kind: "batch" | "background" | "borrow" | "type_on",
    pid: number,
    windowId: number,
    actions: readonly NativeInputAction[],
    signal?: AbortSignal,
    ran?: (count: number) => void,
    meant?: MeantElement,
  ): Promise<NativeBatchReport> => {
    signal?.throwIfAborted();
    if (!(await ready(signal)) || !worker?.ready)
      throw new ComputerError("driver_error", "native_input_unavailable");
    signal?.throwIfAborted();
    const target = worker;
    const onAbort = () => {
      if (worker !== target) return;
      try {
        target.proc.postMessage({ type: "stop" } satisfies NativeInputGuardRequest);
      } catch {
        // A failed stop must not leave the batch running.
        detach(new ComputerError("driver_error", "native_input_exited"));
        kill(target);
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const id = nextId++;
      const began = performance.now();
      const reply = await request(
        target,
        kind === "batch"
          ? { type: kind, id, pid, actions: [...actions] }
          : kind === "background" && meant
            ? { type: kind, id, pid, windowId, actions: [...actions], meant }
            : { type: kind, id, pid, windowId, actions: [...actions] },
        BATCH_TIMEOUT_MS +
          actions.reduce((ms, a) => {
            if (a.type !== "type") return ms;
            const breaks = a.text.match(/[\r\n\t]/g)?.length ?? 0;
            return ms + TYPE_MS_PER_CHAR * a.text.length + TYPE_MS_PER_BREAK * breaks;
          }, 0),
      );
      if (reply.type === "report") {
        const { executed, outcome } = reply.report;
        // Of a batch that stopped, the last action counted may have been cut short.
        if (kind === "type_on")
          ran?.(outcome === "completed" ? executed : Math.max(0, executed - 1));
        signal?.throwIfAborted();
        const failure = nativeInputFailure(reply.report, actions);
        if (failure && kind === "background" && failure.detail === "user_took_over") {
          const idle = await request(
            target,
            { type: "idle", id: nextId++ },
            OWN_INPUT_TIMEOUT_MS,
          ).catch(() => undefined);
          throw cameByItself(failure, idle, performance.now() - began);
        }
        if (failure) throw await nameCoveringApp(failure, reply.report);
        return reply.report;
      }
      if (reply.type === "error" && reply.detail === "unsupported" && kind !== "batch") {
        // An older module: stop offering what it cannot do; nothing was sent.
        target.features[kind === "type_on" ? "typeOn" : kind] = false;
        throw new ComputerError("unsupported", "native_window_batch_unsupported");
      }
      if (
        reply.type === "error" &&
        (reply.detail.includes("listener not running") || reply.detail === "not_started")
      )
        target.ready = false;
      // The engine's reason goes to the log: without it every refusal looks the same.
      throw new ComputerError(
        "driver_error",
        "native_input_refused",
        reply.type === "error" ? reply.detail : undefined,
      );
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  };

  /**
   * `send` with the driver's input marked as ours. It is told whether the engine knows of it;
   * `anew` has the engine forget what the person did before.
   */
  const marked = async <T>(
    target: ManagedWorker,
    send: (known: boolean) => Promise<T>,
    personCame?: () => void,
    anew = false,
  ): Promise<T> => {
    const began = performance.now();
    /** Until when the engine surely knows. Past it, input counts as the person's as before. */
    let markedUntil = 0;
    const mark = async (first = false) => {
      const at = performance.now();
      const reply = await request(
        target,
        {
          type: "own_input_begin",
          id: nextId++,
          limitMs: OWN_INPUT_LIMIT_MS,
          ...(first && anew && { anew }),
        },
        OWN_INPUT_TIMEOUT_MS,
      ).catch(() => undefined);
      // A gap between two marks is for good: what came in it is counted as the person's.
      if (reply?.type === "own_input" && (markedUntil === 0 || at < markedUntil))
        markedUntil = at + OWN_INPUT_LIMIT_MS;
    };
    await mark(true);
    const known = markedUntil > 0;
    const again = setInterval(() => {
      if (performance.now() - began + OWN_INPUT_LIMIT_MS > OWN_INPUT_MOST_MS) clearInterval(again);
      else void mark();
    }, OWN_INPUT_AGAIN_MS);
    try {
      const sending = performance.now();
      const done = await send(known);
      // Where the engine may have taken the driver's keys for the person's, its answer says
      // nothing. Asked while the mark still holds: so the driver's last keys are not theirs.
      const asked = performance.now();
      let answered = false;
      if (personCame && known && asked + OWN_INPUT_TIMEOUT_MS < markedUntil) {
        const reply = await request(
          target,
          { type: "idle", id: nextId++ },
          OWN_INPUT_TIMEOUT_MS,
        ).catch(() => undefined);
        answered = reply?.type === "idle" && reply.listening;
        const idle = answered && reply?.type === "idle" ? reply.humanIdleMs : null;
        if (idle !== null && idle < asked - sending) personCame();
      }
      if (personCame && !answered)
        options.logger.warn(
          JSON.stringify({ module: "computer", event: "own_input_unclear", marked: known }),
        );
      return done;
    } finally {
      clearInterval(again);
      try {
        target.proc.postMessage({ type: "own_input_end" } satisfies NativeInputGuardRequest);
      } catch {
        // The worker is gone, and its listener with it.
      }
    }
  };

  /** One step at a time: the engine refuses a second batch while one runs. */
  const inTurn = <T>(step: () => Promise<T>): Promise<T> => {
    const next = queue.then(step);
    queue = next.then(
      () => undefined,
      () => {
        // The caller observes the rejection; later batches can still run.
      },
    );
    return next;
  };

  const queued = (
    kind: "batch" | "background" | "borrow",
    pid: number,
    windowId: number,
    actions: readonly NativeInputAction[],
    signal?: AbortSignal,
    meant?: MeantElement,
  ) => {
    signal?.throwIfAborted();
    const current = generation;
    return inTurn(async () => {
      if (current !== generation) throw new ComputerError("cancelled", "native_input_released");
      return runBatch(kind, pid, windowId, actions, signal, undefined, meant);
    });
  };

  const release = (): Promise<void> => {
    // A queued batch must never reopen a listener after its grant has been released.
    generation++;
    starting = undefined;
    notReadyAt = undefined;
    return shutdown();
  };

  return {
    ready,
    async inputMonitoring(prompt) {
      try {
        if (disposed || unexpectedExits >= MAX_UNEXPECTED_EXITS) return undefined;
        if (stopping) await stopping;
        const spawned = worker === undefined;
        const target = worker ?? spawnWorker();
        const reply = await request(
          target,
          { type: "permission", id: nextId++, modulePath: options.modulePath, prompt },
          prompt ? PROMPT_TIMEOUT_MS : IDLE_TIMEOUT_MS,
        );
        const result =
          reply.type === "permission" ? (reply.inputMonitoring ?? undefined) : undefined;
        if (result) notReadyAt = undefined;
        if (reply.type === "permission" && reply.capture !== undefined)
          captureSupported = reply.capture;
        if (spawned && worker === target && !target.ready && !starting) void shutdown();
        return result;
      } catch {
        // An unavailable guard must not block the other permission checks.
        return undefined;
      }
    },
    async secureFrames(pid, window, signal) {
      // Needs only the module, so it works before (and without) Input Monitoring. Any failure
      // returns undefined and the driver scans with its JXA helper instead.
      if (disposed || unexpectedExits >= MAX_UNEXPECTED_EXITS || scanUnsupported || signal?.aborted)
        return undefined;
      try {
        if (stopping) await stopping;
        const target = worker ?? spawnWorker();
        const reply = await request(
          target,
          {
            type: "scan",
            id: nextId++,
            modulePath: options.modulePath,
            pid,
            ...(window ? { window } : {}),
          },
          SCAN_TIMEOUT_MS,
        );
        if (reply.type === "scan") return reply.scan;
        if (reply.type === "error" && reply.detail === "unsupported") scanUnsupported = true;
      } catch {
        // Fall through to the driver's own scan.
      }
      return undefined;
    },
    captureSupported: () => captureSupported,
    setLiveCapture(enabled) {
      if (enabled === captureEnabled) return;
      captureEnabled = enabled;
      if (enabled || !worker) return;
      try {
        worker.proc.postMessage({ type: "capture_stop" } satisfies NativeInputGuardRequest);
      } catch {
        // The worker is already exiting, and its capture ends with it.
      }
    },
    async waitForSettle(pid, windowId) {
      const target = worker;
      if (!target || disposed || stopping || !captureEnabled || captureUnsupported) return false;
      try {
        const reply = await request(target, { type: "settle", id: nextId++, pid, windowId }, 300);
        return captureEnabled && target === worker && reply.type === "settled" && reply.stable;
      } catch {
        return false;
      }
    },
    async captureImage(want, signal) {
      // Needs only the module and Screen Recording, like the scan. Any failure returns undefined
      // and the driver captures through Cua.
      if (
        !captureEnabled ||
        disposed ||
        unexpectedExits >= MAX_UNEXPECTED_EXITS ||
        captureUnsupported ||
        signal?.aborted
      )
        return undefined;
      try {
        if (stopping) await stopping;
        // Turned off while waiting: a capture sent now would start after the stop.
        if (!captureEnabled) return undefined;
        const target = worker ?? spawnWorker();
        const reply = await request(
          target,
          {
            type: "capture",
            id: nextId++,
            modulePath: options.modulePath,
            ...want,
            deadlineMs: Date.now() + CAPTURE_TIMEOUT_MS,
          },
          CAPTURE_TIMEOUT_MS,
        );
        // One line per capture: which path served the screenshot and what it cost, without
        // anything from the picture itself.
        options.logger.info(
          JSON.stringify({
            module: "computer",
            event: "live_capture",
            ...(reply.type === "image"
              ? {
                  ok: true,
                  ms: Math.round(reply.image.ms),
                  bytes: reply.image.bytes.byteLength,
                  coverage: Math.round(reply.image.coverage * 1000) / 1000,
                  uniform: reply.image.uniform,
                }
              : { ok: false, detail: reply.type === "error" ? reply.detail : reply.type }),
          }),
        );
        if (reply.type === "image") return reply.image;
        if (reply.type === "error" && reply.detail === "unsupported") captureUnsupported = true;
      } catch (error) {
        options.logger.info(
          JSON.stringify({
            module: "computer",
            event: "live_capture",
            ok: false,
            detail: error instanceof Error ? error.message.slice(0, 80) : "unknown",
          }),
        );
        // Fall through to Cua's capture.
      }
      return undefined;
    },
    async humanIdleSeconds(signal) {
      const target = worker;
      if (!target?.ready || signal?.aborted) return undefined;
      try {
        const reply = await request(target, { type: "idle", id: nextId++ }, IDLE_TIMEOUT_MS);
        if (reply.type !== "idle") return undefined;
        if (!reply.listening) {
          target.ready = false;
          return undefined;
        }
        return reply.humanIdleMs === null ? undefined : reply.humanIdleMs / 1000;
      } catch {
        // The driver can still use its system idle probe.
        return undefined;
      }
    },
    async duringOwnInput(send, personCame) {
      const target = worker;
      if (!target?.ready || !target.features.ownInput) return send();
      return marked(target, () => send(), personCame);
    },
    async typeOn(pid, windowId, start, rest, { signal, inject, ran } = {}) {
      signal?.throwIfAborted();
      const current = generation;
      const target = worker;
      if (!target?.ready || !target.features.typeOn || !target.features.ownInput) return false;
      // Queued as a whole: a batch of another run in between would forget the person's input.
      return inTurn(async () => {
        if (current !== generation) throw new ComputerError("cancelled", "native_input_released");
        // Started anew while this waited for its turn: `target` is not the listener any more.
        if (worker !== target) return false;
        const began = await marked(
          target,
          async (known) => {
            if (known) await start();
            return known;
          },
          undefined,
          true,
        );
        if (!began) return false;
        const run = async () => {
          // A listener started anew has not seen what the person did since the start.
          if (worker !== target) throw new ComputerError("driver_error", "native_input_exited");
          await runBatch("type_on", pid, windowId, rest, signal, ran);
        };
        await (inject ? inject(run) : run());
        return true;
      });
    },
    async run(pid, actions, signal) {
      await queued("batch", pid, 0, actions, signal);
    },
    async runBackground(pid, windowId, actions, signal, meant) {
      await queued("background", pid, windowId, actions, signal, meant);
    },
    async runBorrowed(pid, windowId, actions, signal): Promise<ForegroundBorrow> {
      const step = () => queued("borrow", pid, windowId, actions, signal);
      const borrow = (
        await (options.duringBorrow ? options.duringBorrow(step, pointsOf(actions)) : step())
      ).borrow;
      return {
        borrowMs: borrow?.activateMs ?? 0,
        ...(borrow?.restored ? { returnMs: borrow.restoreMs } : {}),
        ...(borrow?.sheet !== undefined ? { toSheet: true } : {}),
      };
    },
    supports(feature) {
      return !!worker?.ready && worker.features[feature];
    },
    release,
    dispose() {
      disposed = true;
      return release();
    },
  };
}
