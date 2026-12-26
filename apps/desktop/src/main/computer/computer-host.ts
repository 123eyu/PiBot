// Inject trusted desktop host facts into computer-use drivers.
import { spawn } from "node:child_process";
import {
  type ComputerActedTarget,
  type ComputerDriver,
  type ComputerService,
  createComputerService,
  createCuaLoader,
  createPlatformDriver,
  isSupportedPlatform,
  type ScreenAccess,
  type SessionState,
  scrubDriverText,
  waylandSession,
} from "@pibot/computer";
import { windowsProgramFiles } from "@pibot/execution";
import type { Logger } from "@pibot/observability";
import {
  type ComputerStatus,
  type HostComputerParams,
  type HostComputerResults,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import { app, desktopCapturer, powerMonitor, shell, systemPreferences } from "electron";
import { createOfficeHost } from "../host/office-host.ts";
import { createAccessibilityNotes } from "./accessibility-notes.ts";
import { electronDisplays, nativeImageCodec } from "./computer-host-media.ts";
import { createMacAutomation } from "./mac-automation.ts";
import { createMacCuaRuntime } from "./mac-cua-runtime.ts";
import { createMacPermissionProbe } from "./mac-permission-probe.ts";
import { resetMacComputerPermissions } from "./mac-tcc-reset.ts";
import { createNativeInputGuardHost } from "./native-input-guard-host.ts";
import { inputGuardModule } from "./native-input-guard-module.ts";
import { ownAppId } from "./own-app.ts";
import { createWindowsAppListHost } from "./win-app-list-host.ts";

type Method = keyof HostComputerParams;
export type ComputerHost = ReturnType<typeof createComputerHost>;

const SETTINGS_PANES = {
  accessibility: "Privacy_Accessibility",
  screenRecording: "Privacy_ScreenCapture",
  automation: "Privacy_Automation",
  inputMonitoring: "Privacy_ListenEvent",
} as const;
const WINDOWS_SETTINGS_URIS = {
  accessibility: ["ms-settings:privacy"],
  screenRecording: ["ms-settings:privacy-graphicscaptureprogrammatic", "ms-settings:privacy"],
  automation: ["ms-settings:privacy"],
  inputMonitoring: ["ms-settings:privacy"],
} as const;

function launchLinuxSettings(commands: readonly [string, readonly string[]][]): Promise<boolean> {
  const tryAt = (index: number): Promise<boolean> => {
    const entry = commands[index];
    if (!entry) return Promise.resolve(false);
    const [file, args] = entry;
    return new Promise((resolve) => {
      const child = spawn(file, [...args], { detached: true, stdio: "ignore" });
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      child.once("error", () => done(false));
      child.once("spawn", () => {
        child.unref();
        done(true);
      });
    }).then((ok) => (ok ? true : tryAt(index + 1)));
  };
  return tryAt(0);
}

/** Why the mac owner sealed itself; EmbeddedDriverError keeps its text in inner.reason. */
function ownerFailure(code: string, error: unknown): string {
  const reason = (error as { inner?: { reason?: unknown } } | undefined)?.inner?.reason;
  const text = typeof reason === "string" ? reason : error instanceof Error ? error.message : "";
  return JSON.stringify({
    module: "computer",
    event: "cua_owner_failed",
    code,
    error: error instanceof Error ? error.name : typeof error,
    detail: scrubDriverText(text, 200),
  });
}

/**
 * The operating-the-computer service of the background process: mac owner, Windows /
 * Linux desktop main process. macOS checks permissions after app readiness; the daemon
 * starts lazily only when both required grants exist. Computer grants are dropped when the brain that registered them exits (`revokeAll`) and the
 * driver's resident helpers are released with the last grant. Owner: whoever created it calls
 * dispose() when the process stops.
 */
export function createComputerHost(options: {
  logger: Logger;
  platform?: NodeJS.Platform;
  /** Built main output directory (used on Windows to fork the off-thread app-list worker). */
  outputDir?: string;
  /** Pi Bot's data directory, for the note of apps to put back after a crash (macOS). */
  dataDir?: string;
  /** User-editable blocklist. */
  blocked?(app: { id: string; name: string }): boolean;
  /** The same list without the closed-until-synced default, for the user's own Office choice. */
  officeBlocked?(app: { id: string; name: string }): boolean;
  /** Temporarily hides the live-island computer-use bar while capturing a screenshot. */
  withHiddenOverlay?<T>(fn: () => Promise<T>): Promise<T>;
  /** Where a run is about to act, for the overlay on the operated window. */
  acted?(runId: string, target: ComputerActedTarget): number | undefined;
  /** Takes our own windows out of the window list while `fn` acts at `points`. */
  withOverlayHidden?<T>(fn: () => Promise<T>, points: { x: number; y: number }[]): Promise<T>;
  /** Releases the Esc stop shortcut while the Bot's own keys are sent (see computer guard). */
  withEscapeReleased?<T>(fn: () => Promise<T>): Promise<T>;
}) {
  const platform = options.platform ?? process.platform;
  let locked = false;
  const onLock = () => {
    locked = true;
  };
  const onUnlock = () => {
    locked = false;
  };
  // Lock events exist on macOS and Windows; Linux reports "unlocked".
  powerMonitor.on("lock-screen", onLock);
  powerMonitor.on("unlock-screen", onUnlock);
  const session = async (): Promise<SessionState> => ({
    hidIdleSeconds: powerMonitor.getSystemIdleTime(),
    locked,
  });

  // The TCC preflight behind Settings · Computer's Screen Recording row (CGPreflight…).
  const screenAccess = (): ScreenAccess => {
    if (platform !== "darwin") return "granted";
    const granted = macOwner?.permissions?.screenRecording;
    return granted === undefined ? "unknown" : granted ? "granted" : "denied";
  };

  // Set before either permission primitives or the driver load native code.
  process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED = "false";
  process.env.CUA_TELEMETRY_ENABLED = "false";
  process.env.CUA_DRIVER_RS_UPDATE_CHECK = "false";
  // Same-process SDK defense only: the macOS daemon's safe environment drops this variable.
  process.env.CUA_DRIVER_DISABLE_RUN_SCRIPT = "1";
  // An unpackaged run goes by Electron's generic id, which other apps in development share.
  const ownId = app.isPackaged ? ownAppId(platform, process.execPath)?.toLowerCase() : undefined;
  if (app.isPackaged && !ownId)
    options.logger.warn(JSON.stringify({ module: "computer", event: "own_app_id_unavailable" }));
  const isOwnApp = (target: { id: string }) => !!ownId && target.id.toLowerCase() === ownId;
  let service: ComputerService | undefined;
  let platformDriver: ComputerDriver | undefined;
  const automation =
    platform === "darwin"
      ? createMacAutomation({
          onError: (error) =>
            options.logger.warn(
              JSON.stringify({
                module: "computer",
                event: "automation_probe_failed",
                error: error instanceof Error ? error.name : "unknown",
              }),
            ),
        })
      : undefined;
  const liveProbe =
    platform === "darwin"
      ? createMacPermissionProbe({
          onError: (error) =>
            options.logger.warn(
              JSON.stringify({
                module: "computer",
                event: "permission_probe_failed",
                error: error instanceof Error ? error.name : "unknown",
              }),
            ),
        })
      : undefined;
  const macOwner =
    platform === "darwin"
      ? createMacCuaRuntime({
          invalidate: () => {
            service?.grants.revokeAll();
          },
          async release() {
            await service?.dispose();
            service = undefined;
            platformDriver = undefined;
          },
          failed: (code, error) => options.logger.warn(ownerFailure(code, error)),
          program: (program) =>
            options.logger.info(
              JSON.stringify({ module: "computer", event: "cua_program_started", ...program }),
            ),
        })
      : undefined;
  const winAppList =
    platform === "win32" && options.outputDir
      ? createWindowsAppListHost({
          outputDir: options.outputDir,
          logger: options.logger,
        })
      : undefined;
  // Windows and Linux use the same module (hooks + SendInput, XInput2 + XTEST); Linux only in an
  // X11 session, where computer use exists at all.
  const inputGuardPath =
    platform === "darwin" ||
    platform === "win32" ||
    (platform === "linux" && !waylandSession(process.env))
      ? inputGuardModule(process.env)
      : undefined;
  const inputGuard =
    inputGuardPath && options.outputDir
      ? createNativeInputGuardHost({
          outputDir: options.outputDir,
          modulePath: inputGuardPath,
          logger: options.logger,
          // The overlay is a normal-level window stacked right above the operated window and as
          // large as it. While a step borrows the foreground, the engine requires the target to
          // be the front window and the window under each injected point to be the target's; the
          // overlay failed both, so every borrowed click and drag on macOS was refused as
          // point_not_on_app_window (r2 bench: all drags, 8 and 12 attempts). Concealed, it has
          // alpha 0, which both checks skip.
          ...(options.withOverlayHidden ? { duringBorrow: options.withOverlayHidden } : {}),
        })
      : undefined;
  const accessibilityNotes =
    platform === "darwin" && options.dataDir
      ? createAccessibilityNotes(options.dataDir)
      : undefined;
  let reported = false;
  let polling: Promise<void> | undefined;
  const permissionTimer = macOwner
    ? setInterval(() => {
        if (polling) return;
        polling = macOwner
          .refresh()
          .catch(() => {
            if (!reported)
              options.logger.warn(
                JSON.stringify({ module: "computer", event: "cua_owner_unavailable" }),
              );
            reported = true;
          })
          .finally(() => {
            polling = undefined;
          });
      }, 2_000)
    : undefined;
  permissionTimer?.unref();
  const get = (): ComputerService => {
    if (service) return service;
    if (!isSupportedPlatform(platform))
      throw new RpcError(RpcErrorCodes.unsupported, "computer_unsupported");
    // Cua's CLI crate has PostHog telemetry and an update check; the SDK build has neither
    //, and these switches keep it that way if a later build links them.
    process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED = "false";
    process.env.CUA_TELEMETRY_ENABLED = "false";
    process.env.CUA_DRIVER_RS_UPDATE_CHECK = "false";
    process.env.CUA_DRIVER_DISABLE_RUN_SCRIPT = "1";
    const driver = createPlatformDriver({
      platform,
      load: createCuaLoader().load,
      session,
      connect: macOwner?.connect,
      ...(platform === "win32" ? { windowsProgramFiles: windowsProgramFiles(process.env) } : {}),
      ...(winAppList ? { windowsAppList: winAppList } : {}),
      ...(inputGuard ? { inputGuard } : {}),
      ...(accessibilityNotes ? { accessibilityNotes } : {}),
      ...(platform === "linux" ? { wayland: waylandSession(process.env) } : {}),
    });
    platformDriver = driver;
    service = createComputerService({
      driver,
      codec: nativeImageCodec,
      displays:
        options.withHiddenOverlay && platform === "darwin"
          ? { ...electronDisplays, unobstructed: options.withHiddenOverlay }
          : electronDisplays,
      screenAccess,
      blocked: (target) => isOwnApp(target) || (options.blocked?.(target) ?? true),
      ...(options.acted ? { acted: options.acted } : {}),
      onCleanupError: () =>
        options.logger.warn(JSON.stringify({ module: "computer", event: "driver_release_failed" })),
      // detail / diagnostic say which driver error a failure was (the owner's opaque
      // screenshot driver_error, app_not_running); both are scrubbed of window text.
      audit: (e) =>
        options.logger.info(
          `audit ${e.method} botId=${e.botId} runId=${e.runId}${e.app ? ` app=${JSON.stringify(e.app)}` : ""}${e.target ? ` target=${JSON.stringify(e.target)}` : ""} ok=${e.ok}${e.code ? ` code=${e.code}` : ""}${e.detail ? ` detail=${JSON.stringify(e.detail)}` : ""}${e.diagnostic ? ` driver=${JSON.stringify(e.diagnostic)}` : ""} ms=${e.ms}${e.treeTiming ? ` treeMs=${JSON.stringify(e.treeTiming)}` : ""}${e.displayRead ? ` displayRead=${JSON.stringify(e.displayRead)}` : ""}${e.completed !== undefined ? ` completed=${e.completed}` : ""}${e.effect ? ` effect=${e.effect}` : ""}`,
        ),
      onInternalError: (method, error) =>
        options.logger.error(
          `${method} driver failure ${error instanceof Error ? `${error.name}: ${scrubDriverText(error.message, 160)}` : typeof error}`,
        ),
    });
    return service;
  };

  // A note still there means the last Pi Bot never got to put those apps back: its driver does
  // so when it is made, which otherwise waits for the next computer task.
  if (accessibilityNotes?.left()) get();

  const office = createOfficeHost({
    platform,
    driver: () => {
      get();
      if (!platformDriver) throw new RpcError(RpcErrorCodes.unsupported, "computer_unsupported");
      return platformDriver;
    },
    logger: options.logger,
    blocked: (target) => isOwnApp(target) || !!(options.officeBlocked ?? options.blocked)?.(target),
  });

  async function status(unavailable = false): Promise<ComputerStatus> {
    if (!isSupportedPlatform(platform))
      throw new RpcError(RpcErrorCodes.unsupported, "computer_unsupported");
    // Electron's answers can stay "granted" after the user turns a permission off (owner
    // 2026-11-13); the live probe can only lower them, never grant what the API denies.
    const live = liveProbe ? await liveProbe() : undefined;
    const accessibilityOn = !!macOwner?.permissions?.accessibility && live?.accessibility !== false;
    const screenOn = !!macOwner?.permissions?.screenRecording && live?.screenRecording !== false;
    const reason = unavailable
      ? "driver_missing"
      : macOwner && (!macOwner.permissions?.required || !accessibilityOn || !screenOn)
        ? "permission_missing"
        : await get().driverUnavailable();
    const mac = platform === "darwin";
    // The module's own permission answer: on macOS it is the Input Monitoring row (optional, and
    // irrelevant without a usable module); elsewhere it shows the module loaded and may hook input.
    // Asking does not start the listener.
    const engineAnswer = inputGuard ? await inputGuard.inputMonitoring(false) : undefined;
    const inputMonitoring = mac ? engineAnswer : undefined;
    const driver = get().features;
    // List the protocol's feature fields one by one instead of spreading the driver: the driver
    // also carries internal flags (secureTree), and the wire schema is strict, so a spread
    // would fail result validation on every platform.
    const features: ComputerStatus["features"] = {
      backgroundClick: driver.backgroundClick,
      backgroundDrag: driver.backgroundDrag,
      backgroundKeys: driver.backgroundKeys,
      displayScreenshot: true,
    };
    return {
      platform,
      available: reason === undefined,
      ...(reason === undefined ? {} : { unavailableReason: reason }),
      permissions: {
        accessibility: mac
          ? accessibilityOn
            ? "granted"
            : "denied"
          : platform === "linux"
            ? "unknown"
            : "not_needed",
        screenRecording: mac
          ? macOwner?.permissions === undefined
            ? "unknown"
            : screenOn
              ? "granted"
              : "denied"
          : "not_needed",
        // Maintainers 2026-11-13: welcome and settings check System Events / Finder consent too.
        automation: automation ? await automation.status() : "not_needed",
        inputMonitoring:
          inputMonitoring === undefined
            ? "not_needed"
            : inputMonitoring
              ? "granted"
              : "not_determined",
      },
      // macOS: the engine listens only with Input Monitoring and posts events only with
      // Accessibility; without either it refuses to start and the driver keeps its own path.
      // Windows and X11: the engine when its module answers; Wayland has no module, so always
      // the fallback.
      ...(mac
        ? inputGuard
          ? { inputPath: inputMonitoring && accessibilityOn ? "engine" : "fallback" }
          : {}
        : platform === "win32" || platform === "linux"
          ? { inputPath: engineAnswer ? "engine" : "fallback" }
          : {}),
      // Only the macOS driver takes screenshots from it (known once the module answered above).
      ...(mac && inputGuard?.captureSupported() ? { liveCaptureSupported: true } : {}),
      features,
    };
  }

  const openSettingsPane = async (kind: keyof typeof SETTINGS_PANES) => {
    if (platform === "win32") {
      for (const uri of WINDOWS_SETTINGS_URIS[kind]) {
        try {
          await shell.openExternal(uri);
          return;
        } catch {
          // Older Windows builds may lack a specific sub-pane URI; fall through to Privacy root.
        }
      }
      throw new RpcError(RpcErrorCodes.unsupported, "no_system_permissions");
    }
    if (platform === "linux") {
      const desktop = (process.env.XDG_CURRENT_DESKTOP ?? "").toLowerCase();
      const candidates: [string, readonly string[]][] = desktop.includes("kde")
        ? [
            ["systemsettings", []],
            ["gnome-control-center", ["privacy"]],
            ["xfce4-settings-manager", []],
          ]
        : [
            ["gnome-control-center", ["privacy"]],
            ["systemsettings", []],
            ["xfce4-settings-manager", []],
          ];
      if (await launchLinuxSettings(candidates)) return;
      throw new RpcError(RpcErrorCodes.unsupported, "no_system_permissions");
    }
    if (platform !== "darwin")
      throw new RpcError(RpcErrorCodes.unsupported, "no_system_permissions");
    // macOS lists an app under Accessibility / Screen Recording only after it has asked once,
    // so the user would otherwise have to find and add Pi Bot.app by hand. Asking happens only
    // on this explicit click; the background poll never prompts.
    // Automation is granted in the consent dialog; the pane only helps after a denial.
    if (kind === "automation" && automation && (await automation.request()) === "granted") return;
    try {
      if (kind === "inputMonitoring") await inputGuard?.inputMonitoring(true);
      if (kind === "accessibility" && !systemPreferences.isTrustedAccessibilityClient(false))
        systemPreferences.isTrustedAccessibilityClient(true);
      if (
        kind === "screenRecording" &&
        systemPreferences.getMediaAccessStatus("screen") !== "granted"
      )
        await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 0, height: 0 },
        });
    } catch (error) {
      // Registration is a convenience; the settings pane still opens.
      options.logger.warn(
        JSON.stringify({
          module: "computer",
          event: "permission_register_failed",
          kind,
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
    await shell.openExternal(
      `x-apple.systempreferences:com.apple.preference.security?${SETTINGS_PANES[kind]}`,
    );
  };

  async function dispatch<K extends Method>(
    method: K,
    params: HostComputerParams[K],
    signal?: AbortSignal,
  ): Promise<HostComputerResults[K]> {
    // Nothing was opened without a service, and a card must not start one.
    if (method === "host.computer.closeLists" && !service)
      return { closed: false } as HostComputerResults[K];
    const s = get();
    const p = params as never;
    const table: { [M in Method]: () => Promise<HostComputerResults[M]> } = {
      "host.computer.status": status,
      "host.computer.openSystemSettings": async () => {
        const kind = (params as HostComputerParams["host.computer.openSystemSettings"]).pane;
        await openSettingsPane(kind);
        return null;
      },
      "host.computer.resetPermissions": async () => {
        if (platform !== "darwin")
          return {
            ok: false,
            reset: [],
            settingsOpened: false,
            needsRestart: false,
            errorCode: "unsupported_platform" as const,
          };
        const { pane } = params as HostComputerParams["host.computer.resetPermissions"];
        const result = await resetMacComputerPermissions({
          pane,
          openPane: (target) => openSettingsPane(target),
          logger: options.logger,
          signal,
        });
        if (result.reset.length > 0 && macOwner) {
          // Refresh cached TCC state immediately so the settings UI reflects the reset.
          void macOwner.refresh().catch((error: unknown) =>
            // The status poll catches up on its own; this only makes the settings view current sooner.
            options.logger.warn(
              JSON.stringify({
                module: "computer",
                event: "permissions_reset_refresh_failed",
                error: error instanceof Error ? error.name : "unknown",
              }),
            ),
          );
        }
        return result;
      },
      "host.computer.installedApps": () => s.installedApps(p, signal),
      "host.computer.resolveAppName": () => s.resolveAppName(p, signal),
      "host.computer.grants.set": async () => {
        s.grants.set(p);
        return null;
      },
      "host.computer.grants.revoke": async () => {
        const revoked = s.grants.revoke(p);
        await s.grants.drain(p);
        return { revoked };
      },
      "host.computer.closeLists": () => s.closeLists(p),
      "host.computer.listApps": () => s.listApps(p),
      "host.computer.frontmostApp": () => s.frontmostApp(p),
      // Elsewhere a window's picture can fall back to its area of the screen, overlay included.
      "host.computer.screenshot": () =>
        options.withHiddenOverlay && platform !== "darwin"
          ? options.withHiddenOverlay(() => s.screenshot(p))
          : s.screenshot(p),
      "host.computer.bringToFront": () => s.bringToFront(p, signal),
      "host.computer.uiTree": () => s.uiTree(p),
      "host.computer.uiAction": () => s.uiAction(p, signal),
      "host.computer.pointer": () => s.pointer(p, signal),
      "host.computer.keys": () =>
        options.withEscapeReleased
          ? options.withEscapeReleased(() => s.keys(p, signal))
          : s.keys(p, signal),
      "host.computer.open": () => s.open(p, signal),
      "host.computer.userActivity": () => s.userActivity(p),
    };
    return table[method]() as Promise<HostComputerResults[K]>;
  }

  async function handle<K extends Method>(
    method: K,
    params: HostComputerParams[K],
    signal?: AbortSignal,
  ): Promise<HostComputerResults[K]> {
    signal?.throwIfAborted();
    if (method === "host.computer.installedApps" && !isSupportedPlatform(platform))
      return { supported: false, reason: "unsupported_platform" } as HostComputerResults[K];
    if (!macOwner) return dispatch(method, params, signal);
    const metadata =
      method === "host.computer.status" ||
      method === "host.computer.openSystemSettings" ||
      method === "host.computer.resetPermissions" ||
      method === "host.computer.grants.set" ||
      method === "host.computer.grants.revoke" ||
      method === "host.computer.closeLists";
    try {
      return await macOwner.run(
        () => {
          signal?.throwIfAborted();
          return dispatch(method, params, signal);
        },
        () =>
          (method === "host.computer.resolveAppName"
            ? { id: null }
            : method === "host.computer.installedApps"
              ? { supported: false, reason: "permission_missing" }
              : {
                  ok: false,
                  code: "permission_missing",
                  detail: "macos_permissions_required",
                }) as HostComputerResults[K],
        !metadata,
      );
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith("cua_owner_")) throw error;
      if (method === "host.computer.status") return (await status(true)) as HostComputerResults[K];
      if (
        method === "host.computer.openSystemSettings" ||
        method === "host.computer.resetPermissions"
      )
        return dispatch(method, params, signal);
      throw new RpcError(RpcErrorCodes.internal, "cua_owner_unavailable");
    }
  }
  return {
    handle,
    officeApps: office.apps,
    officeOpen: office.open,
    /** The user's live-capture switch, mirrored by the brain; off until it says otherwise. */
    setLiveCapture(enabled: boolean) {
      inputGuard?.setLiveCapture(enabled);
    },
    /** The brain that registered grants is gone: nothing may act on them any more. */
    revokeAll() {
      const revoked = service?.grants.revokeAll() ?? 0;
      if (revoked) options.logger.info(`computer grants revoked count=${revoked}`);
    },
    async dispose() {
      office.dispose();
      powerMonitor.off("lock-screen", onLock);
      powerMonitor.off("unlock-screen", onUnlock);
      if (permissionTimer) clearInterval(permissionTimer);
      if (macOwner) await macOwner.stop();
      else await service?.dispose();
      await winAppList?.dispose();
      await inputGuard?.dispose();
      service = undefined;
    },
  };
}
