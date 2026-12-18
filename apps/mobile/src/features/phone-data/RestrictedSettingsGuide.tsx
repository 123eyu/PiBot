import { Pressable, Text, View } from "react-native";
import { useText } from "../../runtime/context.tsx";
import { radius } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Button } from "../../ui/controls.tsx";
import type { RestrictedGuideStep } from "./use-restricted-guide.ts";

/** Shows the way past Android 13's "Restricted setting" inside the phone-control card. */
export function RestrictedSettingsGuide({
  step,
  disabled,
  onOpen,
  onAppInfo,
  onAccessibility,
}: {
  step: RestrictedGuideStep;
  disabled: boolean;
  onOpen: () => void;
  onAppInfo: () => void;
  onAccessibility: () => void;
}) {
  const t = useText(),
    colors = useColors();
  if (step === "hidden") return null;
  if (step === "link")
    return (
      <Pressable accessibilityRole="button" onPress={onOpen} hitSlop={10}>
        <Text style={{ fontSize: 13, fontWeight: "500", color: colors.accent }}>
          {t("phoneControlRestrictedLink")}
        </Text>
      </Pressable>
    );
  const last = step === "last";
  const line = (badge: string, text: string, done = false) => (
    <View
      accessible
      accessibilityLabel={`${done ? t("phoneControlRestrictedDone") : badge} ${text}`}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}
    >
      <View
        style={{
          minWidth: 18,
          height: 18,
          borderRadius: radius.pill,
          marginTop: 1,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: done ? colors.okBg : colors.hover,
        }}
      >
        <Text style={{ fontSize: 11, fontWeight: "700", color: done ? colors.ok : colors.text }}>
          {done ? "✓" : badge}
        </Text>
      </View>
      <Text style={{ flex: 1, fontSize: 13, color: done ? colors.text2 : colors.text }}>
        {text}
      </Text>
    </View>
  );
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        alignSelf: "stretch",
        gap: 9,
        padding: 12,
        borderRadius: radius.row,
        borderWidth: 1,
        borderColor: colors.b2,
        backgroundColor: colors.warnBg,
      }}
    >
      <Text
        accessibilityRole="header"
        style={{ fontSize: 14, fontWeight: "600", color: colors.warn }}
      >
        {t(last ? "phoneControlRestrictedLastTitle" : "phoneControlRestrictedTitle")}
      </Text>
      {!last && (
        <Text style={{ fontSize: 12.5, color: colors.text2 }}>
          {t("phoneControlRestrictedLead")}
        </Text>
      )}
      {line("1", t(last ? "phoneControlRestrictedStep1Done" : "phoneControlRestrictedStep1"), last)}
      {line("2", t(last ? "phoneControlRestrictedLastStep" : "phoneControlRestrictedStep2"))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          title={t(last ? "phoneControlRestrictedOpenPiBot" : "phoneControlRestrictedAppInfo")}
          variant="prim"
          disabled={disabled}
          onPress={last ? onAccessibility : onAppInfo}
        />
        <Button
          title={t(
            last ? "phoneControlRestrictedAppInfoAgain" : "phoneControlRestrictedAccessibility",
          )}
          disabled={disabled}
          onPress={last ? onAppInfo : onAccessibility}
        />
      </View>
    </View>
  );
}
