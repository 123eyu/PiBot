import type {
  ComputerFailure,
  HostComputerParams,
  HostComputerResults,
} from "@pibot/protocol-base";
import { aimProcess, forgetProcess } from "../actions/app-process.ts";
import { createWindowCheck, screenshot } from "../actions/capture.ts";
import { keepEarlierIds } from "../actions/earlier-ids.ts";
import { createFrameRegistry } from "../actions/frames.ts";
import type { ImageCodec } from "../actions/image.ts";
import { keys, pointer, uiAction } from "../actions/input.ts";
import { tracksField } from "../actions/last-field.ts";
import { launchCommand, runLaunch } from "../actions/launch.ts";
import { closeList, forgetList, runsWithList } from "../actions/open-list.ts";
import { checkedOpenTarget } from "../actions/open-target.ts";
import { clearsRefusedText } from "../actions/refused-text.ts";
import { uiTree } from "../actions/tree-read.ts";
import { uiBatch } from "../actions/ui-batch.ts";
import { bringToFront } from "../actions/window-foreground.ts";
import { resolveAppName } from "../core/app-names.ts";
import { categoryHint } from "../core/categories.ts";
import {
  type Call,
  createAppQueue,
  type DisplayCapture,
  describeApp,
  forgetRunningApps,
  forgetWindows,
  grantKeyOf,
  noteDone,
  resolveApp,
  type ScreenAccess,
  type ServiceContext,
  waitUntilVisible,
  withOpenWindows,
} from "../core/context.ts";
import { ComputerError, defaultDisposition, failure, notDelivered } from "../core/errors.ts";
import type { ComputerDriver } from "../core/types.ts";
import { isWindowLayer } from "../core/types.ts";
import { createActivityTracker } from "../guard/activity.ts";
import { createGrantRegistry, type RevokeBy } from "../guard/grants.ts";

// Most apps show a window within 1–2 s of `open`; past this the model gets control back anyway.
const OPEN_WAIT_MS = 3000;

/** What only looks; anything else may have changed what a window shows. */
const LOOKS: ReadonlySet<string> = new Set([
  "host.computer.uiTree",
  "host.computer.screenshot",
  "host.computer.frontmostApp",
]);

/** What works in one window of an app, and so in one process of it. */
const AIMED: ReadonlySet<string> = new Set([
  "host.computer.uiTree",
  "host.computer.screenshot",
  "host.computer.uiAction",
  "host.computer.pointer",
  "host.computer.keys",
  "host.computer.bringToFront",
]);

/** Methods that act under a grant token (everything except status / settings / grants). */
export type GrantedMethod = Exclude<
  keyof HostComputerParams,
  | "host.computer.status"
  | "host.computer.installedApps"
  | "host.computer.resolveAppName"
  | "host.computer.openSystemSettings"
  | "host.computer.resetPermissions"
  | "host.computer.grants.set"
  | "host.computer.grants.revoke"
  | "host.computer.closeLists"
>;

export interface AuditEntry {
  method: GrantedMethod;
  botId: string;
  runId: string;
  app?: string;
  ok: boolean;
  code?: string;
  /** The machine hint the model also sees (e.g. which window state blocked a screenshot). */
  detail?: string;
  /** What the driver said, scrubbed (ComputerError.diagnostic); log only, never to the model. */
  diagnostic?: string;
  /**
   * What was acted on, for ui actions: the element action name, or the menu path. Menu
   * titles are the app's UI labels, not user content; capped like the app name.
   */
  target?: string;
  ms: number;
  treeTiming?: Call["treeTiming"];
  displayRead?: Call["displayRead"];
  completed?: number;
  /** What the platform said a ui action did; log only. */
  effect?: string;
}

