import { type ChildProcess, execFile } from "node:child_process";
import {
  bringAskKey,
  type ComputerGuardAction,
  ComputerGuardActionSchema,
  type ComputerGuardEntry,
  type HostComputerGuardParams,
  type HostComputerGuardResults,
  RpcError,
  RpcErrorCodes,
} from "@pibot/computer-use-contract/full";
import { createTranslator, type Language } from "@pibot/i18n";
import type { Logger } from "@pibot/observability";

import { createOverlayPresenter } from "./overlay.ts";
import type { AgentOverlayWindow, GuardRenderState, GuardWindow, OverlayTarget } from "./types.ts";

// Avatar colours that have a theme token (`--avatar-<name>` in packages/ui tokens.css).
const AVATAR_COLORS = new Set([
  "amber",
  "blue",
  "brown",
  "gray",
  "green",
  "ink",
  "orange",
  "pink",
  "teal",
  "violet",
]);

type Method = keyof HostComputerGuardParams;
export type ComputerGuard = ReturnType<typeof createComputerGuard>;

const MAX_QUEUED_ACTIONS = 50;
const AUTOMATION_TIMEOUT_MS = 120_000;
const ESCAPE_SHORTCUT = "Escape";
// One harmless Apple Event ("get name") to an already running app, so macOS attributes the
// Automation consent to Pi Bot while the user is at the screen. Not running → skipped:
// sending the event would launch the app. The app ID is an argv value, never script text.
const AUTOMATION_SCRIPT =
  "function run(argv){var app=Application(argv[0]);if(!app.running())return 'not_running';app.name();return 'ok';}";

function shortcutFor(platform: NodeJS.Platform, key = ".") {
  return platform === "darwin"
    ? { accelerator: `Control+Alt+Command+${key}`, label: `⌃⌥⌘${key}` }
    : { accelerator: `Control+Alt+Shift+${key}`, label: `Ctrl+Alt+Shift+${key}` };
}

/**
 * Background-process side of the run protections: the indicator presentation, the
 * global stop shortcuts (registered only while some run holds a grant), the action queue brain
 * long-polls, Automation consent warm-up and the mirrored user blocklist. Brain decides; this
 * only shows and reports. `reset()` runs when the brain that drove it exits; `dispose()` when
 * the process stops.
 */
