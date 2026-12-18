import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Svg from "react-native-svg";

/**
 * A drawing that covers its whole parent, behind the content. React Native measures a percentage
 * size of an absolute child without the parent's padding, so an Svg sized 100% directly inside a
 * padded view stopped short of its edge; the plain layer in between has no padding.
 */
export function SvgFill({ children }: { children: ReactNode }) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%" accessible={false}>
        {children}
      </Svg>
    </View>
  );
}
