import { RpcError, RpcErrorCodes } from "@pibot/protocol";
import {
  type ControlledPhone,
  hideBlockedApp,
  type PhoneAction,
  type PhoneActResult,
  type PhoneActStatus,
  type PhoneCallOptions,
  type PhoneControlDriver,
  PhoneControlError,
  type PhoneControlStopReason,
  type PhoneRunResult,
  type PhoneScreen,
  type PhoneScreenWire,
} from "@pibot/remote-contract";
import type { RemoteConnections } from "../../sessions/connections.ts";

const PREFIX = "paired_app:";
const SCREEN_TIMEOUT_MS = 20_000;
const ACT_TIMEOUT_MS = 25_000;
const STOP_TIMEOUT_MS = 2_500;
const RUN_MAX_TIMEOUT_MS = 90_000;
/** A phone used this recently may still show its banner; dispose tells it the work is over. */
const ACTIVE_MS = 2 * 60_000;

const IOS_UNSUPPORTED_DETAIL =
  "iPhone cannot be operated through the Pi Bot phone app; an installed phone connection tool on the computer can operate the iPhone screen. / iPhone 不支持经 Pi Bot 手机 App 操作，电脑上装有手机连接工具时，可以通过电脑操作 iPhone。";
const OFFLINE_DETAIL =
  "This phone is offline or Pi Bot is not running on it. Ask the user to open Pi Bot on the phone. / 这台手机不在线，或 Pi Bot 未在手机上运行。请让用户打开手机上的 Pi Bot。";
const APP_UNSUPPORTED_DETAIL =
  "This phone build does not support phone control. Update Pi Bot on the Android phone (sideload build). / 这台手机的当前版本不支持 Bot 操作手机，请更新安卓手机上的 Pi Bot。";
const SWITCH_OFF_DETAIL =
  "The phone's local switch for Accessibility actions is off. Ask the user to turn it on in Pi Bot on the phone (Devices → Phone data). / 手机本地的「让 Bot 操作这台手机」开关未打开，请用户在手机 Pi Bot 的 设备 › 手机数据 里开启。";
const ACCESSIBILITY_OFF_DETAIL =
  "Pi Bot's Accessibility service is not enabled on this Android phone. Ask the user to enable it in Android Accessibility settings. / 这台安卓手机还没有在系统无障碍设置里开启 Pi Bot，请用户先在安卓无障碍设置里开启。";
const UNCERTAIN_DETAIL =
  "The phone may or may not have done this step (the answer was lost, late or too large). Read the screen with phone_screen before doing anything else; do not repeat the step blindly. / 手机可能已经执行、也可能没有执行这一步（回复丢失、超时或过大）。请先用 phone_screen 看屏幕，不要盲目重复。";
/** Codes the phone answers before it touches anything: the step certainly did not happen. */
const NOT_STARTED = new Set([
  "phone_category_off",
  "capability_off",
  "phone_accessibility_off",
  "phone_permission_denied",
  "unsupported_platform",
  "phone_method",
  "phone_params",
  "phone_busy",
  "phone_locked",
  "phone_stopped",
  "phone_touched",
]);
const SCREENSHOT_CONSENT_NOTE =
  "(screenshot unavailable: screen capture consent was not granted on the phone; showing accessibility tree only / 未附截图：手机端未开启截屏授权，仅返回无障碍元素树)";

const NOTES = {
  offline: "Offline: ask the user to open Pi Bot on the phone",
  build_unsupported: "This phone's Pi Bot version cannot be operated",
  switch_off: "Ask the user to turn on “Let Bots operate this phone” in Pi Bot on the phone",
  accessibility_off: "Ask the user to turn on Pi Bot in the phone's Accessibility settings",
  ios_unsupported: "This phone cannot be operated through the Pi Bot phone app",
} as const;

export interface PairedPhoneSummary {
  id: string;
  name: string;
  online: boolean;
}

export interface PairedAppDriverDeps {
  listPhones(): PairedPhoneSummary[];
  connections: RemoteConnections;
}

function stopMessage(reason: PhoneControlStopReason): string {
  if (reason === "user_touch")
    return "The user touched the phone screen to take over. Stop operating the phone and wait for instructions. / 用户触摸了手机屏幕接管操作，请停止操作并等待用户指示。";
  if (reason === "disabled")
    return "The user turned off phone control on the phone. / 用户在手机上关闭了 Bot 操作手机开关。";
  return "The user pressed Stop on the phone. Stop operating the phone and wait for instructions. / 用户在手机上点击了停止，请停止操作并等待用户指示。";
}

