import { useRouter } from "expo-router";
import { Fragment } from "react";
import { Text, View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useText } from "../../runtime/context.tsx";
import { useColors } from "../../theme/use-theme.ts";
import { Button, Separator, Switch } from "../../ui/controls.tsx";
import { SettingRow } from "../../ui/rows.tsx";
import { RestrictedSettingsGuide } from "./RestrictedSettingsGuide.tsx";
import type { usePhoneData } from "./use-phone-data.ts";

// Each source says what it reads, not one shared sentence for both.
const READ_ROWS = [
  {
    kind: "notifications",
    title: "phoneDataNotifications",
    granted: "phoneDataNotificationsGranted",
    ask: "phoneDataNotificationsAsk",
    ios: "phoneDataNotificationsIos",
  },
  {
    kind: "calls",
    title: "phoneDataCalls",
    granted: "phoneDataCallsGranted",
    ask: "phoneDataCallsAsk",
    ios: "phoneDataCallsIos",
  },
] as const;

/** Rows; a saved preference or an OS grant alone never enables a capability. */
export function AndroidCapabilityRows({ data }: { data: ReturnType<typeof usePhoneData> }) {
  const t = useText(),
    colors = useColors(),
    router = useRouter();
  const row = (
    title: MobileKey,
    hint: MobileKey,
    value: boolean,
    onChange?: (on: boolean) => void,
  ) => (
    <Fragment key={title}>
      <Separator />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: 15, color: colors.text }}>{t(title)}</Text>
          <Text style={{ fontSize: 12.5, color: colors.text2, marginTop: 2 }}>{t(hint)}</Text>
        </View>
        <Switch
          label={t(title)}
          value={value}
          disabled={!onChange || data.busy}
          onValueChange={(on) => onChange?.(on)}
        />
      </View>
    </Fragment>
  );
  const pc = data.phoneControl;
  const pcSupported = data.platform === "android" && pc?.supported === true;
  const pcHint: MobileKey =
    data.platform === "ios"
      ? "phoneControlIosUnsupported"
      : !pcSupported
        ? "phoneDataAdapterMissing"
        : data.prefs.ui && pc?.accessibilityEnabled
          ? "phoneControlAccessibilityGranted"
          : data.prefs.ui
            ? "phoneControlAccessibilityNeeded"
            : "phoneControlAccessibilityHint";
  return (
    <>
      {READ_ROWS.map(({ kind, title, granted, ask, ios }) => {
        // iPhone has no API for either: say so plainly instead of "not supported by this build".
        if (data.platform === "ios") return row(title, ios, false);
        const access = data.readPages[kind];
        return access === "unsupported"
          ? row(title, "phoneDataAdapterMissing", false)
          : row(
              title,
              access === "granted" ? granted : ask,
              data.prefs[kind],
              (on) => void data.setReadPage(kind, on),
            );
      })}
      {data.platform === "ios" ? (
        <>
          {row(
            "phoneDataIosShortcuts",
            "phoneDataIosShortcutsHint",
            data.prefs.shortcuts,
            (on) => void data.setIosShortcuts(on),
          )}
          <Separator />
          <SettingRow
            title={t("phoneDataIosShortcutsManage")}
            titleTone="accent"
            onPress={() => router.push("/ios-shortcuts")}
          />
        </>
      ) : (
        row(
          "phoneDataAccessibility",
          pcHint,
          pcSupported && data.prefs.ui,
          pcSupported ? (on) => void data.setPhoneControl(on) : undefined,
        )
      )}
      {pcSupported && data.prefs.ui && (
        <View
          style={{
            paddingHorizontal: 14,
            paddingBottom: 12,
            gap: 8,
            alignItems: "flex-start",
          }}
        >
          {/* The expanded guide has its own buttons for both system pages. */}
          {!pc?.accessibilityEnabled &&
            (data.restrictedGuide === "hidden" || data.restrictedGuide === "link") && (
              <Button
                title={t("phoneControlOpenAccessibility")}
                disabled={data.busy}
                onPress={data.openAccessibilitySettings}
              />
            )}
          <RestrictedSettingsGuide
            step={data.restrictedGuide}
            disabled={data.busy}
            onOpen={data.openRestrictedGuide}
            onAppInfo={data.openAppDetails}
            onAccessibility={data.openAccessibilitySettings}
          />
          {pc?.accessibilityScreenshot ? (
            <Text style={{ fontSize: 12.5, color: colors.text2 }}>
              {t(
                pc.accessibilityEnabled
                  ? "phoneControlScreenshotAuto"
                  : "phoneControlScreenshotLater",
              )}
            </Text>
          ) : (
            <>
              <Text style={{ fontSize: 12.5, color: colors.text2 }}>
                {t(
                  pc?.screenCaptureGranted
                    ? "phoneControlScreenshotGranted"
                    : "phoneControlScreenshotHint",
                )}
              </Text>
              <Button
                title={t(
                  pc?.screenCaptureGranted
                    ? "phoneControlScreenshotRevoke"
                    : "phoneControlScreenshotAllow",
                )}
                variant={pc?.screenCaptureGranted ? "danger" : "default"}
                disabled={data.busy}
                onPress={() => void data.toggleScreenCapture()}
              />
            </>
          )}
        </View>
      )}
      {/* Shizuku has no operation contract yet; iPhone does not list it. */}
      {data.platform === "android" && row("phoneDataShizuku", "phoneDataContractPending", false)}
    </>
  );
}
