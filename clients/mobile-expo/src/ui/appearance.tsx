import { DarkTheme, DefaultTheme } from "@react-navigation/native";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";

const light = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: "#f6f9f8",
    card: "#ffffff",
    text: "#141919",
    border: "#dbe5e2",
    primary: "#166d70",
    muted: "#536360",
    sent: "#ebefee",
    error: "#ac312c",
  },
};
const dark = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: "#171a19",
    card: "#0f0f0f",
    text: "#f4f5f5",
    border: "#334642",
    primary: "#80d5cf",
    muted: "#a9b6b4",
    sent: "#2c2c2c",
    error: "#ffaaa2",
  },
};

export function useAppearance() {
  return useColorScheme() === "dark" ? dark : light;
}

export function Loading({ label }: { label: string }) {
  const { colors } = useAppearance();
  return (
    <View
      style={common.center}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
    >
      <ActivityIndicator color={colors.primary} />
      <Text style={[common.body, { color: colors.muted }]}>{label}</Text>
    </View>
  );
}

export function Action({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [common.action, pressed && common.pressed]}
    >
      <Text style={{ fontSize: 16, fontWeight: "600", color: colors.primary }}>
        {label}
      </Text>
    </Pressable>
  );
}

export const common = StyleSheet.create({
  fill: { flex: 1 },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
    padding: 24,
  },
  action: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { fontSize: 16, lineHeight: 23, textAlign: "center" },
  pressed: { opacity: 0.55 },
});
