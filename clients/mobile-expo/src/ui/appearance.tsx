import { useSyncExternalStore } from "react";
import * as SecureStore from "expo-secure-store";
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
    background: "#fafafa",
    card: "#ffffff",
    text: "#171717",
    border: "#e6e6e6",
    primary: "#171717",
    muted: "#707070",
    sent: "#efefef",
    error: "#b42318",
    surface: "#f4f4f4",
    selected: "#eaeaea",
    notice: "#94600b",
    success: "#248241",
  },
};
const dark = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: "#0a0a0a",
    card: "#171717",
    text: "#f5f5f5",
    border: "#2e2e2e",
    primary: "#f5f5f5",
    muted: "#a3a3a3",
    sent: "#262626",
    error: "#ff9691",
    surface: "#171717",
    selected: "#242424",
    notice: "#e9b64f",
    success: "#7cca78",
  },
};
const black = {
  ...dark,
  colors: {
    ...dark.colors,
    background: "#000000",
    card: "#1a1a1a",
    text: "#ededed",
    primary: "#ededed",
    border: "#292929",
    muted: "#a0a0a0",
    sent: "#1f1f1f",
    surface: "#101010",
    selected: "#1f1f1f",
  },
};
type Mode = "light" | "dark" | "system";
type Palette = "neutral" | "amoled";
function stored(key: string) {
  try {
    return SecureStore.getItem(key);
  } catch {
    return null;
  }
}
const saved = stored("lab.colorMode");
let mode: Mode = saved === "light" || saved === "dark" ? saved : "system";
let palette: Palette =
  stored("lab.palette") === "amoled" ? "amoled" : "neutral";
const subscribers = new Set<() => void>();
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
function persist(key: string, value: string) {
  for (const fn of subscribers) fn();
  void SecureStore.setItemAsync(key, value).catch(() => undefined);
}
export function setColorMode(value: Mode) {
  mode = value;
  persist("lab.colorMode", value);
}
export function setPalette(value: Palette) {
  palette = value;
  persist("lab.palette", value);
}
export function useColorMode() {
  return useSyncExternalStore(subscribe, () => mode);
}
export function usePalette() {
  return useSyncExternalStore(subscribe, () => palette);
}
export function useAppearance() {
  const system = useColorScheme();
  const preference = useColorMode();
  const preset = usePalette();
  return (preference === "system" ? system : preference) === "dark"
    ? preset === "amoled"
      ? black
      : dark
    : light;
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

const startPageKey = "lab.startPage";
const flags = stored(startPageKey);
let startPage = { greeting: flags?.[0] !== "0", history: flags?.[1] !== "0" };
export function useStartPage() {
  return useSyncExternalStore(subscribe, () => startPage);
}
export function setStartPage(key: keyof typeof startPage, enabled: boolean) {
  startPage = { ...startPage, [key]: enabled };
  persist(
    startPageKey,
    (startPage.greeting ? "1" : "0") + (startPage.history ? "1" : "0"),
  );
}
