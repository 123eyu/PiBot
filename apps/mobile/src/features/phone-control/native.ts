import {
  type PhoneAction,
  type PhoneActWireResult,
  PhoneActWireResultSchema,
  type PhoneControlStopReason,
  type PhoneScreenWire,
  PhoneScreenWireSchema,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import { pibotAndroid } from "../../../modules/pibot-android/index.ts";
import { nativeWait } from "../../runtime/native-wait.ts";

export interface PhoneControlStatus {
  supported: boolean;
  accessibilityEnabled: boolean;
  screenCaptureGranted: boolean;
  operating: boolean;
}

export interface PhoneControlNative {
  status(signal?: AbortSignal): Promise<PhoneControlStatus>;
  openAccessibilitySettings(): Promise<void>;
  disableAccessibilityService(): Promise<void>;
  requestScreenCapture(): Promise<boolean>;
  stopScreenCapture(): Promise<void>;
  screen(wantScreenshot: boolean, signal: AbortSignal): Promise<PhoneScreenWire>;
  act(step: PhoneAction, signal: AbortSignal): Promise<PhoneActWireResult>;
  stop(reason: string): Promise<void>;
  cancel(): Promise<void>;
  onStopped(listener: (reason: PhoneControlStopReason) => void): () => void;
}

const NATIVE_ERROR_CODES = [
  "phone_accessibility_off",
  "phone_stopped",
  "phone_touched",
  "phone_locked",
  "phone_offline",
  "phone_busy",
  "unsupported_platform",
] as const;

function mapNativeError(error: unknown): RpcError {
  const message = error instanceof Error ? error.message : "";
  const matched = NATIVE_ERROR_CODES.find((code) => message.includes(code));
  return new RpcError(RpcErrorCodes.unsupported, matched ?? "phone_failed");
}

function bannerStrings(language: "zh" | "en") {
  return language === "zh"
    ? {
        banner: "Bot 正在操作手机",
        stop: "停止",
        captureTitle: "Pi Bot 截屏授权已开启",
        captureBody: "用于 Bot 操作手机时在审批卡上附截图。点「停止」可立即收回。",
      }
    : {
        banner: "Bot is operating this phone",
        stop: "Stop",
        captureTitle: "Pi Bot screen capture active",
        captureBody: "Optional screenshots for approval cards. Tap Stop to revoke.",
      };
}

/**
 * Android native bridge for phone control. Absent on iOS and in builds without the local Android
 * module; callers treat `undefined` as `unsupported_platform`.
 */
export function createNativePhoneControl(
  getLanguage: () => "zh" | "en",
): PhoneControlNative | undefined {
  const native = pibotAndroid;
  if (
    !native?.phoneControlStatus ||
    !native.phoneControlScreen ||
    !native.phoneControlAct ||
    !native.phoneControlStop
  )
    return undefined;

  const {
    phoneControlStatus,
    phoneControlScreen,
    phoneControlAct,
    phoneControlStop,
    cancelPhoneControl,
    openAccessibilitySettings,
    disableAccessibilityService,
    requestScreenCapture,
    stopScreenCapture,
  } = native;

  async function runWithAbort<T>(
    operation: Promise<T>,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<T> {
    const onAbort = () => {
      void cancelPhoneControl?.().catch(() => undefined);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await nativeWait(operation, signal, timeoutMs);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof Error && error.message === "timeout") {
        void cancelPhoneControl?.().catch(() => undefined);
        throw new RpcError(RpcErrorCodes.timeout, "phone_timeout");
      }
      throw mapNativeError(error);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  return {
    async status(signal) {
      const raw = signal
        ? await nativeWait(phoneControlStatus(), signal, 5_000)
        : await phoneControlStatus();
      return {
        supported: raw.supported === true,
        accessibilityEnabled: raw.accessibilityEnabled === true,
        screenCaptureGranted: raw.screenCaptureGranted === true,
        operating: raw.operating === true,
      };
    },
    async openAccessibilitySettings() {
      await openAccessibilitySettings?.();
    },
    async disableAccessibilityService() {
      await disableAccessibilityService?.();
    },
    async requestScreenCapture() {
      const copy = bannerStrings(getLanguage());
      const res = await requestScreenCapture?.(copy.captureTitle, copy.captureBody, copy.stop);
      return res?.granted === true;
    },
    async stopScreenCapture() {
      await stopScreenCapture?.();
    },
    async screen(wantScreenshot, signal) {
      const copy = bannerStrings(getLanguage());
      const raw = await runWithAbort(
        phoneControlScreen(wantScreenshot, copy.banner, copy.stop),
        signal,
        18_000,
      );
      const parsed = PhoneScreenWireSchema.safeParse(raw);
      if (!parsed.success) throw new RpcError(RpcErrorCodes.unsupported, "phone_failed");
      return parsed.data;
    },
    async act(step, signal) {
      const copy = bannerStrings(getLanguage());
      const timeoutMs = step.action === "wait" ? (step.timeoutMs ?? 10_000) + 10_000 : 20_000;
      const raw = await runWithAbort(
        phoneControlAct(JSON.stringify(step), copy.banner, copy.stop),
        signal,
        timeoutMs,
      );
      const parsed = PhoneActWireResultSchema.safeParse(raw);
      if (!parsed.success) throw new RpcError(RpcErrorCodes.unsupported, "phone_failed");
      return parsed.data;
    },
    async stop(reason) {
      await phoneControlStop(reason);
    },
    async cancel() {
      await cancelPhoneControl?.();
    },
    onStopped(listener) {
      const sub = native.addListener("phoneControlStopped", (payload) => {
        const reason =
          payload?.reason === "user_touch" || payload?.reason === "disabled"
            ? payload.reason
            : "user_stop";
        listener(reason);
      });
      return () => sub.remove();
    },
  };
}