export interface ComputerServiceOptions {
  driver: ComputerDriver;
  codec: ImageCodec;
  displays?: DisplayCapture;
  /** macOS Screen Recording preflight (the same check as Settings · Computer). */
  screenAccess?(): ScreenAccess;
  blocked?(app: { id: string; name: string }): boolean;
  /** One line per call (who, which app, outcome); never screen text, values or images. */
  audit?(entry: AuditEntry): void;
  /** Called for unexpected driver failures (bugs), with a fixed message and no payload. */
  onInternalError?(method: GrantedMethod, error: unknown): void;
  onCleanupError?(): void;
  now?(): number;
  /** Where a run is about to act (window and point), for the host's on-window overlay. */
  acted?: ServiceContext["acted"];
}

/**
 * The host-side computer service: verifies the grant token on every call, resolves and checks
 * the app (blocklist first, then the grant), serialises per app, runs the platform driver and
 * maps expected refusals to `{ ok: false, code }`. Resident helpers are released as soon as the
 * last grant goes away (run ended, stopped, or brain exited).
 */
/**
 * macOS reports a window in Stage Manager's hidden side strip as on screen and on this Space, yet
 * parks it off every display (seen: 47×98 at x = -239). Such a window is not visible: it is marked
 * off this Space, so a screenshot names Stage Manager and the person is offered to bring it forward.
 */
function offDisplayAware(driver: ComputerDriver, displays: DisplayCapture | undefined) {
  const displayFor = displays?.displayFor;
  if (driver.platform !== "darwin" || !displayFor) return driver;
  return {
    ...driver,
    async windows(pid: number, signal?: AbortSignal) {
      const list = await driver.windows(pid, signal);
      return list.map((window) =>
        window.onScreen &&
        window.onCurrentSpace &&
        !window.minimized &&
        isWindowLayer(window) &&
        displayFor(window.bounds) === undefined
          ? { ...window, onCurrentSpace: false }
          : window,
      );
    },
  } satisfies ComputerDriver;
}

