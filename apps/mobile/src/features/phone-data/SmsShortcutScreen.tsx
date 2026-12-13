import * as Linking from "expo-linking";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useRuntime, useText } from "../../runtime/context.tsx";
import { useColors } from "../../theme/use-theme.ts";
import {
  Button,
  EmptyState,
  ErrorLine,
  FootNote,
  ListCard,
  Separator,
  type StateKind,
  StateTag,
} from "../../ui/controls.tsx";
import { NavBar } from "../../ui/headers.tsx";
import { SMS_SHORTCUT_NAME, SMS_SHORTCUT_URL, type SmsShortcutStatus } from "./sms-shortcut.ts";

const STATUS: Record<SmsShortcutStatus, { key: MobileKey; kind: StateKind }> = {
  none: { key: "smsShortcutStatusNone", kind: "paused" },
  added: { key: "smsShortcutStatusAdded", kind: "wait" },
  tested: { key: "smsShortcutStatusTested", kind: "done" },
};
// Runs the imported shortcut with a test message; the code in it never reaches a Bot.
const TEST_URL = `shortcuts://run-shortcut?name=${encodeURIComponent(SMS_SHORTCUT_NAME)}&input=text&text=${encodeURIComponent("Pi Bot test code 246810")}`;

/** iPhone: the one-time Shortcuts setup that hands SMS codes to Pi Bot, step by step. */
export function SmsShortcutScreen() {
  const colors = useColors(),
    t = useText(),
    router = useRouter(),
    runtime = useRuntime();
  const inbox = runtime.phone.smsShortcut;
  const [status, setStatus] = useState<SmsShortcutStatus>("none");
  const [error, setError] = useState<MobileKey>();
  const load = useCallback(() => {
    let live = true;
    void inbox
      ?.status()
      .then((next) => live && setStatus(next))
      .catch(() => live && setError("phoneDataSaveFailed"));
    return () => {
      live = false;
    };
  }, [inbox]);
  useFocusEffect(load);
  // A test link arrives while this page is open (Shortcuts hands back to Pi Bot).
  useEffect(() => inbox?.subscribe(() => void load()), [inbox, load]);
  const open = (url: string) => {
    setError(undefined);
    void Linking.openURL(url).catch(() => setError("smsShortcutOpenFailed"));
  };
  const step = (title: MobileKey, body: MobileKey, action?: { title: MobileKey; url: string }) => (
    <View style={{ padding: 14, gap: 6 }}>
      <Text style={{ fontSize: 15, fontWeight: "600", color: colors.text }}>{t(title)}</Text>
      <Text style={{ fontSize: 13, lineHeight: 19, color: colors.text2 }}>
        {t(body, { name: SMS_SHORTCUT_NAME })}
      </Text>
      {action && (
        <View style={{ alignItems: "flex-start", paddingTop: 4 }}>
          <Button title={t(action.title)} onPress={() => open(action.url)} />
        </View>
      )}
    </View>
  );
  const current = STATUS[status];
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <NavBar title={t("smsShortcutTitle")} onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ paddingBottom: 32 }}>
        {!inbox ? (
          <EmptyState icon="message" title={t("smsCodeUnsupported")} />
        ) : (
          <>
            <Text style={{ color: colors.text2, fontSize: 13, padding: 18, paddingBottom: 10 }}>
              {t("smsShortcutLead")}
            </Text>
            <ListCard>
              <View style={{ flexDirection: "row", alignItems: "center", padding: 14, gap: 12 }}>
                <Text style={{ flex: 1, fontSize: 15, color: colors.text }}>
                  {t("smsShortcutStatus")}
                </Text>
                <StateTag kind={current.kind} label={t(current.key)} />
              </View>
            </ListCard>
            <ErrorLine text={error && t(error)} />
            <View style={{ height: 12 }} />
            <ListCard>
              {step("smsShortcutStep1Title", "smsShortcutStep1", {
                title: "smsShortcutAdd",
                url: SMS_SHORTCUT_URL,
              })}
              <Separator />
              {step("smsShortcutStep2Title", "smsShortcutStep2", {
                title: "smsShortcutOpenShortcuts",
                url: "shortcuts://",
              })}
              <Separator />
              {step("smsShortcutStep3Title", "smsShortcutStep3")}
              <Separator />
              {step("smsShortcutStep4Title", "smsShortcutStep4")}
              <Separator />
              {step("smsShortcutStep5Title", "smsShortcutStep5")}
              <View
                style={{ flexDirection: "row", gap: 10, paddingHorizontal: 14, paddingBottom: 14 }}
              >
                <Button
                  title={t("smsShortcutDone")}
                  disabled={status !== "none"}
                  onPress={() =>
                    void inbox
                      .markAdded()
                      .then(load)
                      .catch(() => setError("phoneDataSaveFailed"))
                  }
                />
                <Button
                  title={t("smsShortcutTest")}
                  variant="prim"
                  onPress={() => {
                    inbox.startTest();
                    open(TEST_URL);
                  }}
                />
              </View>
              <Text
                style={{
                  fontSize: 12.5,
                  color: colors.text2,
                  paddingHorizontal: 14,
                  paddingBottom: 14,
                }}
              >
                {t("smsShortcutTestHint")}
              </Text>
            </ListCard>
            <FootNote text={t("smsShortcutPrivacy")} />
          </>
        )}
      </ScrollView>
    </View>
  );
}