function toScreen(phone: string, wire: PhoneScreenWire, wantScreenshot?: boolean): PhoneScreen {
  const { screenshotStatus, ...rest } = wire;
  const screen = hideBlockedApp({ ...rest, phone });
  if (
    wantScreenshot &&
    !screen.blocked &&
    !screen.screenshot &&
    screenshotStatus === "consent_needed"
  ) {
    return {
      ...screen,
      texts: [...screen.texts, SCREENSHOT_CONSENT_NOTE].slice(0, 200),
    };
  }
  return screen;
}

function mapRpcError(error: unknown): { status: Exclude<PhoneActStatus, "done">; detail: string } {
  if (error instanceof PhoneControlError) return { status: error.status, detail: error.detail };
  if (error instanceof RpcError) {
    const code = error.message;
    if (code === "phone_offline" || error.code === RpcErrorCodes.closed)
      return { status: "phone_offline", detail: OFFLINE_DETAIL };
    if (
      code === "unsupported_platform" ||
      code === "phone_method" ||
      error.code === RpcErrorCodes.methodNotFound
    )
      return { status: "unsupported", detail: APP_UNSUPPORTED_DETAIL };
    if (code === "phone_category_off" || code === "capability_off")
      return { status: "needs_person", detail: SWITCH_OFF_DETAIL };
    if (code === "phone_accessibility_off" || code === "phone_permission_denied")
      return { status: "needs_person", detail: ACCESSIBILITY_OFF_DETAIL };
    if (code === "phone_locked")
      return {
        status: "needs_person",
        detail:
          "The phone is locked. Ask the user to unlock it first. / 手机已锁屏，请先让用户解锁。",
      };
    if (code === "phone_stopped") return { status: "stopped", detail: stopMessage("user_stop") };
    if (code === "phone_touched") return { status: "stopped", detail: stopMessage("user_touch") };
    if (code === "phone_busy")
      return {
        status: "needs_person",
        detail:
          "The phone is busy with another operation; try again shortly. / 手机正忙，请稍后再试。",
      };
    if (code === "phone_timeout" || error.code === RpcErrorCodes.timeout)
      return {
        status: "failed",
        detail: "The phone did not answer in time. / 手机响应超时。",
      };
    return { status: "failed", detail: `Phone error (${code}).` };
  }
  return { status: "failed", detail: "The paired phone could not complete the request." };
}

/**
 * An act or run that failed after it was sent: unless the phone said it never started, the step
 * may have happened (a tap that sent a message), so the Bot must look before trying again.
 */
function mapActError(error: unknown): { status: Exclude<PhoneActStatus, "done">; detail: string } {
  if (error instanceof PhoneControlError) return { status: error.status, detail: error.detail };
  if (
    error instanceof RpcError &&
    (NOT_STARTED.has(error.message) || error.code === RpcErrorCodes.methodNotFound)
  )
    return mapRpcError(error);
  return { status: "uncertain", detail: UNCERTAIN_DETAIL };
}

function runTimeoutMs(steps: readonly PhoneAction[]): number {
  const total = steps.reduce(
    (sum, step) => sum + (step.action === "wait" ? (step.timeoutMs ?? 10_000) : 5_000),
    15_000,
  );
  return Math.min(RUN_MAX_TIMEOUT_MS, total);
}

/**
 * Operates a paired Android phone over its existing end-to-end encrypted Pi Bot session.
 * iOS phones report `unsupported` plainly; banking, wallet, payment and password guards run both
 * in the common brain layer above this driver and independently inside the Android module.
 */
