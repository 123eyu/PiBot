import {
  PHONE_SHORTCUT_ACTIONS,
  PHONE_SHORTCUT_SPECS,
  type PhoneShortcutAction,
  type PhoneShortcutWireParams,
  phoneShortcutInstallUrl,
} from "@pibot/protocol";
import * as Linking from "expo-linking";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useRuntime, useText } from "../../runtime/context.tsx";
import { useColors } from "../../theme/use-theme.ts";
import {
  Banner,
  Button,
  EmptyState,
  ErrorLine,
  FootNote,
  ListCard,
  SectionTitle,
  Separator,
  type StateKind,
  StateTag,
} from "../../ui/controls.tsx";
import { NavBar } from "../../ui/headers.tsx";
import { useToast } from "../../ui/toast.tsx";
import type { IosShortcutStatus, IosShortcutStatusMap } from "./ios-shortcuts.ts";

const STATUS_TAG: Record<IosShortcutStatus, { key: MobileKey; kind: StateKind }> = {
  none: { key: "iosShortcutStatusNone", kind: "paused" },
  added: { key: "iosShortcutStatusAdded", kind: "wait" },
  tested: { key: "iosShortcutStatusTested", kind: "done" },
};

const ACTION_TITLE: Record<PhoneShortcutAction, MobileKey> = {
  send_message: "iosShortcutActionSendMessage",
  open_app: "iosShortcutActionOpenApp",
  create_reminder: "iosShortcutActionCreateReminder",
  create_calendar_event: "iosShortcutActionCreateCalendarEvent",
  media_playback: "iosShortcutActionMediaPlayback",
  open_url: "iosShortcutActionOpenUrl",
  set_alarm: "iosShortcutActionSetAlarm",
  set_timer: "iosShortcutActionSetTimer",
  set_dnd: "iosShortcutActionSetDnd",
};

const ACTION_DESC: Record<PhoneShortcutAction, MobileKey> = {
  send_message: "iosShortcutDescSendMessage",
  open_app: "iosShortcutDescOpenApp",
  create_reminder: "iosShortcutDescCreateReminder",
  create_calendar_event: "iosShortcutDescCreateCalendarEvent",
  media_playback: "iosShortcutDescMediaPlayback",
  open_url: "iosShortcutDescOpenUrl",
  set_alarm: "iosShortcutDescSetAlarm",
  set_timer: "iosShortcutDescSetTimer",
  set_dnd: "iosShortcutDescSetDnd",
};

/** Safe local test inputs for shortcuts that can be verified without messaging anyone. */
const SAFE_TEST_PARAMS: Partial<Record<PhoneShortcutAction, PhoneShortcutWireParams>> = {
  open_url: { action: "open_url", params: { url: "https://pibot.space" } },
  create_reminder: { action: "create_reminder", params: { title: "Pi Bot test reminder" } },
  media_playback: { action: "media_playback", params: { command: "toggle" } },
};

function parseMissingAction(raw: unknown): PhoneShortcutAction | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && (PHONE_SHORTCUT_ACTIONS as readonly string[]).includes(value)
    ? (value as PhoneShortcutAction)
    : undefined;
}

/**
 * iPhone setup card for fixed Shortcuts actions: plain explanation of what they do,
 * why iPhone uses Shortcuts, one-tap install links, and reminder that each can be deleted anytime.
 */