export function createComputerService(options: ComputerServiceOptions) {
  const now = options.now ?? Date.now;
  let releasing: Promise<void> | undefined;
  const release = () => {
    releasing ??= Promise.resolve().then(async () => {
      await Promise.allSettled([
        ...[...inFlight].map((call) => call.operation),
        ...nameLookups,
        ...closing,
      ]);
      try {
        ctx.secureScans?.clear();
        ctx.secureKnown?.clear();
        keepEarlierIds(ctx);
        ctx.elements.clear();
        forgetWindows(ctx);
        forgetRunningApps(ctx);
        await options.driver.release();
      } catch {
        options.onCleanupError?.();
        throw new ComputerError("driver_error", "computer_drain_unconfirmed");
      }
      releasing = undefined;
    });
    return releasing;
  };
  const grants = createGrantRegistry({
    now,
    onEmpty: () => {
      void release().catch(() => {
        // release logged the failure; drain/dispose still observe its rejected cleanup barrier.
      });
    },
  });
  const ctx: ServiceContext = {
    driver: offDisplayAware(options.driver, options.displays),
    grants,
    codec: options.codec,
    displays: options.displays,
    screenAccess: options.screenAccess,
    blocked: options.blocked ?? (() => false),
    frames: createFrameRegistry({ now }),
    activity: createActivityTracker({ now }),
    elements: new Map(),
    now,
    ...(options.acted ? { acted: options.acted } : {}),
  };
  const checkWindow = createWindowCheck(ctx);
  // The live grant per run, and the old tokens whose state moved to a replacement.
  const runGrantKeys = new Map<string, string>();
  const superseded = new Set<string>();
  const lifetime = new AbortController();
  const nameLookups = new Set<Promise<unknown>>();
  const closing = new Set<Promise<unknown>>();
  /** One at a time per run: each looks whether the list is still open before it presses a key. */
  const closingOf = new Map<string, Promise<unknown>>();
  /**
   * Closes the lists these runs opened, after their running calls. Started before the grants go:
   * dropping the last one releases the driver, which waits for this.
   */
  const closeLists = async (by?: { runId: string } | { botId: string }) => {
    const jobs = runsWithList(ctx, by).map((run) => {
      const calls = [...inFlight].filter(({ scope }) => scope.runId === run.runId);
      const before = closingOf.get(run.runId);
      const job = Promise.allSettled([before, ...calls.map((call) => call.operation)]).then(() =>
        closeList(ctx, run),
      );
      closing.add(job);
      closingOf.set(run.runId, job);
      return job.finally(() => {
        closing.delete(job);
        if (closingOf.get(run.runId) === job) closingOf.delete(run.runId);
      });
    });
    return (await Promise.all(jobs)).includes("closed");
  };
  /** The run is over: a list the person keeps from closing is theirs from now on. */
  const ended = (by?: { runId: string } | { botId: string }) => {
    const runs = runsWithList(ctx, by);
    if (runs.length)
      void closeLists(by).then(() => {
        for (const run of runs) forgetList(ctx, run);
      });
  };
  const serial = createAppQueue();
  const inFlight = new Set<{
    scope: Call["scope"];
    key: string;
    operation: Promise<unknown>;
  }>();

  async function run<K extends GrantedMethod>(
    method: K,
    params: HostComputerParams[K],
    request: AbortSignal | undefined,
    action: (call: Call) => Promise<HostComputerResults[K]>,
    target?: string,
  ): Promise<HostComputerResults[K]> {
    const started = now();
    let scope: Call["scope"] | undefined;
    let result: HostComputerResults[K] | ComputerFailure;
    let diagnostic: string | undefined;
    const treeTiming: NonNullable<Call["treeTiming"]> = {};
    let activeCall: Call | undefined;
    try {
      await releasing;
      scope = grants.verify(params.token);
      const current = scope;
      const key = grantKeyOf(params.token);
      const operation = Promise.resolve().then(() => {
        const signal = request ? AbortSignal.any([current.signal, request]) : current.signal;
        signal.throwIfAborted();
        assertAwaited(params);
        activeCall = { scope: current, grantKey: key, signal, treeTiming };
        const aimed = activeCall;
        if (!AIMED.has(method)) return action(aimed);
        const named = params as unknown as Partial<Parameters<typeof aimProcess>[2]>;
        const { app } = named;
        // A picture of the whole display names no app.
        if (app === undefined) return action(aimed);
        const acts = !LOOKS.has(method) && method !== "host.computer.bringToFront";
        return aimProcess(ctx, aimed, { ...named, app }, acts).then(() => {
          signal.throwIfAborted();
          assertAwaited(params);
          return action(aimed);
        });
      });
      const pending = { scope, key, operation };
      inFlight.add(pending);
      try {
        result = await operation;
        if (result.ok && activeCall) noteDone(ctx, activeCall);
      } finally {
        if (!LOOKS.has(method)) ctx.steppedAt = now();
        inFlight.delete(pending);
      }
    } catch (error) {
      const expected = failure(error);
      if (!expected) options.onInternalError?.(method, error);
      if (error instanceof ComputerError) diagnostic = error.diagnostic;
      result = expected ?? {
        ok: false,
        code: "driver_error",
        // The call may have stopped anywhere, including after the driver was handed input.
        disposition: defaultDisposition("driver_error"),
      };
    }
    if (!result.ok && activeCall && "app" in params && typeof params.app === "string")
      result = await withOpenWindows(ctx, activeCall, params.app, result);
    if (scope)
      options.audit?.({
        method,
        botId: scope.botId,
        runId: scope.runId,
        app:
          "app" in params && typeof params.app === "string" ? params.app.slice(0, 200) : undefined,
        ok: result.ok,
        code: result.ok ? undefined : result.code,
        detail: result.ok ? undefined : result.detail,
        diagnostic,
        ...(target ? { target: target.slice(0, 200) } : {}),
        ms: now() - started,
        // Round once so sub-millisecond phases add up across batch items.
        ...(method === "host.computer.uiTree" || Object.keys(treeTiming).length
          ? {
              treeTiming: Object.fromEntries(
                Object.entries(treeTiming).map(([key, ms]) => [key, Math.round(ms)]),
              ),
            }
          : {}),
        ...(method === "host.computer.uiTree" ? { displayRead: activeCall?.displayRead } : {}),
        ...("completed" in result ? { completed: result.completed } : {}),
        ...("effect" in result
          ? {
              effect:
                "selectedOnly" in result && result.selectedOnly ? "selected_only" : result.effect,
            }
          : {}),
      });
    return result as HostComputerResults[K];
  }
  /**
   * A caller that gave up has told the model so, and something else may have been done since:
   * the call must not start any more. One that is already running is left to end by itself.
   */
  function assertAwaited(p: object) {
    if ("until" in p && typeof p.until === "number" && now() >= p.until)
      throw notDelivered("timeout", "expired_before_start");
  }
  /** Per-app ordering for tree reads and actions; pid resolved first so the lock is precise. */
  async function onApp<T>(
    call: Call,
    p: { app: string; until?: number },
    action: () => Promise<T>,
  ): Promise<T> {
    const resolved = await resolveApp(ctx, call, p.app);
    return serial(
      resolved.pid,
      () => {
        call.signal.throwIfAborted();
        assertAwaited(p);
        return action();
      },
      call.signal,
    );
  }

  return {
    features: options.driver.features,
    /** Loads the driver if needed; undefined when it can run here. */
    driverUnavailable: () => options.driver.unavailableReason(),
    grants: {
      set: (grant: HostComputerParams["host.computer.grants.set"]) => {
        grants.set(grant);
        // Brain replaces a run's grant whenever it widens (an app or screenshot clicks allowed on
        // a card) and then revokes the old token. Everything keyed by the old grant went with it:
        // the screenshot the model was about to click on (stale_screenshot, then a second
        // screenshot turn) and the password-field scans the next keys step relies on. The
        // replacement belongs to the same run and person, so that state moves to it.
        const run = `${grant.botId}\u0000${grant.runId}`;
        const to = grantKeyOf(grant.token);
        const from = runGrantKeys.get(run);
        runGrantKeys.set(run, to);
        if (!from || from === to) return;
        ctx.frames.rekey(from, to);
        for (const facts of ctx.elements.values()) if (facts.grantKey === from) facts.grantKey = to;
        for (const scan of ctx.secureScans?.values() ?? [])
          if (scan.grantKey === from) scan.grantKey = to;
        for (const scan of ctx.secureKnown?.values() ?? [])
          if (scan.grantKey === from) scan.grantKey = to;
        superseded.add(from);
      },
      revokeAll: () => {
        ctx.elements.clear();
        ctx.earlier?.clear();
        ctx.secureScans?.clear();
        ctx.secureKnown?.clear();
        runGrantKeys.clear();
        superseded.clear();
        ended();
        return grants.revokeAll();
      },
      revoke(by: RevokeBy) {
        const key = "token" in by ? grantKeyOf(by.token) : undefined;
        // The old token of a replaced grant: its state already moved to the replacement, which
        // stays live, so the scans the run still uses must survive this revoke.
        if (key && superseded.delete(key)) {
          const count = grants.revoke(by);
          ctx.frames.dropGrant(key);
          return count;
        }
        ctx.secureScans?.clear();
        ctx.secureKnown?.clear();
        for (const [run, current] of [...runGrantKeys]) {
          if (current === key) ended({ runId: run.slice(run.indexOf("\u0000") + 1) });
          if (
            current === key ||
            ("runId" in by && run.endsWith(`\u0000${by.runId}`)) ||
            ("botId" in by && run.startsWith(`${by.botId}\u0000`))
          )
            runGrantKeys.delete(run);
        }
        if (!("token" in by)) ended(by);
        const count = grants.revoke(by);
        if (key) ctx.frames.dropGrant(key);
        return count;
      },
      /** Called after revoke: new calls cannot enter, and cancellation alone does not prove idle. */
      async drain(by: RevokeBy) {
        const calls = [...inFlight].filter((call) =>
          "token" in by
            ? call.key === grantKeyOf(by.token)
            : "runId" in by
              ? call.scope.runId === by.runId
              : call.scope.botId === by.botId,
        );
        await Promise.allSettled([...calls.map((call) => call.operation), ...closing]);
        await options.driver.drain?.();
        // A release that failed is tried again: the late call it waited for may be over by now.
        const failed = releasing;
        await failed?.catch(() => {
          if (releasing === failed) releasing = undefined;
          return release();
        });
        if ("runId" in by) ctx.activity.release(by.runId);
        if (!grants.size()) ctx.activity.clear();
      },
    },
    /**
     * Installed apps for the blocklist editor: not grant-scoped, read-only, bounded by
     * `limit` and the driver's per-call timeout; never asks for any permission.
     */
    async installedApps(
      p: HostComputerParams["host.computer.installedApps"],
      signal?: AbortSignal,
    ): Promise<HostComputerResults["host.computer.installedApps"]> {
      const limit = p.limit ?? 2000;
      try {
        const found = await options.driver.installedApps(limit, signal);
        const apps = found.apps.slice(0, limit).map((a) => {
          const category = categoryHint(a);
          return {
            id: a.id.slice(0, 512),
            name: (a.name || a.id).slice(0, 200),
            ...(a.iconPath?.startsWith("/") ? { iconPath: a.iconPath } : {}),
            ...(category ? { category } : {}),
          };
        });
        return { supported: true, apps, truncated: found.truncated || found.apps.length > limit };
      } catch (error) {
        const expected = failure(error);
        if (!expected) throw error;
        return {
          supported: false,
          reason:
            expected.code === "unsupported" && expected.detail === "osascript_unavailable"
              ? "helper_unavailable"
              : expected.code,
        };
      }
    },
    async resolveAppName(
      p: HostComputerParams["host.computer.resolveAppName"],
      signal?: AbortSignal,
    ): Promise<HostComputerResults["host.computer.resolveAppName"]> {
      const active = AbortSignal.any([
        lifetime.signal,
        AbortSignal.timeout(15_000),
        ...(signal ? [signal] : []),
      ]);
      await releasing;
      const job = resolveAppName(ctx, p.name, active);
      nameLookups.add(job);
      try {
        return { id: (await job) ?? null };
      } finally {
        nameLookups.delete(job);
      }
    },
    listApps: (p: HostComputerParams["host.computer.listApps"]) =>
      run("host.computer.listApps", p, undefined, async (call) => ({
        ok: true,
        apps: (await ctx.driver.listApps(call.signal))
          .slice(0, 500)
          .map((a) => describeApp(ctx, a)),
      })),
    frontmostApp: (p: HostComputerParams["host.computer.frontmostApp"]) =>
      run("host.computer.frontmostApp", p, undefined, async (call) => {
        const app = await ctx.driver.frontmostApp(call.signal);
        return { ok: true, app: app && describeApp(ctx, app) };
      }),
    screenshot: (p: HostComputerParams["host.computer.screenshot"]) =>
      run("host.computer.screenshot", p, undefined, (call) => screenshot(ctx, call, p)),
    bringToFront: (p: HostComputerParams["host.computer.bringToFront"], signal?: AbortSignal) =>
      run(
        "host.computer.bringToFront",
        p,
        signal,
        (call) => onApp(call, p, () => bringToFront(ctx, call, p, signal)),
        p.reason,
      ),
    uiTree: (p: HostComputerParams["host.computer.uiTree"]) =>
      run("host.computer.uiTree", p, undefined, (call) =>
        onApp(call, p, () => uiTree(ctx, call, p)),
      ),
    uiAction: (p: HostComputerParams["host.computer.uiAction"], signal?: AbortSignal) =>
      run(
        "host.computer.uiAction",
        p,
        signal,
        (call) =>
          onApp(call, p, () =>
            p.action === "batch"
              ? uiBatch(ctx, call, p, (error) =>
                  options.onInternalError?.("host.computer.uiAction", error),
                )
              : tracksField(
                  ctx,
                  call,
                  { kind: p.action, ...("elementId" in p ? { elementId: p.elementId } : {}) },
                  clearsRefusedText(ctx, call, p.action, uiAction(ctx, call, p)),
                ),
          ),
        p.action === "menu" ? `menu ${p.path.join(" › ")}` : p.action,
      ),
    pointer: (p: HostComputerParams["host.computer.pointer"], signal?: AbortSignal) =>
      run("host.computer.pointer", p, signal, (call) =>
        tracksField(
          ctx,
          call,
          { kind: p.kind },
          clearsRefusedText(ctx, call, p.kind, pointer(ctx, call, p)),
        ),
      ),
    keys: (p: HostComputerParams["host.computer.keys"], signal?: AbortSignal) =>
      run("host.computer.keys", p, signal, (call) => onApp(call, p, () => keys(ctx, call, p))),
    open: (p: HostComputerParams["host.computer.open"], signal?: AbortSignal) =>
      run("host.computer.open", p, signal, async (call) => {
        ctx.lastField = undefined;
        ctx.secureScans?.clear();
        ctx.secureKnown?.clear();
        const target = await checkedOpenTarget(ctx, call, p.target);
        const app = target.kind === "app" ? target.name : target.app;
        const exe =
          ctx.driver.platform === "win32" && app !== undefined
            ? await ctx.driver.launchPath?.(app, call.signal)
            : undefined;
        call.signal.throwIfAborted();
        await runLaunch(launchCommand(ctx.driver.platform, target, exe), call.signal);
        // The lists read before the launch cannot show the app or the windows it just created.
        forgetRunningApps(ctx);
        forgetWindows(ctx);
        // What it opened can be in a process of its own; the next look shows which.
        forgetProcess(ctx, call);
        // `open` returns once LaunchServices has the request; the model's next call is usually
        // ui_tree on that app, which needs it running with a window (otherwise app_not_running).
        if (app !== undefined)
          await waitUntilVisible(ctx, call, app, OPEN_WAIT_MS, (found, window, signal) =>
            // In the app's queue: a read replaces element ids another run may be holding.
            serial(
              found.pid,
              () => ctx.driver.readTree(window, { maxNodes: 1, maxDepth: 1 }, signal),
              signal,
            ),
          );
        let opened: Awaited<ReturnType<typeof resolveApp>> | undefined;
        if (app !== undefined) {
          try {
            opened = await resolveApp(ctx, call, app);
          } catch (error) {
            // LaunchServices accepting a launch does not guarantee a running app or window.
            if (!(error instanceof ComputerError) || error.code !== "app_not_running") throw error;
          }
        }
        return {
          ok: true,
          ...(opened
            ? { app: { id: opened.id, name: (opened.name || opened.id).slice(0, 200) } }
            : {}),
        };
      }),
    /**
     * Before a card or a pause: a list left open would lie over what the person is asked about.
     * Needs no grant, since it only takes back what the same run opened.
     */
    async closeLists(p: HostComputerParams["host.computer.closeLists"]) {
      await releasing;
      return { closed: await closeLists(p) };
    },
    userActivity: (p: HostComputerParams["host.computer.userActivity"]) =>
      run("host.computer.userActivity", p, undefined, async (call) => {
        if (p.windowCheck) return { ok: true, comparison: await checkWindow(call, p.windowCheck) };
        const state = await ctx.driver.session(call.signal);
        return {
          ok: true,
          idleSeconds: ctx.activity.observe(call.scope.runId, state.hidIdleSeconds),
          locked: state.locked,
        };
      }),
    /** Drops every grant (brain exited / host stopping) and releases helpers. */
    async dispose() {
      lifetime.abort();
      ended();
      grants.revokeAll();
      ctx.frames.clear();
      ctx.elements.clear();
      forgetWindows(ctx);
      forgetRunningApps(ctx);
      await release();
      ctx.appNames?.clear();
      ctx.activity.clear();
    },
  };
}

export type ComputerService = ReturnType<typeof createComputerService>;