export function createComputerGuard(options: {
  logger: Logger;
  outputDir: string;
  globalShortcut: {
    register(accelerator: string, callback: () => void): boolean;
    unregister(accelerator: string): void;
  };
  createWindow(options: {
    outputDir: string;
    title: string;
    onAction(raw: unknown): void;
  }): GuardWindow;
  platform?: NodeJS.Platform;
  /**
   * A click-through window over the operated app's window for the glow, cursor and avatar.
   * Undefined (or returning undefined) keeps every row in the island.
   */
  createOverlay?(): AgentOverlayWindow | undefined;
  reducedMotion?(): boolean;
  /** The indicator appeared or went away (other top-of-screen UI steps aside while it shows). */
  visibilityChanged?(visible: boolean): void;
  /** The user's live-capture switch changed, or the brain that vouched for it is gone (off). */
  liveCaptureChanged?(enabled: boolean): void;
}) {
  const platform = options.platform ?? process.platform;
  let shortcut = shortcutFor(platform);
  let stopKey: string | undefined;
  let entries: ComputerGuardEntry[] = [];
  let language: Language = "zh";
  let shortcutRegistered = false;
  let escapeRegistered = false;
  // Esc is only taken while a Bot holds the mouse and keyboard (foreground). Background runs leave
  // the person working in their own apps, so Esc must stay theirs.
  let escapeWanted = false;
  // The Bot's own key actions release it, or a Bot pressing Esc in a dialog would stop itself:
  // macOS delivers synthetic key events to global hotkeys too.
  let escapeSuspended = 0;
  let escapeAvailable = true;
  let blocked = new Set<string>(["*"]);
  const actions: ComputerGuardAction[] = [];
  const waiters = new Set<() => void>();
  const children = new Set<ChildProcess>();
  let window: GuardWindow | undefined;
  let visible = false;
  const setVisible = (next: boolean) => {
    if (next === visible) return;
    visible = next;
    options.visibilityChanged?.(next);
  };

  const push = (action: ComputerGuardAction) => {
    if (actions.length >= MAX_QUEUED_ACTIONS) actions.shift();
    actions.push(action);
    for (const wake of [...waiters]) wake();
  };
  const accept = (raw: unknown) => {
    const parsed = ComputerGuardActionSchema.safeParse(raw);
    if (!parsed.success) return;
    const action = parsed.data;
    // Only act on what is on screen now; a stale click from a closed row is dropped.
    const known =
      action.kind === "stopAll" ||
      (action.kind === "foreground"
        ? entries.some((entry) => entry.confirm?.requestId === action.requestId)
        : entries.some(
            (entry) =>
              entry.botId === action.botId && (!action.runId || entry.runId === action.runId),
          ));
    if (known) push(action);
  };
  const overlays = createOverlayPresenter({
    ...(options.createOverlay ? { createOverlay: options.createOverlay } : {}),
    ...(options.reducedMotion ? { reducedMotion: options.reducedMotion } : {}),
  });
  const syncEscape = () => {
    const want = escapeWanted && escapeSuspended === 0;
    if (want === escapeRegistered) return;
    if (want) {
      try {
        escapeRegistered = options.globalShortcut.register(ESCAPE_SHORTCUT, () =>
          push({ kind: "stopAll" }),
        );
      } catch {
        escapeRegistered = false;
      }
      escapeAvailable = escapeRegistered;
      if (!escapeRegistered) options.logger.warn("computer escape stop shortcut unavailable");
    } else {
      try {
        options.globalShortcut.unregister(ESCAPE_SHORTCUT);
      } catch {
        // Best-effort cleanup during teardown or when the OS already released the accelerator.
      }
      escapeRegistered = false;
    }
  };
  const registerStop = (accelerator: string, callback: () => void) => {
    try {
      return options.globalShortcut.register(accelerator, callback);
    } catch {
      return false;
    }
  };
  const releaseStop = (accelerator: string) => {
    try {
      options.globalShortcut.unregister(accelerator);
    } catch {
      // The OS can release the accelerator while its session is shutting down.
    }
  };
  const testStopKey = (key: string) => {
    const { accelerator } = shortcutFor(platform, key);
    if (shortcutRegistered && shortcut.accelerator === accelerator) return true;
    if (!registerStop(accelerator, () => {})) return false;
    releaseStop(accelerator);
    return true;
  };
  const stopAll = () => push({ kind: "stopAll" });
  const registerShortcut = (hasEntries: boolean, hasRunning: boolean) => {
    if (!hasEntries && shortcutRegistered) {
      releaseStop(shortcut.accelerator);
      shortcutRegistered = false;
    }
    const wanted = shortcutFor(platform, stopKey);
    if (hasEntries && (!shortcutRegistered || shortcut.accelerator !== wanted.accelerator)) {
      const fallback = shortcutFor(platform);
      const next = registerStop(wanted.accelerator, stopAll)
        ? wanted
        : !shortcutRegistered &&
            wanted.accelerator !== fallback.accelerator &&
            registerStop(fallback.accelerator, stopAll)
          ? fallback
          : undefined;
      if (next) {
        if (shortcutRegistered) releaseStop(shortcut.accelerator);
        shortcut = next;
        shortcutRegistered = true;
      } else {
        options.logger.warn("computer stop shortcut unavailable");
      }
    }
    escapeWanted = hasRunning;
    syncEscape();
  };

  const render = (): GuardRenderState => {
    const t = createTranslator(language);
    return {
      labels: {
        pause: t("computerGuard.pause"),
        resume: t("computerGuard.resume"),
        stop: t("computerGuard.stop"),
        allow: t("computerGuard.allow"),
        skip: t("computerGuard.skip"),
        escHint: t("computerGuard.escHint"),
        backgroundHint: t("computerGuard.backgroundHint"),
        hint: t("computerGuard.stopHint", { key: shortcut.label }),
        pausedFor: t("computerGuard.pausedFor"),
        viewLog: t("liveIsland.viewLog"),
        openChat: t("liveIsland.openChat"),
        stopShortcut: shortcut.label,
      },
      rows: entries.map((entry) => {
        const app = entry.apps[0]?.trim() ?? "";
        const step = entry.step?.trim() ?? "";
        const vars = { bot: entry.botName, app, step, count: entry.stepCount ?? 0 };
        const line =
          entry.mode === "done"
            ? t(
                `computerGuard.${entry.stopped ? "stopped" : "done"}${app ? "" : "Generic"}${vars.count === 1 ? ".one" : ""}`,
                vars,
              )
            : entry.mode === "paused"
              ? t(
                  entry.pausedBy === "activity"
                    ? "computerGuard.pausedActivity"
                    : entry.pausedBy === "locked"
                      ? "computerGuard.pausedLocked"
                      : entry.pausedBy === "voice"
                        ? "computerGuard.pausedVoice"
                        : // Nothing of the computer was taken over: only the task waits.
                          app
                          ? "computerGuard.pausedUser"
                          : "computerGuard.pausedAsked",
                  vars,
                )
              : entry.unread
                ? t("computerGuard.unread", vars)
                : entry.mode === "waiting"
                  ? step
                    ? t("computerGuard.waiting", vars)
                    : app
                      ? t("computerGuard.waitingNoStep", vars)
                      : t("computerGuard.operatingGeneric", vars)
                  : app && step
                    ? t("computerGuard.operatingStep", vars)
                    : app
                      ? t("computerGuard.operating", vars)
                      : step
                        ? t("computerGuard.operatingGenericStep", vars)
                        : t("computerGuard.operatingGeneric", vars);
        // Also while it waits or is paused: that is when the person decides whether to stop.
        const text =
          entry.plan && entry.mode !== "done"
            ? `${line} · ${entry.plan.step}/${entry.plan.of}`
            : line;
        const color =
          entry.botColor && AVATAR_COLORS.has(entry.botColor) ? entry.botColor : undefined;
        const avatar = entry.avatar ?? {
          shape: "blob",
          color: color ?? "violet",
          eyes: "marks",
          image: null,
        };
        const confirmApp = entry.confirm?.windowApp ?? entry.confirm?.appName ?? app;
        return {
          botId: entry.botId,
          runId: entry.runId,
          botName: entry.botName,
          avatar,
          ...(color ? { color } : {}),
          mode: entry.mode,
          ...(entry.stopped ? { stopped: true as const } : {}),
          text,
          resumeLabel: t("computerGuard.resume", { bot: entry.botName }),
          ...(entry.pausedAt ? { pausedAt: entry.pausedAt } : {}),
          ...(entry.target ? { target: entry.target } : {}),
          canPause: entry.mode !== "paused" && entry.mode !== "done" && !entry.unread,
          canResume:
            entry.pausedBy === "user" ||
            entry.pausedBy === "voice" ||
            (entry.unread === true && entry.mode !== "done"),
          showEscHint: entry.mode === "foreground" && escapeWanted && escapeAvailable,
          showBackgroundHint: entry.mode === "background",
          confirm: entry.confirm
            ? {
                requestId: entry.confirm.requestId,
                ...(entry.confirm.expiresAt ? { expiresAt: entry.confirm.expiresAt } : {}),
                ...(entry.confirm.visibilityReason && entry.confirm.windowApp
                  ? {
                      text: t(bringAskKey(entry.confirm.visibilityReason, platform), {
                        app: entry.confirm.windowApp,
                      }),
                      allowLabel: t("computerUse.foreground.bringAllow"),
                    }
                  : {
                      text: t("computerGuard.confirm", { bot: entry.botName }),
                      detail: confirmApp
                        ? t("computerGuard.confirmDetail", {
                            app: confirmApp,
                            action: entry.confirm.action,
                          })
                        : t("computerGuard.confirmDetailGeneric", {
                            action: entry.confirm.action,
                          }),
                      ...(entry.confirm.canSkipFutureAsk && confirmApp
                        ? { skipAppLabel: t("computerGuard.confirmSkipApp", { app: confirmApp }) }
                        : {}),
                    }),
              }
            : null,
        };
      }),
    };
  };

  function update(params: HostComputerGuardParams["host.computerGuard.update"]) {
    language = params.language;
    stopKey = params.stopKey;
    entries = params.entries;
    const activeEntries = entries.filter((entry) => entry.mode !== "done");
    registerShortcut(
      activeEntries.length > 0,
      activeEntries.some((entry) => entry.mode === "foreground"),
    );
    paint();
    return null;
  }

  /**
   * Live Island is the single control center for all active computer-use rows; the operated
   * window receives only the glow, cursor and avatar, and takes no click for them.
   */
  function paint() {
    if (!entries.length) {
      overlays.present([], [], overlayLabels(), undefined);
      window?.hide();
      setVisible(false);
      return;
    }
    const state = render();
    overlays.present(entries, state.rows, overlayLabels(), undefined);
    window ??= options.createWindow({
      outputDir: options.outputDir,
      title: createTranslator(language)("computerGuard.title"),
      onAction: accept,
    });
    window.show(state);
    setVisible(entries.some((entry) => entry.mode !== "done"));
  }

  function overlayLabels() {
    const t = createTranslator(language);
    return {
      label: t("computerGuard.overlayLabel", { bot: "{bot}" }),
      takeOver: t("computerGuard.takeOver"),
      resume: t("computerGuard.resume"),
      stop: t("computerGuard.stop"),
      allow: t("computerGuard.allow"),
      skip: t("computerGuard.skip"),
      escHint: t("computerGuard.escHint"),
    };
  }

  function nextActions(
    waitMs: number,
  ): Promise<HostComputerGuardResults["host.computerGuard.actions"]> {
    if (actions.length || waitMs === 0) return Promise.resolve({ actions: actions.splice(0) });
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        waiters.delete(wake);
        resolve({ actions: actions.splice(0) });
      };
      const timer = setTimeout(wake, waitMs);
      waiters.add(wake);
    });
  }

  function prepareAutomation(
    params: HostComputerGuardParams["host.computerGuard.prepareAutomation"],
  ) {
    if (platform !== "darwin") return { supported: false, triggered: 0 };
    // Sequential: each consent dialog blocks its event until the user answers.
    void params.apps.reduce(
      (previous, appId) =>
        previous.then(
          () =>
            new Promise<void>((resolve) => {
              const child = execFile(
                "/usr/bin/osascript",
                ["-l", "JavaScript", "-e", AUTOMATION_SCRIPT, appId],
                { timeout: AUTOMATION_TIMEOUT_MS, windowsHide: true },
                (error) => {
                  children.delete(child);
                  // A refusal or timeout only means the consent is still missing; the driver
                  // reports permission_missing when it matters.
                  // Only the kind of failure: osascript's stderr may name the app's windows.
                  if (error)
                    options.logger.warn(
                      `computer automation warm-up incomplete (${error.killed ? "timeout" : `exit ${String(error.code ?? "?")}`})`,
                    );
                  resolve();
                },
              );
              children.add(child);
            }),
        ),
      Promise.resolve(),
    );
    return { supported: true, triggered: params.apps.length };
  }

  async function handle<K extends Method>(
    method: K,
    params: HostComputerGuardParams[K],
  ): Promise<HostComputerGuardResults[K]> {
    const p = params as never;
    const table: { [M in Method]: () => Promise<HostComputerGuardResults[M]> } = {
      "host.computerGuard.update": async () => update(p),
      "host.computerGuard.testStopKey": async () =>
        testStopKey((params as HostComputerGuardParams["host.computerGuard.testStopKey"]).key),
      "host.computerGuard.actions": () =>
        nextActions((params as HostComputerGuardParams["host.computerGuard.actions"]).waitMs),
      "host.computerGuard.prepareAutomation": async () => prepareAutomation(p),
      "host.computerGuard.blocklist": async () => {
        blocked = new Set(
          (params as HostComputerGuardParams["host.computerGuard.blocklist"]).appIds.map((id) =>
            id.toLowerCase(),
          ),
        );
        return null;
      },
      "host.computerGuard.liveCapture": async () => {
        options.liveCaptureChanged?.(
          (params as HostComputerGuardParams["host.computerGuard.liveCapture"]).enabled,
        );
        return null;
      },
    };
    if (!table[method]) throw new RpcError(RpcErrorCodes.unsupported, "computer_guard_method");
    return table[method]() as Promise<HostComputerGuardResults[K]>;
  }

  /** The brain that drove the indicator is gone: hide it and let pending polls return. */
  function reset() {
    blocked = new Set(["*"]);
    options.liveCaptureChanged?.(false);
    entries = [];
    actions.length = 0;
    registerShortcut(false, false);
    overlays.present([], [], overlayLabels(), undefined);
    window?.hide();
    setVisible(false);
    for (const wake of [...waiters]) wake();
  }

  return {
    handle,
    reset,
    /**
     * A run is about to act in this window at this point: move its overlay there. Returns how long
     * the cursor still travels.
     */
    acted(runId: string, target: OverlayTarget) {
      overlays.acted(runId, target);
      const entry = entries.find((item) => item.runId === runId && item.mode !== "done");
      if (!entry) return 0;
      paint();
      return overlays.travels(runId, entry.botId);
    },
    /** The tray menu's stop: every Bot loses the computer, its task goes on without it. */
    stopAll() {
      if (entries.some((entry) => entry.mode !== "done"))
        push({ kind: "stopAll", computerOnly: true });
    },
    /** Whether at least one Bot is currently operating the computer. */
    isActive() {
      return entries.some((entry) => entry.mode !== "done");
    },
    /** Screenshots never contain the on-window overlay. */
    withOverlayHidden<T>(fn: () => Promise<T>): Promise<T> {
      return overlays.withHidden(fn);
    },
    /** Runs one of the Bot's own key actions with the Esc stop released, then restores it. */
    async withEscapeReleased<T>(fn: () => Promise<T>): Promise<T> {
      escapeSuspended++;
      syncEscape();
      try {
        return await fn();
      } finally {
        escapeSuspended--;
        syncEscape();
      }
    },
    /** User-editable blocklist mirror for the driver's app check. */
    blocked: (app: { id: string; name: string }) =>
      blocked.has("*") || blocked.has(app.id.toLowerCase()),
    /**
     * Only apps the user put on the list. "*" means the brain has not synced the list yet, which
     * must keep automation closed but must not hide apps from the user's own "open with" choice.
     */
    listed: (app: { id: string; name: string }) => blocked.has(app.id.toLowerCase()),
    dispose() {
      reset();
      for (const child of children) child.kill();
      children.clear();
      overlays.dispose();
      window?.destroy();
      window = undefined;
    },
  };
}
