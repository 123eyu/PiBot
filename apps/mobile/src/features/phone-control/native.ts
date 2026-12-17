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
import { en, type MobileKey, zh } from "../../i18n/messages.ts";
import { nativeWait } from "../../runtime/native-wait.ts";

export interface PhoneControlStatus {
  supported: boolean;
  accessibilityEnabled: boolean;
  /** Android 11+ (API 30+): Accessibility screenshots need no screen-recording prompt. */
  accessibilityScreenshot: boolean;
  screenCaptureGranted: boolean;
  operating: boolean;
  /**
   * Android 13+ refuses the accessibility switch of apps installed from a file until the person
   * allows "restricted settings". Judged by the install source, since the real flag is not readable.
   */
  restrictedSettings: "none" | "likely" | "unlikely";
}

export interface PhoneControlNative {
  status(signal?: AbortSignal): Promise<PhoneControlStatus>;
  /** Android's App info page of Pi Bot. */
  openAppDetails(): Promise<void>;
  openAccessibilitySettings(): Promise<void>;
  /**
   * `explain`: the person just turned the service on in Android Settings; say why it goes off
   * again and open this page of Pi Bot over Settings.
   */
  disableAccessibilityService(explain?: { page: string }): Promise<void>;
  requestScreenCapture(): Promise<boolean>;
  stopScreenCapture(): Promise<void>;
  /** `run` is the computer's opaque token for the Bot run; a Stop holds for that run. */
  screen(
    wantScreenshot: boolean,
    run: string | undefined,
    signal: AbortSignal,
  ): Promise<PhoneScreenWire>;
  act(step: PhoneAction, run: string | undefined, signal: AbortSignal): Promise<PhoneActWireResult>;
  /** Settles when the native step in flight (if any) has really returned; undefined when idle. */
  settled(): Promise<void> | undefined;
  stop(reason: string): Promise<void>;
  cancel(): Promise<void>;
  /** "Continue" on the phone: lifts the person's Stop so the same Bot run may go on. */
  resume(): Promise<void>;
  /**
   * Brings Pi Bot to the front on this approval (also from the background, where navigation alone
   * shows nothing); the app the Bot was operating comes back before its next step.
   */
  showApproval(id: string): Promise<boolean>;
  onStopped(listener: (reason: PhoneControlStopReason) => void): () => void;
  /** The person touched the screen (true: the Bot waits) or tapped Continue on the bar (false). */
  onPaused(listener: (paused: boolean) => void): () => void;
  /** The Android Accessibility service connected (the person may have enabled it in Settings). */
  onServiceConnected(listener: () => void): () => void;
}

/** A native call that never returns would hold every later one; cap the wait for it. */
const SETTLE_CAP_MS = 45_000;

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
  const t = (key: MobileKey) => (language === "zh" ? zh : en)[key];
  return {
    banner: t("phoneControlOperatingBanner"),
    stop: t("phoneControlStopButton"),
    paused: t("phoneControlPausedBanner"),
    resume: t("phoneControlContinue"),
    switchFirst: t("phoneControlSwitchFirst"),
    captureTitle: t("phoneControlCaptureTitle"),
    captureBody: t("phoneControlCaptureBody"),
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
    openAppDetails,
    disableAccessibilityService,
    requestScreenCapture,
    stopScreenCapture,
    resumePhoneControl,
    phoneControlShowApproval,
    setPhoneControlPauseLabels,
  } = native;
  // Set with every call, so the bar follows a language change.
  const pauseLabels = (copy: ReturnType<typeof bannerStrings>) =>
    setPhoneControlPauseLabels?.(copy.paused, copy.resume).catch(() => undefined);

  let inflight: Promise<void> | undefined;

  async function runWithAbort<T>(
    operation: Promise<T>,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<T> {
    let cap: ReturnType<typeof setTimeout> | undefined;
    const tracked = new Promise<void>((resolve) => {
      cap = setTimeout(resolve, SETTLE_CAP_MS);
      operation.then(
        () => resolve(),
        () => resolve(),
      );
    }).then(() => {
      clearTimeout(cap);
      if (inflight === tracked) inflight = undefined;
    });
    inflight = tracked;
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
        accessibilityScreenshot: raw.accessibilityScreenshot === true,
        screenCaptureGranted: raw.screenCaptureGranted === true,
        operating: raw.operating === true,
        restrictedSettings:
          raw.restrictedSettings === "likely" || raw.restrictedSettings === "unlikely"
            ? raw.restrictedSettings
            : "none",
      };
    },
    async openAppDetails() {
      await openAppDetails?.();
    },
    async openAccessibilitySettings() {
      await openAccessibilitySettings?.();
    },
    async disableAccessibilityService(explain) {
      await disableAccessibilityService?.(
        explain ? bannerStrings(getLanguage()).switchFirst : null,
        explain?.page ?? null,
      );
    },
    async requestScreenCapture() {
      const copy = bannerStrings(getLanguage());
      const res = await requestScreenCapture?.(copy.captureTitle, copy.captureBody, copy.stop);
      return res?.granted === true;
    },
    async stopScreenCapture() {
      await stopScreenCapture?.();
    },
    async screen(wantScreenshot, run, signal) {
      signal.throwIfAborted();
      const copy = bannerStrings(getLanguage());
      void pauseLabels(copy);
      const raw = await runWithAbort(
        phoneControlScreen(wantScreenshot, run ?? "", copy.banner, copy.stop),
        signal,
        18_000,
      );
      const parsed = PhoneScreenWireSchema.safeParse(raw);
      if (!parsed.success) throw new RpcError(RpcErrorCodes.unsupported, "phone_failed");
      return parsed.data;
    },
    async act(step, run, signal) {
      signal.throwIfAborted();
      const copy = bannerStrings(getLanguage());
      void pauseLabels(copy);
      const timeoutMs = step.action === "wait" ? (step.timeoutMs ?? 10_000) + 10_000 : 20_000;
      const raw = await runWithAbort(
        phoneControlAct(JSON.stringify(step), run ?? "", copy.banner, copy.stop),
        signal,
        timeoutMs,
      );
      const parsed = PhoneActWireResultSchema.safeParse(raw);
      if (!parsed.success) throw new RpcError(RpcErrorCodes.unsupported, "phone_failed");
      return parsed.data;
    },
    settled() {
      return inflight;
    },
    async stop(reason) {
      await phoneControlStop(reason);
    },
    async cancel() {
      await cancelPhoneControl?.();
    },
    async resume() {
      await resumePhoneControl?.();
    },
    async showApproval(id) {
      if (!phoneControlShowApproval) return false;
      return (
        (await phoneControlShowApproval(`pibot-mobile://approval/${encodeURIComponent(id)}`).catch(
          () => false,
        )) === true
      );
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
    onPaused(listener) {
      const sub = native.addListener("phoneControlPaused", (payload) =>
        listener(payload?.paused === true),
      );
      return () => sub.remove();
    },
    onServiceConnected(listener) {
      const sub = native.addListener("phoneControlServiceConnected", () => listener());
      return () => sub.remove();
    },
  };
}
