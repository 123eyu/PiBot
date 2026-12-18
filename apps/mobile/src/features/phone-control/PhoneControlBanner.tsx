import { useRouter } from "expo-router";
import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMobileSelector, useRuntime, useText } from "../../runtime/context.tsx";
import { radius, type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";

/**
 * In-app operating banner shown while a Bot is actively operating this phone, plus approval
 * hand-off: when a phone-control approval arrives for this phone while operating, pause the
 * operating overlay and bring the approval card to the front.
 */
export function PhoneControlBanner() {
  const colors = useColors(),
    insets = useSafeAreaInsets(),
    t = useText(),
    router = useRouter(),
    runtime = useRuntime(),
    mobile = useMobileSelector((s) => ({
      active: s.phoneControlActive,
      stopped: s.phoneControlStopped,
      peer: s.peer,
    }));

  useEffect(() => {
    if (!mobile.peer) return;
    return mobile.peer.on("approval.requested", (event) => {
      if (!runtime.getSnapshot().phoneControlActive) return;
      if (event.category !== "phone_control") return;
      const openCard = event.risk === "danger";
      void runtime.pausePhoneControlForApproval(event.id, openCard).then((opened) => {
        // Only high-risk commitment approvals (send/pay/delete/...) pull the approval screen to
        // the front; ordinary per-round approvals stay non-intrusive on the phone.
        // With someone at the computer the card stays there.
        if (opened === "failed") router.push(`/approval/${event.id}`);
      });
    });
  }, [mobile.peer, runtime, router]);

  if (!mobile.active && !mobile.stopped) return null;

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: insets.top + 8,
        left: 16,
        right: 16,
        zIndex: 1000,
        alignItems: "center",
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingVertical: 8,
          paddingLeft: 14,
          paddingRight: 10,
          borderRadius: radius.pill,
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: colors.accent,
          boxShadow: colors["shadow-soft"],
        }}
      >
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: colors.accent,
          }}
        />
        <Text
          numberOfLines={1}
          style={[type.caption, { fontWeight: "600", color: colors.text, flexShrink: 1 }]}
        >
          {t(mobile.active ? "phoneControlOperatingBanner" : "phoneControlStoppedBanner")}
        </Text>
        {/* After a Stop the same Bot run stays stopped until the person continues it here or
            sends a new message on the computer. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(mobile.active ? "phoneControlStopButton" : "phoneControlContinue")}
          onPress={() =>
            void (mobile.active
              ? runtime.stopPhoneControl("user_stop")
              : runtime.resumePhoneControl())
          }
          style={({ pressed }) => ({
            paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: radius.pill,
            backgroundColor: mobile.active ? colors.danger : colors.accent,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <Text style={[type.caption, { fontWeight: "600", color: colors.onUser }]}>
            {t(mobile.active ? "phoneControlStopButton" : "phoneControlContinue")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
