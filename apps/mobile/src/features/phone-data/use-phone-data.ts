import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { AppState, Platform } from "react-native";
import { pibotAndroid } from "../../../modules/pibot-android/index.ts";
import type { MobileKey } from "../../i18n/messages.ts";
import { useMobileSelector, useRuntime } from "../../runtime/context.tsx";
import type { PhoneControlStatus } from "../phone-control/native.ts";
import { nativeMedia, pickMoreMedia, requestMediaRead } from "./media-native.ts";
import {
  DEFAULT_PHONE_DATA,
  type PhoneDataLogEntry,
  type PhoneDataPrefs,
  readPhoneDataLog,
  readPhoneDataPrefs,
  writePhoneDataPrefs,
} from "./prefs.ts";
import { nativeReadPages } from "./read-pages-native.ts";
import { nativeSms, requestSmsRead } from "./sms-native.ts";
import type { SmsShortcutStatus } from "./sms-shortcut.ts";
import { useRestrictedGuide } from "./use-restricted-guide.ts";

type SmsCaps = Awaited<ReturnType<NonNullable<typeof nativeSms>["capabilities"]>>;
type ReadPageAccess = Record<"calls" | "notifications", "granted" | "denied" | "unsupported">;
const NO_READ_PAGES: ReadPageAccess = { calls: "unsupported", notifications: "unsupported" };
const readPageAccess = async (): Promise<ReadPageAccess> => {
  const native = pibotAndroid;
  if (!native || !nativeReadPages) return NO_READ_PAGES;
  const [calls, notifications] = await Promise.all(
    (["calls", "notifications"] as const).map((kind) =>
      native.readPagePermission(kind).catch(() => "unsupported" as const),
    ),
  );
  return { calls: calls ?? "unsupported", notifications: notifications ?? "unsupported" };
};
/** The phone-data page of the selected computer: switches, system access and the read log. */
export function usePhoneData() {
  const runtime = useRuntime(),
    mobile = useMobileSelector((s) => ({ devices: s.devices, selectedId: s.selectedId }));
  const computerId = mobile.selectedId;
  const [prefs, setPrefs] = useState<PhoneDataPrefs>(DEFAULT_PHONE_DATA);
  const [log, setLog] = useState<PhoneDataLogEntry[]>([]);
  const [media, setMedia] = useState<"granted" | "limited" | "denied">();
  const [sms, setSms] = useState<SmsCaps>();
  const [readPages, setReadPages] = useState<ReadPageAccess>(NO_READ_PAGES);
  const [phoneControl, setPhoneControlState] = useState<PhoneControlStatus>();
  const [shortcut, setShortcut] = useState<SmsShortcutStatus>();
  const [error, setError] = useState<MobileKey>();
  const [busy, setBusy] = useState(false);
  const guide = useRestrictedGuide(),
    guideReturned = guide.returned;
  const load = useCallback(
    (resumed = false) => {
      if (!computerId) return;
      let live = true;
      void (async () => {
        const [
          nextPrefs,
          nextLog,
          nextMedia,
          nextSms,
          nextReadPages,
          nextPhoneControl,
          nextShortcut,
        ] = await Promise.all([
          readPhoneDataPrefs(runtime.storage.data, computerId),
          readPhoneDataLog(runtime.storage.data, computerId),
          nativeMedia.permission().catch(() => "denied" as const),
          nativeSms?.capabilities().catch(() => undefined),
          readPageAccess(),
          runtime.phone.phoneControl?.status().catch(() => undefined),
          runtime.phone.smsShortcut?.status().catch(() => undefined),
        ]);
        if (!live) return;
        setPrefs(nextPrefs);
        setLog(nextLog);
        setMedia(nextMedia);
        setSms(nextSms);
        setReadPages(nextReadPages);
        setPhoneControlState(nextPhoneControl);
        if (resumed) guideReturned(nextPhoneControl);
        setShortcut(nextShortcut);
      })().catch(() => live && setError("phoneDataSaveFailed"));
      return () => {
        live = false;
      };
    },
    [runtime, computerId, guideReturned],
  );
  // Back from system Settings (photo access, SMS permission, notification access) shows the new
  // state. Settings is another app, so the screen keeps its focus and only AppState reports it.
  useFocusEffect(
    useCallback(() => {
      let cancel = load();
      const reload = (resumed: boolean) => {
        cancel?.();
        cancel = load(resumed);
      };
      const state = AppState.addEventListener("change", (next) => {
        if (next === "active") reload(true);
      });
      // Android may connect the service a moment after the person is back.
      const offConnected = runtime.phone.phoneControl?.onServiceConnected(() => reload(true));
      return () => {
        cancel?.();
        state.remove();
        offConnected?.();
      };
    }, [load, runtime]),
  );
  const change = async (patch: Partial<PhoneDataPrefs>, ask?: () => Promise<boolean>) => {
    if (!computerId || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      // The system asks only when the owner turns a category on, never in advance.
      if (ask && !(await ask())) {
        setError(patch.smsFallback ? "phoneDataFallbackDenied" : "phoneDataDenied");
        return;
      }
      const next = { ...prefs, ...patch };
      await writePhoneDataPrefs(runtime.storage.data, computerId, next);
      setPrefs(next);
      runtime.phoneDataChanged(computerId);
    } catch {
      setError("phoneDataSaveFailed");
    } finally {
      setBusy(false);
      load();
    }
  };
  return {
    computer: mobile.devices.find((d) => d.id === computerId),
    platform: Platform.OS === "ios" ? ("ios" as const) : ("android" as const),
    prefs,
    log,
    media,
    sms,
    error,
    busy,
    readPages,
    phoneControl,
    /** iPhone only: whether the Shortcuts automation for codes is set up. */
    shortcut,
    setPhoneControl: (on: boolean) =>
      change(
        { ui: on },
        on
          ? async () => {
              const pc = runtime.phone.phoneControl;
              if (!pc || !phoneControl?.supported) return false;
              if (!phoneControl.accessibilityEnabled) {
                guide.leaveFor("accessibility");
                await pc.openAccessibilitySettings();
              }
              return true;
            }
          : async () => {
              // The service itself goes off in phoneDataChanged, once no computer has this on.
              await runtime.stopPhoneControl("disabled");
              return true;
            },
      ),
    restrictedGuide: guide.view(phoneControl),
    openRestrictedGuide: guide.open,
    openAccessibilitySettings: () => {
      guide.leaveFor("accessibility");
      void runtime.phone.phoneControl
        ?.openAccessibilitySettings()
        .catch(() => setError("phoneDataSettingsFailed"));
    },
    openAppDetails: () => {
      guide.leaveFor("app_info");
      void runtime.phone.phoneControl
        ?.openAppDetails()
        .catch(() => setError("phoneDataSettingsFailed"));
    },
    toggleScreenCapture: async () => {
      const pc = runtime.phone.phoneControl;
      if (!pc || busy) return;
      setBusy(true);
      setError(undefined);
      try {
        if (phoneControl?.screenCaptureGranted) {
          await pc.stopScreenCapture();
        } else {
          await pc.requestScreenCapture();
        }
      } catch {
        setError("phoneDataSaveFailed");
      } finally {
        setBusy(false);
        load();
      }
    },
    setReadPage: (kind: "calls" | "notifications", on: boolean) =>
      change(
        { [kind]: on },
        on
          ? async () => {
              const native = pibotAndroid;
              if (!native || readPages[kind] === "unsupported") return false;
              if (kind === "calls") return (await native.requestCallHistory()).granted;
              // Notification access is a Settings page with no result; reads re-check the real state.
              if (readPages.notifications !== "granted") await native.openNotificationAccess();
              return true;
            }
          : undefined,
      ),
    setMedia: (on: boolean) => change({ media: on }, on ? requestMediaRead : undefined),
    /** iPhone "selected photos only": the system picker, then the page shows the new state. */
    pickMoreMedia: () =>
      void pickMoreMedia()
        .catch(() => setError("phoneDataMediaMoreFailed"))
        .finally(load),
    setSmsCode: (on: boolean) => change({ smsCode: on }),
    setIosShortcuts: (on: boolean) => change({ shortcuts: on }),
    setFallback: (on: boolean) => change({ smsFallback: on }, on ? requestSmsRead : undefined),
  };
}
