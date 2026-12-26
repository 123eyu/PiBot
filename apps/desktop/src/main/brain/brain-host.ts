/*
 * Owns the brain child process in the desktop main process: fork, channels and bootstrap, startup
 * watchdog, restart policy, retirement, and the host RPC surface the child talks to. The pieces
 * that do not need the lifecycle are next to this file: `host-services.ts` (browsers, storage,
 * capabilities), `login-item-runtime.ts`, `background-control.ts`, `host-options.ts`.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { rulesGuard, type UserBrowser } from "@pibot/browser/host";
import { inboxTotal } from "@pibot/client-core";
import { childNodeRuntime, unpackedPath } from "@pibot/execution";
import { matchesFileIdentity } from "@pibot/execution/file-identity";
import { createTranslator, resolveLanguage, toBuiltinLanguage, toIntlLocale } from "@pibot/i18n";
import { detectKnowledge, openKnowledgeNote } from "@pibot/plugins/host";
import {
  BackgroundBrainReplySchema,
  type BackgroundPreferences,
  BackgroundStateSchema,
  BrainStartupProgressSchema,
  createPeer,
  EventBuffer,
  type EventPayloads,
  Events,
  Methods,
  RemoteWakeControlSchema,
  RoutineControlSchema,
  RpcError,
  RpcErrorCodes,
  SettingsSchema,
  type UiNavigation,
  UiNavigationSchema,
} from "@pibot/protocol";
import { createPowerLease, type RoutineControl, routineOutbox } from "@pibot/routines/host";
import {
  app,
  dialog,
  MessageChannelMain,
  type MessagePortMain,
  powerMonitor,
  powerSaveBlocker,
  shell,
} from "electron";
import { resolveStallDetectEnabled } from "../../shared/stall-detect.ts";
import { browserExtensionPlatform } from "../browser-extension/platform/index.ts";
import { createUserBrowser } from "../browser-extension/user-browser.ts";
import { registerHostRpc } from "../host/host-rpc.ts";
import { trashKnowledgeNote } from "../host/knowledge-trash.ts";
import { trashOnLinux } from "../host/linux-trash.ts";
import { memoryOllamaApplication } from "../host/ollama-application.ts";
import { trashHostPath } from "../host/trash-path.ts";
import { createLinkBridge } from "../link-bridge/index.ts";
import type { OpenCard } from "../voice/voice-quiet.ts";
import { desktopRegistrationSkipReason } from "../window/login-item-scope.ts";
import { createBackgroundControl } from "./background-control.ts";
import { forkBrainProcess } from "./brain-process.ts";
import { createBrainWakeBridge } from "./brain-wake-bridge.ts";
import type { BrainHostOptions } from "./host-options.ts";
import { botNameOf, createHostServices, type MainPeer, toolbarEvents } from "./host-services.ts";
import { createLinkWakeMonitor } from "./link-wake-monitor.ts";
import { createLoginItemRuntime } from "./login-item-runtime.ts";
import {
  readCachedLoginShellPath,
  readLoginShellPath,
  writeCachedLoginShellPath,
} from "./login-shell-path.ts";
import { mainPort } from "./port.ts";
import { RestartPolicy } from "./restart-policy.ts";
import { retireBrain } from "./retire-brain.ts";
import { createStartupWatchdog } from "./startup-watchdog.ts";

export function startBrainHost(options: BrainHostOptions) {
  const terminalPath = readCachedLoginShellPath(options.dataDir, process.platform);
  // Once per app run: a brain restart bootstraps with the value already read.
  let terminalPathRefreshed = false;
  // A brain reads its first message as the bootstrap: only one that has it gets the update.
  let bootstrappedChild: Electron.UtilityProcess | undefined;
  const refreshTerminalPath = () => {
    if (terminalPathRefreshed) return;
    terminalPathRefreshed = true;
    const started = performance.now();
    void readLoginShellPath(process.platform, options.originalEnv)
      .then(async (path) => {
        const changed = path && JSON.stringify(path) !== JSON.stringify(terminalPath);
        options.logger.info(
          JSON.stringify({
            module: "environment",
            event: path ? "login_shell_path_read" : "login_shell_path_unavailable",
            entries: path?.length ?? 0,
            durationMs: Math.round(performance.now() - started),
          }),
        );
        if (!path || !changed) return;
        // Updated in place first: a brain that bootstraps later (restart) carries the new value.
        terminalPath.splice(0, terminalPath.length, ...path);
        // The current brain (maybe a restarted one); one not bootstrapped yet gets it there.
        if (child && child === bootstrappedChild)
          child.postMessage({ type: "terminal_path", path });
        await writeCachedLoginShellPath(options.dataDir, path);
      })
      // A failed cache write only costs the next start the cached value; this run already has it.
      .catch(() => undefined);
  };
  const remotePower = createPowerLease({
    blocker: powerSaveBlocker,
    changed: () => {},
    warn: () => options.logger.warn(JSON.stringify({ module: "remote", event: "power_failed" })),
  });
  const linkWake = createLinkWakeMonitor({
    monitor:
      powerMonitor &&
      typeof powerMonitor.on === "function" &&
      typeof powerMonitor.off === "function"
        ? powerMonitor
        : undefined,
    onWake: ({ reason }) => {
      if (stopped || replacing || !child || state !== "ready") return;
      options.logger.info(JSON.stringify({ module: "link-wake", event: "host_wake", reason }));
      try {
        child.postMessage(RemoteWakeControlSchema.parse({ type: "remote-wake", reason }));
      } catch {
        options.logger.warn(
          JSON.stringify({ module: "link-wake", event: "host_wake_delivery_failed", reason }),
        );
      }
    },
  });
  const systemLocale = options.systemLocale ?? app.getLocale();
  let language: "zh" | "en" = toBuiltinLanguage("system", systemLocale);
  let mainPeer: MainPeer | undefined;
  const requirePeer = () => {
    if (!mainPeer) throw new RpcError(RpcErrorCodes.closed, "brain_disconnected");
    return mainPeer;
  };
  const {
    storage,
    env,
    officeRender,
    levels,
    attachments,
    capabilities,
    connectorImports,
    logins,
    toolbars,
    browsers,
    frames,
  } = createHostServices(options, { requirePeer, locale: () => language });
  // The user's own browser lives as long as this process, across brain restarts. Created in
  // the background so startup never waits on it; until then nothing is routed to it.
  // Run the native-messaging bridge on the bundled console Node runtime (unpacked from app.asar)
  // rather than Pi Bot's GUI-subsystem Electron executable so binary stdio pipes work on Windows.
  const nativeHost = (() => {
    try {
      const entry = unpackedPath(join(options.outputDir, "browser-native-host.js"));
      if (existsSync(entry)) return { executable: childNodeRuntime().executable, entry, args: [] };
    } catch {
      // Unpackaged tests without a built helper fall back to Electron's executable.
    }
    return { executable: process.execPath };
  })();
  let userBrowser: Awaited<ReturnType<typeof createUserBrowser>> | undefined;
  const userBrowserReady = createUserBrowser({
    dataDir: options.dataDir,
    registrationSkipReason: desktopRegistrationSkipReason({
      dev: options.dev,
      env: options.originalEnv,
    }),
    ...nativeHost,
    logger: options.logger,
    fallback: (botId, runId, reason) => {
      if (!mainPeer) {
        options.logger.warn(
          JSON.stringify({ module: "browser-extension", event: "fallback_unsent", botId, runId }),
        );
        return;
      }
      // The notice is a side line in the chat; a failure must not fail the page step, but it is
      // logged so a missing line can be traced.
      mainPeer
        .call("browserExtension.fallback", { botId, runId, ...(reason ? { reason } : {}) })
        .catch((error: unknown) =>
          options.logger.warn(
            JSON.stringify({
              module: "browser-extension",
              event: "fallback_failed",
              botId,
              runId,
              reason: reason ?? null,
              code: error instanceof RpcError ? error.code : null,
              message: error instanceof RpcError ? error.message : "internal",
            }),
          ),
        );
    },
    takeover: (input) => {
      // The audit row is written by brain; without one connected it is lost, so say so.
      if (!mainPeer) {
        options.logger.warn(
          JSON.stringify({ module: "browser-extension", event: "takeover_unsent", on: input.on }),
        );
        return;
      }
      mainPeer.call("browserExtension.takeover", input).catch((error: unknown) =>
        options.logger.warn(
          JSON.stringify({
            module: "browser-extension",
            event: "takeover_record_failed",
            on: input.on,
            code: error instanceof RpcError ? error.code : null,
          }),
        ),
      );
    },
    changed: () => undefined,
  }).then(
    (value) => {
      userBrowser = value;
      return value;
    },
    () => {
      options.logger.warn(JSON.stringify({ module: "browser-extension", event: "start_failed" }));
      return undefined;
    },
  );
  const userBrowserPort: UserBrowser = {
    extension: (browser) => userBrowser?.extension(browser),
    defaultBrowser: async () => (await userBrowserReady)?.defaultBrowser?.(),
    browserId: () => userBrowser?.browserId?.(),
    connection: (browser) => userBrowser?.connection?.(browser),
    needsApproval: () => userBrowser?.needsApproval?.() ?? false,
    record: (input) =>
      mainPeer?.call("browserExtension.record", input).then(() => undefined) ?? Promise.resolve(),
    ensureConnected: (signal, browser) =>
      userBrowser?.ensureConnected?.(signal, browser) ?? Promise.resolve(false),
    reconnect: async (signal, options) =>
      (await (await userBrowserReady)?.reconnect?.(signal, options)) ?? false,
    supported: () => userBrowser?.supported() ?? false,
    navigation: async (rules, href, request) =>
      (await userBrowserReady)?.navigation(rules, href, request) ?? { kind: "site", url: href },
    fallback: (botId, runId, reason) => userBrowser?.fallback(botId, runId, reason),
    takeStop: (botId) => userBrowser?.takeStop?.(botId) ?? false,
    takenOver: (botId) => userBrowser?.takenOver?.(botId) ?? false,
    language: () => language,
    reveal: async (botId, signal) =>
      (await (await userBrowserReady)?.reveal?.(botId, signal)) ?? false,
    botName: (botId, signal) => botNameOf(requirePeer(), botId, signal),
    status: async () =>
      (await userBrowserReady)?.status() ?? {
        defaultBrowser: null,
        supported: false,
        extension: "unsupported",
      },
    register: async (enabled, request) => {
      await (await userBrowserReady)?.register(enabled, request);
    },
  };
  let policy = new RestartPolicy();
  let mainBusinessPort: MessagePortMain | undefined;
  let epoch = 0,
    launchCount = 0;
  let startedAt: string | null = null;
  let startedMono = 0;
  // When the bootstrap message went out (after descriptor publication), for timing.
  let bootstrappedMono = 0;
  const controls = routineOutbox(options.logger);
  const backgroundState = () =>
    BackgroundStateSchema.parse({
      state: state === "failed" ? state : stopped ? "stopped" : state,
      startedAt,
      uptimeMs: child ? Math.max(0, Math.floor(performance.now() - startedMono)) : 0,
      restartCount: Math.max(0, launchCount - 1),
      at: new Date().toISOString(),
    });
  function control(raw: RoutineControl) {
    if (stopped) return;
    const value = RoutineControlSchema.parse(raw);
    if (child && state === "ready" && !replacing) {
      child.postMessage(value);
      return;
    }
    controls.push(value);
  }
  const statuses = new EventBuffer(Events);
  let state: EventPayloads["brain.status"]["state"] = "starting";
  let activeRunCount = 0;
  let liveActivity: EventPayloads["runtime.liveActivity"] = { items: [] };
  let child: Electron.UtilityProcess | undefined;
  let host: ReturnType<typeof registerHostRpc> | undefined;
  let pendingPort: MessagePortMain | undefined;
  let hostPort: MessagePortMain | undefined;
  let linkBridge: ReturnType<typeof createLinkBridge> | undefined;
  let rendererReady = false;
  let delivered = false;
  let terminalStartupFailure = false;
  let stopped = false;
  let startupWatchdog: ReturnType<typeof createStartupWatchdog> | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let replacing = false;
  let retirement: Promise<void> | undefined;
  let navigationTarget: UiNavigation | undefined;
  let businessOff: (() => void) | undefined;
  const backgroundSleep = createBrainWakeBridge((request) => {
    if (!child || stopped || replacing || state !== "ready" || !options.business)
      throw new Error("brain_wake_unavailable");
    child.postMessage(request);
  });
  const backgroundControl = createBackgroundControl({
    available: () =>
      Boolean(child) && !stopped && !replacing && state === "ready" && Boolean(options.business),
    post: (message) => child?.postMessage(message),
  });
  const deliverNavigation = () => {
    if (
      !stopped &&
      (options.business || (rendererReady && delivered)) &&
      state === "ready" &&
      child &&
      navigationTarget
    ) {
      child.postMessage({ type: "navigate", target: navigationTarget });
      navigationTarget = undefined;
    }
  };

  const status = (next: typeof state, reason?: "database_newer_than_app") => {
    state = next;
    options.onActiveRuns?.(next === "ready" ? activeRunCount : 0);
    options.onLiveActivity?.(next === "ready" ? liveActivity : { items: [] });
    options.onStatus?.(next, reason);
    if (rendererReady && options.window && !options.window.isDestroyed()) {
      options.window.webContents.send("pibot:status", statuses.append("brain.status", { state }));
    }
  };
  const deliver = () => {
    if (rendererReady && pendingPort && state === "ready" && options.window) {
      options.window.webContents.postMessage("pibot:port", null, [pendingPort]);
      pendingPort = undefined;
      delivered = true;
      deliverNavigation();
    }
  };
  const login = createLoginItemRuntime({
    dev: options.dev,
    originalEnv: options.originalEnv,
    logger: options.logger,
    onLoginItem: options.onLoginItem,
    publish: (openAtLogin) => {
      if (state === "ready") child?.postMessage({ type: "login-item-state", openAtLogin });
    },
  });
  const loginItem = login.loginItem;
  let acpOff: (() => void) | undefined;
  let acpMainPort: MessagePortMain | undefined;
  const disposePorts = () => {
    activeRunCount = 0;
    options.onActiveRuns?.(0);
    liveActivity = { items: [] };
    options.onLiveActivity?.(liveActivity);
    acpOff?.();
    acpOff = undefined;
    acpMainPort?.close();
    acpMainPort = undefined;
    linkBridge?.dispose();
    linkBridge = undefined;
    backgroundSleep.disconnected();
    businessOff?.();
    businessOff = undefined;
    backgroundControl.fail(new Error("brain_disconnected"));
    mainPeer?.dispose();
    mainPeer = undefined;
    mainBusinessPort?.close();
    mainBusinessPort = undefined;
    remotePower.end();
    host?.dispose();
    host = undefined;
    frames.closeAll();
    browsers.closeAll();
    logins.clear();
    hostPort?.close();
    hostPort = undefined;
    pendingPort?.close();
    pendingPort = undefined;
    delivered = false;
  };

  function launch() {
    if (stopped || terminalStartupFailure || child || options.bootstrapSignal?.aborted) return;
    const business = new MessageChannelMain();
    const hostChannel = new MessageChannelMain();
    const mainBusiness = new MessageChannelMain();
    const linkChannel = new MessageChannelMain();
    const acpChannel = new MessageChannelMain();
    acpMainPort = acpChannel.port1;
    if (options.acp) {
      acpOff = options.acp.onMessage((message) => acpChannel.port1.postMessage(message));
      acpChannel.port1.on("message", (event) => options.acp?.post(event.data));
      acpChannel.port1.start();
    }
    linkBridge = createLinkBridge({
      port: linkChannel.port1,
      outputDir: options.outputDir,
      devUrl: options.dev ? options.originalEnv.ELECTRON_RENDERER_URL : undefined,
    });
    mainBusinessPort = mainBusiness.port1;
    mainPeer = createPeer(mainPort(mainBusiness.port1), {
      methods: Methods,
      events: toolbarEvents,
    });
    for (const event of ["settings.changed", "credentials.changed", "bots.changed"] as const)
      mainPeer.on(event, () => toolbars.notifyAll());
    const owner = ++epoch;
    mainPeer.on("inbox.changed", () => options.onInboxChanged?.());
    mainPeer.on("approval.resolved", ({ id }) => capabilities.closeApproval(id));
    mainPeer.on("runtime.activeRuns", ({ count, groupWork }) => {
      if (stopped || replacing || owner !== epoch || state === "failed") return;
      activeRunCount = count;
      options.routines?.groupWork(owner, groupWork === true);
      if (state === "ready") options.onActiveRuns?.(count);
    });
    mainPeer.on("runtime.liveActivity", (value) => {
      if (stopped || replacing || owner !== epoch || state === "failed") return;
      liveActivity = value;
      if (state === "ready") options.onLiveActivity?.(value);
    });
    pendingPort = business.port1;
    if (options.business) {
      const receive = (event: { data: unknown }) => options.business?.post(event.data);
      business.port1.on("message", receive);
      business.port1.start();
      const off = options.business.onMessage((message) => business.port1.postMessage(message));
      businessOff = () => {
        off();
        business.port1.off("message", receive);
      };
    }
    hostPort = hostChannel.port1;
    host = registerHostRpc(mainPort(hostChannel.port1), {
      storage,
      memoryOllama: memoryOllamaApplication({
        platform: process.platform,
        home: () => app.getPath("home"),
        localAppData: process.env.LOCALAPPDATA,
        programFiles: process.env.ProgramFiles,
        openPath: (path) => shell.openPath(path),
      }),
      memoryDreamActivity: () => {
        const idleSeconds = powerMonitor.getSystemIdleTime();
        return Number.isFinite(idleSeconds) && idleSeconds >= 0
          ? { idleSeconds, supply: options.routines?.powerSupply() ?? "unknown" }
          : null;
      },
      remoteKeepAwake: (enabled) =>
        remotePower.request(owner, {
          mode: enabled ? "always" : "never",
          reason: enabled ? "running" : "none",
          leaseId: "e427cab8-5774-4da2-86bb-3444a72c911e",
          leaseMs: 90_000,
        }).status,
      connectorImports,
      env,
      redactor: options.redactor,
      logger: options.logger,
      updateProxy: async (url) => {
        if (options.gui) await options.gui.call("gui.updates.proxy", { url });
        else await options.updateProxy?.(url);
      },
      openExternal: async (url, browser, signal) => {
        if (options.gui)
          await options.gui.call(
            "gui.openExternal",
            { url, ...(browser ? { browser } : {}) },
            { signal },
          );
        else if (browser) await browserExtensionPlatform().open(browser, url, signal);
        else await shell.openExternal(url);
      },
      levels: levels.levels,
      trashPath: (params, signal) =>
        trashHostPath(
          params,
          signal,
          app.getPath("home"),
          (path) => shell.trashItem(path),
          process.platform === "linux"
            ? (path) =>
                trashOnLinux(path, app.getPath("home"), options.originalEnv.XDG_DATA_HOME, signal)
            : undefined,
        ),
      setLoginItem: loginItem,
      onBusyChange: (busy) => watchdog.setBusy(busy),
      notificationLanguage: () => language,
      answerNotification: async (id, decision) => {
        if (stopped || replacing || owner !== epoch || state !== "ready")
          throw new RpcError(RpcErrorCodes.closed, "brain_disconnected");
        await requirePeer().call(
          "approvals.resolve",
          { id, decision, remember: false, surface: "notification" },
          {
            timeoutMs: 5000,
          },
        );
      },
      attachments,
      officeRender: officeRender.render,
      capabilities,
      browser: { browsers, guard: rulesGuard, frames, logins, userBrowser: userBrowserPort },
      computer: options.computer,
      computerGuard: options.computerGuard,
      // The scan reads Obsidian's own vault list and checks the two apps' install
      // locations; it never opens a vault or Notion's data.
      knowledge: {
        trashNote: (params, signal) =>
          trashKnowledgeNote(
            params,
            signal,
            (path) => shell.trashItem(path),
            process.platform === "linux"
              ? (path) =>
                  trashOnLinux(path, app.getPath("home"), options.originalEnv.XDG_DATA_HOME, signal)
              : undefined,
          ),
        detect: () =>
          detectKnowledge({
            platform: process.platform,
            home: app.getPath("home"),
            env: (name) => options.originalEnv[name],
          }),
        // The brain verified the note; this side proves the name still means exactly that
        // vault, asks the brain once more, then rebuilds and opens the URI. `shell.openExternal`
        // gets only that rebuilt string, so the http(s) check on general links stays untouched.
        openNote: (params, signal, confirm) =>
          openKnowledgeNote({
            platform: process.platform,
            home: app.getPath("home"),
            env: (name) => options.originalEnv[name],
            params,
            signal,
            matchesFileIdentity,
            confirm: () => confirm(params.requestId),
            openExternal: (url) => shell.openExternal(url),
            revealFile: async (path, revealSignal) => {
              // The knowledge host has just proved this exact file. Keep the side effect a
              // file reveal without a second lookup that could reclassify it as a folder.
              revealSignal.throwIfAborted();
              shell.showItemInFolder(path);
            },
            hasObsidianHandler: () => {
              try {
                return typeof app.getApplicationNameForProtocol === "function"
                  ? app.getApplicationNameForProtocol("obsidian://open").trim().length > 0
                  : true;
              } catch {
                return false;
              }
            },
          }),
      },
      routines: {
        keepAwake: async (params) => {
          if (!options.routines)
            throw new RpcError(RpcErrorCodes.unsupported, "routine_host_unavailable");
          return options.routines.keepAwake(owner, params);
        },
        updateTray: async (params) => {
          if (!options.routines)
            throw new RpcError(RpcErrorCodes.unsupported, "routine_host_unavailable");
          options.routines.updateTray(owner, params);
        },
        backgroundState: async () => backgroundState(),
      },
    });
    let forked: ReturnType<typeof forkBrainProcess>;
    try {
      forked = options.prelaunchedBrain?.take() ?? forkBrainProcess(options);
    } catch {
      disposePorts();
      business.port2.close();
      hostChannel.port2.close();
      mainBusiness.port2.close();
      linkChannel.port2.close();
      acpChannel.port2.close();
      options.logger.error("brain process launch failed");
      status("failed");
      return;
    }
    const processHandle = forked.child;
    child = processHandle;
    options.onChild?.(processHandle);
    launchCount++;
    startedAt = new Date().toISOString();
    startedMono = forked.at;
    bootstrappedMono = 0;
    remotePower.begin(owner);
    options.routines?.begin(owner);
    const watchdog = createStartupWatchdog(
      15_000,
      ({ afterPhase, idleMs }) => {
        if (child !== processHandle || stopped || replacing) return;
        options.logger.error(
          JSON.stringify({
            module: "startup",
            event: "brain_startup_timeout",
            launch: launchCount,
            afterPhase,
            idleMs,
            spawnToTimeoutMs: Math.round(performance.now() - startedMono),
          }),
        );
        processHandle.kill();
      },
      {
        // A utility process shows up in the app metrics under its own pid; cumulative CPU is the
        // child's work as seen from outside, so a starved event loop cannot hide it.
        cpuSeconds: () =>
          app.getAppMetrics().find((metric) => metric.pid === processHandle.pid)?.cpu
            .cumulativeCPUUsage,
        minCpuSeconds: 1,
        // 20 × 15 s: five minutes of measurable work before a still-unready child is treated as hung.
        maxExtensions: 20,
        extended: ({ afterPhase, idleMs, cpuSeconds, extension }) => {
          // The launch cycle and the GUI's attach wait extend on startup progress; measurable work
          // is progress for them too, or they give up while this watchdog still waits.
          options.onStartupProgress?.(afterPhase);
          options.logger.warn(
            JSON.stringify({
              module: "startup",
              event: "brain_startup_slow",
              launch: launchCount,
              afterPhase,
              idleMs,
              cpuSeconds: Math.round(cpuSeconds * 10) / 10,
              extension,
            }),
          );
        },
      },
    );
    startupWatchdog = watchdog;
    processHandle.on("message", (message: unknown) => {
      if (child !== processHandle || stopped) return;
      if (backgroundSleep.receive(message)) return;
      const progress = BrainStartupProgressSchema.safeParse(message);
      if (progress.success) {
        watchdog.progress(progress.data.phase);
        options.onStartupProgress?.(progress.data.phase);
        return;
      }
      if (
        message &&
        typeof message === "object" &&
        "type" in message &&
        message.type === "startup-failed" &&
        "reason" in message &&
        message.reason === "database_newer_than_app"
      ) {
        terminalStartupFailure = true;
        watchdog.stop();
        status("failed", "database_newer_than_app");
        if (options.window)
          dialog.showErrorBox(app.getName(), createTranslator(language)("startup.newerData"));
        return;
      }
      const reply = BackgroundBrainReplySchema.safeParse(message);
      if (reply.success) {
        backgroundControl.settle(reply.data);
        return;
      }
      if (message && typeof message === "object" && "type" in message && message.type === "ready") {
        watchdog.stop();
        const now = performance.now();
        options.logger.info(
          JSON.stringify({
            module: "startup",
            event: "brain_ready",
            launch: launchCount,
            spawnToReadyMs: Math.round(now - startedMono),
            spawnToBootstrapMs: bootstrappedMono
              ? Math.round(bootstrappedMono - startedMono)
              : null,
            // Owner process uptime: includes app ready, bundle hashing and owner setup.
            sinceProcessMs: Math.round(now),
          }),
        );
        status("ready");
        controls.flush((value) => processHandle.postMessage(value));
        // Replay history first; the current snapshot must remain the final authority.
        options.routines?.ready();
        login.apply();
        deliver();
        deliverNavigation();
        options.onReady?.();
      }
      if (
        message &&
        typeof message === "object" &&
        "type" in message &&
        message.type === "settings" &&
        "settings" in message
      ) {
        const settings = SettingsSchema.safeParse(message.settings);
        if (settings.success) {
          language = toBuiltinLanguage(
            resolveLanguage(settings.data.language, systemLocale),
            systemLocale,
          );
          options.onSettings(settings.data);
        }
      }
    });
    processHandle.on("error", () => {
      if (child !== processHandle) return;
      remotePower.end();
      options.routines?.end();
      options.logger.error("brain fatal process error");
      status("failed");
      try {
        processHandle.kill();
      } catch {
        // Keep the current writer owned; only a confirmed exit can authorize replacement.
        options.logger.error("brain fatal stop unavailable");
      }
    });
    processHandle.on("exit", (code) => {
      options.computer?.revokeAll();
      options.computerGuard?.reset();
      if (child !== processHandle) return;
      options.onAcpRetired?.();
      child = undefined;
      startedAt = null;
      remotePower.end();
      options.routines?.end();
      watchdog.stop();
      disposePorts();
      if (stopped || replacing || terminalStartupFailure) return;
      options.logger.warn(`brain exited code=${code}`);
      if (policy.recordExit(Date.now()) === "failed") {
        status("failed");
        options.logger.error("brain restart limit reached");
        return;
      }
      status("restarting");
      restartTimer = setTimeout(launch, 250);
    });
    let transferred = false;
    const bootstrap = () => {
      bootstrappedMono = performance.now();
      const stallDetect = resolveStallDetectEnabled(options.dev, options.originalEnv);
      processHandle.postMessage(
        {
          dataDir: options.dataDir,
          dataDirDisplayPath: options.dataDirDisplayPath,
          resourcesDir: options.resourcesDir,
          version: app.getVersion(),
          platform: process.platform,
          dev: options.dev,
          stallDetect,
          independent: options.business !== undefined,
          ...(terminalPath.length ? { terminalPath } : {}),
        },
        [
          business.port2,
          hostChannel.port2,
          mainBusiness.port2,
          linkChannel.port2,
          acpChannel.port2,
        ],
      );
      transferred = true;
      bootstrappedChild = processHandle;
      refreshTerminalPath();
    };
    if (!options.beforeBootstrap) bootstrap();
    else {
      let starting = false;
      const start = () => {
        if (starting || processHandle.pid === undefined) return;
        starting = true;
        // The child is idle until it gets the bootstrap; the owner's descriptor publication before
        // it (Windows ACL checks) may take longer than one idle window on a busy machine, and a
        // timeout here killed and respawned the brain forever (Windows VM, 2026-11-11). Paused
        // while the owner works; the launch cycle's own stall ceiling still bounds this wait.
        watchdog.setBusy(true);
        void options
          .beforeBootstrap?.(processHandle.pid)
          .then(() => {
            if (child !== processHandle || stopped || replacing || options.bootstrapSignal?.aborted)
              return;
            watchdog.progress("owner_bootstrap");
            bootstrap();
          })
          .catch(() => {
            if (!options.bootstrapSignal?.aborted)
              options.logger.error("Brain owner descriptor publication failed");
            try {
              processHandle.kill();
            } catch {
              options.logger.error("Unbootstrapped child exit unconfirmed");
            }
          });
      };
      processHandle.once("spawn", start);
      start();
      processHandle.once("exit", () => {
        processHandle.off("spawn", start);
        if (transferred) return;
        business.port2.close();
        hostChannel.port2.close();
        mainBusiness.port2.close();
        linkChannel.port2.close();
        acpChannel.port2.close();
      });
    }
  }

  function replace(next: "starting" | "restarting") {
    if (stopped || replacing || terminalStartupFailure) return;
    clearTimeout(restartTimer);
    const previous = child;
    if (!previous) {
      policy = new RestartPolicy();
      status(next);
      launch();
      return;
    }
    replacing = true;
    remotePower.end();
    options.routines?.end();
    startupWatchdog?.stop();
    status(next);
    retirement = retireBrain(previous, options.logger);
    void retirement
      .then(() => {
        replacing = false;
        retirement = undefined;
        if (!stopped) {
          policy = new RestartPolicy();
          launch();
        }
      })
      .catch(() => {
        stopped = true;
        // Keep the actual child owned, but permit an explicit stop to retry retirement.
        retirement = undefined;
        options.logger.error("brain exit unconfirmed, restart blocked");
        status("failed");
      });
  }
  try {
    launch();
  } catch {
    // Preserve a usable stop handle even if setup fails after utility creation. No exit
    // handler may restart a child while its owning factory is rolling back.
    stopped = true;
    linkWake.dispose();
    clearTimeout(restartTimer);
    startupWatchdog?.stop();
    options.logger.error("Brain host initialization failed; stop handle retained");
    status("failed");
  }
  return {
    backgroundSleep,
    /** Kernel access for the screencast port, takeover and recording (T7 / T10). */
    browsers,
    desktopClient: (connected: boolean) => backgroundControl.request("client", connected),
    preferences: (preferences?: BackgroundPreferences) =>
      backgroundControl.request("preferences", undefined, preferences),
    control,
    backgroundState,
    requestRestart() {
      if (stopped || replacing || terminalStartupFailure)
        throw new RpcError(
          stopped || terminalStartupFailure ? RpcErrorCodes.closed : RpcErrorCodes.busy,
          "brain_restart_unavailable",
        );
      options.logger.info("audit background.restart requested");
      return () => replace("restarting");
    },
    ...(typeof __PIBOT_DEV_BUILD__ !== "undefined" && __PIBOT_DEV_BUILD__
      ? {
          devControl(control: import("@pibot/protocol").RoutineDevControl) {
            if (
              !options.dev ||
              !options.routineTesting ||
              stopped ||
              replacing ||
              state !== "ready"
            )
              throw new Error("routine_dev_unavailable");
            child?.postMessage(control);
          },
        }
      : {}),
    async pauseAll(until: string) {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      await mainPeer.call("routines.pauseAll", { until });
    },
    async resumeAll() {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      await mainPeer.call("routines.resumeAll", undefined);
    },
    async abortRun(runId: string) {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      await mainPeer.call("chat.abort", { runId });
    },
    stageProviderImport(intent: import("@pibot/protocol").ProviderImportIntent) {
      return requirePeer().call("providerImport.stage", intent, { timeoutMs: 8_000 });
    },
    resolveProviderImport(decision: import("@pibot/protocol").ProviderImportDecision) {
      return requirePeer().call("providerImport.resolve", decision, { timeoutMs: 22_000 });
    },
    async diagnostics(signal: AbortSignal) {
      return requirePeer().call("diagnostics.snapshot", undefined, { signal, timeoutMs: 5000 });
    },
    async inboxCount(signal: AbortSignal) {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      return inboxTotal(await mainPeer.call("inbox.counts", undefined, { signal }));
    },
    async resolveApproval(id: string, decision: "allow" | "deny", computerApps?: string[]) {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      if (computerApps && decision === "allow") {
        await mainPeer.call("computer.grant.resolve", {
          approvalId: id,
          decision,
          apps: computerApps,
          duration: "task",
          foregroundAsk: true,
          allowCoordinates: false,
        });
        return;
      }
      await mainPeer.call("approvals.resolve", {
        id,
        decision,
        remember: false,
        surface: "island",
      });
    },
    async resolveDraft(approvalId: string, action: "send" | "discard", reviewedDigest?: string) {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      await mainPeer.call("drafts.resolve", {
        approvalId,
        action,
        ...(action === "send" && reviewedDigest ? { reviewedDigest } : {}),
      });
    },
    async resolveHandoff(id: string, action: "continue" | "decline") {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      await mainPeer.call("computer.handoff.resolve", { id, action });
    },
    async openComputerSettings(pane: "accessibility" | "screen" | "automation") {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      await mainPeer.call("computer.openSystemSettings", { pane });
    },
    /** Cards that wait for the person, for the one notice after a conversation. */
    async openCards(signal: AbortSignal): Promise<OpenCard[]> {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      const items = await mainPeer.call("inbox.list", { limit: 200 }, { signal });
      return items.flatMap((item): OpenCard[] => {
        const at = Date.parse(item.cursor.split("|")[0] ?? "");
        if (item.kind === "approval" || item.kind === "routine_approval") {
          const { id, routineRunId } = item.approval;
          return [{ at, approvalId: id, routineRunId: routineRunId ?? undefined }];
        }
        if (item.kind === "computer_handoff") return [{ at, handoffBotId: item.notice.botId }];
        return item.kind === "user_question" ? [{ at }] : [];
      });
    },
    async trayInbox(signal: AbortSignal) {
      if (state !== "ready" || stopped || replacing || !mainPeer)
        throw new Error("brain_unavailable");
      const [counts, items] = await Promise.all([
        mainPeer.call("inbox.counts", undefined, { signal }),
        mainPeer.call("inbox.list", { limit: 8 }, { signal }),
      ]);
      const bots = items.length
        ? await mainPeer.call("bots.list", undefined, { signal }).catch(() => [])
        : [];
      const botsById = new Map(bots.map((bot) => [bot.id, bot]));
      const t = createTranslator(language);
      const locale = toIntlLocale(language);
      const formatClock = (iso: string) => {
        const ms = Date.parse(iso);
        if (!Number.isFinite(ms)) return undefined;
        return new Intl.DateTimeFormat(locale, {
          hour: "numeric",
          minute: "2-digit",
          hour12: false,
        }).format(new Date(ms));
      };
      const formatAge = (iso: string) => {
        const ms = Date.parse(iso);
        if (!Number.isFinite(ms)) return undefined;
        const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
        if (minutes < 1) return t("tray.justNow");
        if (minutes < 60) return t("tray.minutesAgo", { count: minutes });
        if (minutes < 1440) return t("tray.hoursAgo", { count: Math.floor(minutes / 60) });
        return t("tray.daysAgo", { count: Math.floor(minutes / 1440) });
      };
      return {
        count: inboxTotal(counts),
        items: items.map((item, index) => {
          const botId =
            item.origin?.botId ??
            (item.kind === "approval" || item.kind === "routine_approval"
              ? item.approval.botId
              : null);
          const bot = botId ? botsById.get(botId) : undefined;
          const avatar = bot
            ? {
                shape: bot.avatarShape,
                color: bot.avatarColor,
                eyes: bot.avatarEyes,
                image: bot.avatarImage ?? null,
              }
            : undefined;
          const label =
            item.kind === "approval" || item.kind === "routine_approval"
              ? options.redactor.redact(
                  item.approval.localized?.[language]?.title ?? item.approval.title,
                )
              : item.kind === "personal_todo"
                ? options.redactor.redact(item.todo.title)
                : item.kind === "computer_handoff"
                  ? options.redactor.redact(
                      t("computerHandoff.titleBot", {
                        name: item.origin?.botName ?? bot?.name ?? t("app.name"),
                        app: item.notice.app.name,
                      }),
                    )
                  : item.kind === "user_question"
                    ? options.redactor.redact(item.pause.question.prompt)
                    : item.kind === "connector_auth"
                      ? options.redactor.redact(item.name)
                      : item.kind === "routine_proposal"
                        ? options.redactor.redact(
                            item.proposal.payload.draft.name ??
                              t("globalNotice.pendingItem", { index: index + 1 }),
                          )
                        : item.kind === "routine_trigger_error" ||
                            item.kind === "routine_check_error"
                          ? options.redactor.redact(item.routine.name)
                          : item.kind === "routine_missed"
                            ? options.redactor.redact(
                                item.origin?.botName
                                  ? `${item.origin.botName} · ${t("routines.missed")}`
                                  : t("routines.missed"),
                              )
                            : t("globalNotice.pendingItem", { index: index + 1 });
          const originLabel = item.origin?.groupName
            ? options.redactor.redact(item.origin.groupName)
            : item.origin?.conversationKind === "dm" ||
                ((item.kind === "approval" || item.kind === "routine_approval") &&
                  item.conversationKind === "dm")
              ? t("tray.originDirect")
              : item.origin?.botName
                ? options.redactor.redact(item.origin.botName)
                : undefined;
          const cursorTime = item.cursor.split("|")[0] ?? "";
          let timeLabel: string | undefined;
          if (item.kind === "approval" || item.kind === "routine_approval") {
            const clock = formatClock(item.approval.expiresAt);
            if (clock) timeLabel = t("tray.waitSince", { time: clock });
          }
          if (!timeLabel) timeLabel = formatAge(cursorTime);
          const subtitle = [originLabel, timeLabel].filter(Boolean).join(" · ") || undefined;
          return {
            cursor: item.cursor,
            label,
            ...(subtitle ? { subtitle } : {}),
            ...(avatar ? { avatar } : {}),
          };
        }),
      };
    },
    loginItem,
    navigate(target: UiNavigation) {
      if (stopped) return;
      // Keep only the latest click while a renderer/brain port is being replaced.
      navigationTarget = UiNavigationSchema.parse(target);
      deliverNavigation();
    },
    markCloseHint() {
      if (state === "ready") child?.postMessage({ type: "close-hint-shown" });
    },
    rendererReady() {
      if (stopped) return;
      rendererReady = true;
      status(state);
      deliver();
    },
    rendererReloading() {
      if (options.business) return;
      rendererReady = false;
      if (stopped || replacing || terminalStartupFailure) return;
      // A transferred port dies with the old document. A development reload gets fresh channels.
      if (delivered && child) replace("starting");
    },
    async stop() {
      // Flush the actual latest focus before stop, including a child still initializing.
      const activity = options.routines?.activity();
      if (activity && child) {
        try {
          child.postMessage(activity);
        } catch {
          options.logger.warn("last UI activity flush unavailable");
        }
      }
      stopped = true;
      linkWake.dispose();
      // Close the extension server alongside the brain's retirement.
      const browserClosed = userBrowserReady.then((value) => value?.close()).catch(() => undefined);
      if (!options.storage) storage.dispose();
      remotePower.end();
      options.routines?.end();
      if (!options.retainRoutineHost) await options.routines?.stop();
      controls.clear();
      navigationTarget = undefined;
      if (!options.capabilities) capabilities.dispose();
      clearTimeout(restartTimer);
      startupWatchdog?.stop();
      const previous = child;
      if (previous) {
        await (retirement ?? retireBrain(previous, options.logger));
      }
      await Promise.all([attachments.dispose(), officeRender.dispose()]);
      await login.settled();
      disposePorts();
      levels.dispose();
      frames.dispose();
      browsers.dispose();
      toolbars.dispose();
      await connectorImports.dispose();
      logins.clear();
      await browserClosed;
    },
  };
}
