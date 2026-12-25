import Feather from "@expo/vector-icons/Feather";
import {
  GlassView,
  isLiquidGlassAvailable,
  isGlassEffectAPIAvailable,
} from "expo-glass-effect";
import { selectionAsync } from "expo-haptics";
import { SymbolView, type SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { Icon } from "../parts";
import { useAppearance } from "../appearance";

/** Whether this phone draws Liquid Glass. */
export const glass =
  Platform.OS === "ios" &&
  isLiquidGlassAvailable() &&
  isGlassEffectAPIAvailable();
export function Surface({
  style,
  children,
  interactive,
}: {
  style: StyleProp<ViewStyle>;
  children: ReactNode;
  interactive?: boolean;
}) {
  const { colors, dark } = useAppearance();
  return glass ? (
    <GlassView
      colorScheme={dark ? "dark" : "light"}
      isInteractive={interactive}
      glassEffectStyle="regular"
      style={style}
    >
      {children}
    </GlassView>
  ) : (
    <View
      style={[
        style,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
          borderWidth: StyleSheet.hairlineWidth,
        },
      ]}
    >
      {children}
    </View>
  );
}
export function Glyph({
  name,
  fallback,
  size,
  color,
}: {
  name: SFSymbol;
  fallback: Icon;
  size: number;
  color: string;
}) {
  // Hidden, or VoiceOver reads the icon's name in the row that holds it.
  return Platform.OS === "ios" ? (
    <SymbolView
      name={name}
      weight="medium"
      size={size}
      tintColor={color}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size }}
    />
  ) : (
    <Feather
      name={fallback}
      size={size}
      color={color}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
export function selection() {
  if (Platform.OS === "ios") void selectionAsync().catch(() => undefined);
}

export function Control({
  label,
  symbol,
  icon,
  press,
  disabled,
  badge,
}: {
  label: string;
  symbol: SFSymbol;
  icon: Icon;
  press: () => void;
  disabled?: boolean;
  badge?: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={press}
      disabled={disabled}
      style={({ pressed }) => [styles.hit, (pressed || disabled) && styles.dim]}
    >
      <Glyph name={symbol} fallback={icon} size={20} color={colors.text} />
      {badge && (
        <View style={[styles.badge, { backgroundColor: colors.notice }]} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hit: {
    width: 42,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  dim: { opacity: 0.45 },
  badge: {
    position: "absolute",
    width: 7,
    height: 7,
    borderRadius: 4,
    top: 9,
    right: 8,
  },
});