export function IosShortcutsScreen() {
  const colors = useColors(),
    t = useText(),
    router = useRouter(),
    toast = useToast(),
    runtime = useRuntime(),
    search = useLocalSearchParams();
  const bridge = runtime.phone.iosShortcuts;
  const missing = parseMissingAction(search.missing);
  const [statuses, setStatuses] = useState<IosShortcutStatusMap>();
  const [testing, setTesting] = useState<PhoneShortcutAction>();
  const [error, setError] = useState<MobileKey>();

  const load = useCallback(() => {
    if (!bridge) return;
    let live = true;
    void bridge
      .statuses()
      .then((next) => live && setStatuses(next))
      .catch(() => live && setError("phoneDataSaveFailed"));
    return () => {
      live = false;
    };
  }, [bridge]);

  useFocusEffect(load);
  useEffect(() => bridge?.subscribe(() => void load()), [bridge, load]);

  const addShortcut = async (action: PhoneShortcutAction) => {
    setError(undefined);
    try {
      await Linking.openURL(phoneShortcutInstallUrl(action));
      await bridge?.markAdded(action);
      load();
    } catch {
      setError("iosShortcutOpenFailed");
    }
  };

  const testShortcut = async (action: PhoneShortcutAction) => {
    const sample = SAFE_TEST_PARAMS[action];
    if (!bridge || !sample || testing) return;
    setError(undefined);
    setTesting(action);
    const controller = new AbortController();
    try {
      const result = await bridge.run(sample, controller.signal, 30_000);
      if (result.status === "done") toast(t("iosShortcutDoneToast"));
      else if (result.status === "missing_shortcut") toast(t("iosShortcutMissingToast"));
      else if (result.status === "cancelled") toast(t("iosShortcutCancelledToast"));
      else setError("iosShortcutOpenFailed");
      load();
    } catch {
      setError("iosShortcutOpenFailed");
    } finally {
      setTesting(undefined);
    }
  };

  const orderedActions = missing
    ? [missing, ...PHONE_SHORTCUT_ACTIONS.filter((a) => a !== missing)]
    : [...PHONE_SHORTCUT_ACTIONS];

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <NavBar title={t("iosShortcutsTitle")} onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ paddingBottom: 32 }}>
        {Platform.OS !== "ios" || !bridge ? (
          <EmptyState icon="phone" title={t("iosShortcutsUnsupported")} />
        ) : (
          <>
            {missing && (
              <View style={{ paddingHorizontal: 16, paddingTop: 14 }}>
                <Banner
                  tone="warn"
                  text={`${t("iosShortcutMissingBannerTitle", {
                    action: t(ACTION_TITLE[missing]),
                  })} — ${t("iosShortcutMissingBannerBody", {
                    name: PHONE_SHORTCUT_SPECS[missing].shortcutName,
                  })}`}
                  action={{
                    title: t("iosShortcutAdd"),
                    onPress: () => void addShortcut(missing),
                  }}
                />
              </View>
            )}

            <ListCard style={{ marginTop: 14 }}>
              <View style={{ padding: 14, gap: 6 }}>
                <Text style={{ fontSize: 15, fontWeight: "600", color: colors.text }}>
                  {t("iosShortcutsCardTitle")}
                </Text>
                <Text style={{ fontSize: 13, lineHeight: 19, color: colors.text2 }}>
                  {t("iosShortcutsCardBody")}
                </Text>
                <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.text2 }}>
                  {t("iosShortcutsCardRevoke")}
                </Text>
              </View>
            </ListCard>

            <ErrorLine text={error && t(error)} />
            <SectionTitle title={t("iosShortcutsListTitle")} />

            <ListCard>
              {orderedActions.map((action, index) => {
                const spec = PHONE_SHORTCUT_SPECS[action];
                const status = statuses?.[action] ?? "none";
                const tag = STATUS_TAG[status];
                const canTest = !!SAFE_TEST_PARAMS[action];
                return (
                  <View key={action}>
                    {index > 0 && <Separator />}
                    <View style={{ padding: 14, gap: 8 }}>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <Text
                          style={{ flex: 1, fontSize: 15, fontWeight: "600", color: colors.text }}
                        >
                          {t(ACTION_TITLE[action])}
                        </Text>
                        <StateTag kind={tag.kind} label={t(tag.key)} />
                      </View>
                      <Text style={{ fontSize: 13, lineHeight: 19, color: colors.text2 }}>
                        {t(ACTION_DESC[action])}
                      </Text>
                      <Text style={{ fontSize: 12, color: colors.text2 }}>
                        {t("iosShortcutFileName", { name: spec.shortcutName })}
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                        <Button
                          title={t("iosShortcutAdd")}
                          variant={action === missing || status === "none" ? "prim" : "default"}
                          onPress={() => void addShortcut(action)}
                        />
                        {canTest && (
                          <Button
                            title={t("iosShortcutTest")}
                            disabled={!!testing}
                            onPress={() => void testShortcut(action)}
                          />
                        )}
                      </View>
                    </View>
                  </View>
                );
              })}
            </ListCard>

            <FootNote text={t("iosShortcutsPrivacy")} />
          </>
        )}
      </ScrollView>
    </View>
  );
}
