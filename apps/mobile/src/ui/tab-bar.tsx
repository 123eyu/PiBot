import { useEffect, useRef } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useDisplay } from "../theme/display.tsx";
import { Glass, useGlassTarget } from "../theme/glass.tsx";
import { useReducedMotion } from "../theme/motion.ts";
import { type } from "../theme/scale.ts";
import { TAB_TINT, type TabName, tintOf } from "../theme/tint.ts";
import { useColors } from "../theme/use-theme.ts";
import { Badge } from "./controls.tsx";
import { Icon, type IconName } from "./icons.tsx";

export interface TabItem {
  name: TabName;
  label: string;
  icon: IconName;
  /** A number shows the waiting count; `true` shows the blue unread dot. */
  badge?: number | boolean;
}
// The floating glass capsule, 14 from the screen sides and 12 above the bottom inset.
const BAR = { side: 14, bottom: 12, height: 62, radius: 28 } as const;
/** Bottom padding a tab page leaves so its last row can scroll clear of the floating bar. */
export function useTabBarInset() {
  return BAR.height + BAR.bottom + Math.max(useSafeAreaInsets().bottom, 4) + 12;
}
function AnimatedBadge({ count }: { count?: number }) {
  const reduced = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const previous = useRef(count);
  useEffect(() => {
    const changed = previous.current !== undefined && previous.current !== count;
    previous.current = count;
    if (!changed || !count || reduced) return;
    scale.setValue(1);
    const bounce = Animated.sequence([
      Animated.timing(scale, { toValue: 1.06, duration: 100, useNativeDriver: true }),
      Animated.timing(scale, { toValue: 1, duration: 100, useNativeDriver: true }),
    ]);
    bounce.start();
    return () => bounce.stop();
  }, [count, reduced, scale]);
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: count ? -6 : -1,
        left: count ? 14 : 17,
        transform: [{ scale }],
      }}
    >
      <Badge count={count} style={{ position: "relative" }} />
    </Animated.View>
  );
}
/**
 * Phone-only bottom tabs: glass over the page (content scrolls beneath it), the chosen tab a
 * soft tinted pill with its label in the tab's colour.
 */
export function TabBar({
  tabs,
  current,
  onSelect,
}: {
  tabs: TabItem[];
  current: string;
  onSelect: (name: string) => void;
}) {
  const colors = useColors(),
    { scheme } = useDisplay(),
    insets = useSafeAreaInsets(),
    target = useGlassTarget(current);
  return (
    <Glass
      radius={BAR.radius}
      target={target}
      style={{
        position: "absolute",
        left: BAR.side,
        right: BAR.side,
        bottom: BAR.bottom + Math.max(insets.bottom, 4),
        height: BAR.height,
      }}
      innerStyle={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 6 }}
    >
      <View accessibilityRole="tablist" style={{ flex: 1, flexDirection: "row" }}>
        {tabs.map((tab) => {
          const active = tab.name === current;
          const color = active ? tintOf(colors, TAB_TINT[tab.name]).ink : colors.text2;
          const count = typeof tab.badge === "number" ? tab.badge : undefined;
          return (
            <Pressable
              key={tab.name}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={count ? `${tab.label} ${count}` : tab.label}
              onPress={() => onSelect(tab.name)}
              style={{
                flex: 1,
                height: 50,
                borderRadius: 22,
                alignItems: "center",
                justifyContent: "center",
                gap: 2,
                paddingHorizontal: 2,
                backgroundColor: active ? colors.accentBg : "transparent",
                // Android paints a shadow through a translucent bubble; on the dark bar it showed
                // as a clipped box edge, so the dark bubble relies on its brighter fill alone.
                boxShadow: active && scheme === "light" ? colors["shadow-bubble"] : undefined,
              }}
            >
              <View>
                <Icon name={tab.icon} color={color} size={21} strokeWidth={active ? 2 : 1.7} />
                {!!tab.badge && <AnimatedBadge count={count} />}
              </View>
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={[type.tab, { color, fontWeight: active ? "600" : "400" }]}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </Glass>
  );
}