export function createPairedAppDriver(deps: PairedAppDriverDeps): PhoneControlDriver {
  const { connections } = deps;
  const inFlight = new Map<string, Set<AbortController>>();
  /**
   * The person's Stop holds for the run it interrupted until a new run (a new message) operates
   * the phone; the common layer ends that run, this catches calls already on their way.
   */
  const stoppedLatch = new Map<string, { reason: PhoneControlStopReason; run: string }>();
  /** The run that last operated each phone, and when (for the latch and for dispose). */
  const lastRun = new Map<string, { run?: string; at: number }>();
  const stopListeners = new Set<(phone: string, reason: PhoneControlStopReason) => void>();

  const offStopped = connections.onPhoneControlStopped((deviceId, reason) => {
    const last = lastRun.get(deviceId);
    if (last?.run) stoppedLatch.set(deviceId, { reason, run: last.run });
    lastRun.delete(deviceId);
    const pending = inFlight.get(deviceId);
    if (pending) {
      const stopError = new PhoneControlError("stopped", stopMessage(reason));
      for (const controller of [...pending]) controller.abort(stopError);
    }
    for (const listener of [...stopListeners]) listener(`${PREFIX}${deviceId}`, reason);
  });

  const deviceIdOf = (phone: string): string => {
    if (!phone.startsWith(PREFIX) || phone.length <= PREFIX.length)
      throw new PhoneControlError("unsupported", "Not a paired Pi Bot phone id.");
    return phone.slice(PREFIX.length);
  };

  const checkStopLatch = (deviceId: string, run: string | undefined) => {
    const entry = stoppedLatch.get(deviceId);
    if (!entry) return undefined;
    if (run && run !== entry.run) {
      // A new run: the person spoke to a Bot again after stopping it.
      stoppedLatch.delete(deviceId);
      return undefined;
    }
    return new PhoneControlError("stopped", stopMessage(entry.reason));
  };

  const resolveGateway = (deviceId: string) => {
    const platform = connections.phonePlatform(deviceId);
    if (platform === "ios") throw new PhoneControlError("unsupported", IOS_UNSUPPORTED_DETAIL);
    const live = connections.phones().find((p) => p.deviceId === deviceId);
    if (!live) throw new PhoneControlError("phone_offline", OFFLINE_DETAIL);
    if (live.state?.platform === "ios")
      throw new PhoneControlError("unsupported", IOS_UNSUPPORTED_DETAIL);
    const ui = connections.phoneUi(deviceId);
    if (ui?.availability === "unsupported")
      throw new PhoneControlError("unsupported", APP_UNSUPPORTED_DETAIL);
    if (ui?.availability === "local_switch_off")
      throw new PhoneControlError("needs_person", SWITCH_OFF_DETAIL);
    if (ui?.reason === "accessibility_off")
      throw new PhoneControlError("needs_person", ACCESSIBILITY_OFF_DETAIL);
    return live.gateway;
  };

  const sendStop = (deviceId: string, reason: "done" | "aborted" | "disabled") => {
    const live = connections.phones().find((p) => p.deviceId === deviceId);
    if (!live) return Promise.resolve();
    return live.gateway
      .call("phoneControl.stop", { reason }, AbortSignal.timeout(STOP_TIMEOUT_MS), STOP_TIMEOUT_MS)
      .then(
        () => undefined,
        () => {
          // Best-effort cleanup; the phone also auto-dismisses its banner on disconnect or idle.
        },
      );
  };

  async function withTracking<T>(
    deviceId: string,
    run: string | undefined,
    callerSignal: AbortSignal,
    work: (callSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const local = new AbortController();
    const bucket = inFlight.get(deviceId) ?? new Set<AbortController>();
    bucket.add(local);
    inFlight.set(deviceId, bucket);
    lastRun.set(deviceId, { ...(run ? { run } : {}), at: Date.now() });
    const merged = AbortSignal.any([callerSignal, local.signal]);
    try {
      return await work(merged);
    } catch (error) {
      if (local.signal.aborted && local.signal.reason instanceof PhoneControlError)
        throw local.signal.reason;
      if (callerSignal.aborted) {
        void sendStop(deviceId, "aborted");
        throw callerSignal.reason;
      }
      throw error;
    } finally {
      bucket.delete(local);
      if (bucket.size === 0) inFlight.delete(deviceId);
    }
  }

  return {
    id: "paired_app",
    async list(signal): Promise<ControlledPhone[]> {
      signal.throwIfAborted();
      return deps.listPhones().map((device): ControlledPhone => {
        const platform = connections.phonePlatform(device.id);
        const ui = connections.phoneUi(device.id);
        if (platform === "ios") {
          return {
            id: `${PREFIX}${device.id}`,
            name: device.name,
            platform: "ios",
            driver: "paired_app",
            online: false,
            note: NOTES.ios_unsupported,
            noteCode: "ios_unsupported",
          };
        }
        let online = device.online;
        // The note is read by the model (English); settings shows `noteCode` in the person's language.
        let noteCode: ControlledPhone["noteCode"];
        if (!device.online) noteCode = "offline";
        else if (ui?.availability === "unsupported") {
          online = false;
          noteCode = "build_unsupported";
        } else if (ui?.availability === "local_switch_off") noteCode = "switch_off";
        else if (ui?.reason === "accessibility_off") noteCode = "accessibility_off";
        return {
          id: `${PREFIX}${device.id}`,
          name: device.name,
          ...(platform ? { platform } : {}),
          driver: "paired_app",
          online,
          ...(noteCode ? { note: NOTES[noteCode], noteCode } : {}),
        };
      });
    },
    async screen(phone, options, signal): Promise<PhoneScreen> {
      const deviceId = deviceIdOf(phone);
      const latched = checkStopLatch(deviceId, options.run);
      if (latched) throw latched;
      const gateway = resolveGateway(deviceId);
      try {
        const raw = await withTracking(deviceId, options.run, signal, (callSignal) =>
          gateway.call(
            "phoneControl.screen",
            {
              ...(options.screenshot ? { screenshot: true } : {}),
              ...(options.run ? { run: options.run } : {}),
            },
            callSignal,
            SCREEN_TIMEOUT_MS,
          ),
        );
        return toScreen(phone, raw, options.screenshot);
      } catch (error) {
        if (signal.aborted) throw error;
        const mapped = mapRpcError(error);
        throw new PhoneControlError(mapped.status, mapped.detail);
      }
    },
    async act(phone, step, signal, options: PhoneCallOptions = {}): Promise<PhoneActResult> {
      const deviceId = deviceIdOf(phone);
      const latched = checkStopLatch(deviceId, options.run);
      if (latched) return { status: latched.status, message: latched.detail };
      let gateway: ReturnType<typeof resolveGateway>;
      try {
        gateway = resolveGateway(deviceId);
      } catch (error) {
        const mapped = mapRpcError(error);
        return { status: mapped.status, message: mapped.detail };
      }
      const timeoutMs =
        step.action === "wait" ? (step.timeoutMs ?? 10_000) + 15_000 : ACT_TIMEOUT_MS;
      try {
        const raw = await withTracking(deviceId, options.run, signal, (callSignal) =>
          gateway.call(
            "phoneControl.act",
            { step, ...(options.run ? { run: options.run } : {}) },
            callSignal,
            timeoutMs,
          ),
        );
        return {
          status: raw.status,
          message: raw.message,
          ...(raw.screen ? { screen: toScreen(phone, raw.screen) } : {}),
        };
      } catch (error) {
        if (signal.aborted) throw error;
        const mapped = mapActError(error);
        return { status: mapped.status, message: mapped.detail };
      }
    },
    async run(phone, steps, signal, options: PhoneCallOptions = {}): Promise<PhoneRunResult> {
      const deviceId = deviceIdOf(phone);
      const latched = checkStopLatch(deviceId, options.run);
      if (latched) return { steps: [{ status: latched.status, message: latched.detail }] };
      let gateway: ReturnType<typeof resolveGateway>;
      try {
        gateway = resolveGateway(deviceId);
      } catch (error) {
        const mapped = mapRpcError(error);
        return { steps: [{ status: mapped.status, message: mapped.detail }] };
      }
      try {
        const raw = await withTracking(deviceId, options.run, signal, (callSignal) =>
          gateway.call(
            "phoneControl.run",
            { steps: [...steps], ...(options.run ? { run: options.run } : {}) },
            callSignal,
            runTimeoutMs(steps),
          ),
        );
        return {
          steps: raw.steps.map((item) => ({
            status: item.status,
            message: item.message,
            ...(item.screen ? { screen: toScreen(phone, item.screen) } : {}),
          })),
          ...(raw.screen ? { screen: toScreen(phone, raw.screen) } : {}),
        };
      } catch (error) {
        if (signal.aborted) throw error;
        const mapped = mapActError(error);
        return { steps: [{ status: mapped.status, message: mapped.detail }] };
      }
    },
    onStopped(listener) {
      stopListeners.add(listener);
      return () => {
        stopListeners.delete(listener);
      };
    },
    async dispose() {
      offStopped();
      const abortError = new PhoneControlError("phone_offline", OFFLINE_DETAIL);
      for (const bucket of inFlight.values()) {
        for (const controller of bucket) controller.abort(abortError);
      }
      inFlight.clear();
      stopListeners.clear();
      const now = Date.now();
      const devices = [...lastRun]
        .filter(([, entry]) => now - entry.at < ACTIVE_MS)
        .map(([deviceId]) => deviceId);
      lastRun.clear();
      stoppedLatch.clear();
      await Promise.all(devices.map((deviceId) => sendStop(deviceId, "done")));
    },
  };
}
