import {
  createContext,
  type ReactNode,
  use,
  useSyncExternalStore,
} from "react";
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
import {
  type AppTheme,
  type OwnThemes,
  useTheme,
} from "./settings/app/theme/current";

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
    sheet: "#f6f6f6",
    row: "#ffffff",
    fill: "#7676801f",
    accent: "#006bff",
    onAccent: "#ffffff",
    onPrimary: "#ffffff",
    danger: "#d92d20",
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
    sheet: "#141414",
    row: "#212121",
    fill: "#7676803d",
    accent: "#4d9fff",
    onAccent: "#0a0a0a",
    onPrimary: "#0a0a0a",
    danger: "#ff453a",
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
    sheet: "#0d0d0d",
    row: "#1a1a1a",
    onPrimary: "#000000",
  },
};
const own: OwnThemes = { light, dark, amoled: black };

type Mode = "light" | "dark" | "system";
function savedMode(): Mode {
  try {
    const saved = SecureStore.getItem("lab.colorMode");
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}
let mode = savedMode();
const subscribers = new Set<() => void>();
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
export function setColorMode(value: Mode) {
  mode = value;
  for (const listener of subscribers) listener();
  void SecureStore.setItemAsync("lab.colorMode", value).catch(() => undefined);
}
export function useColorMode() {
  return useSyncExternalStore(subscribe, () => mode);
}

const AppearanceContext = createContext<AppTheme>(light);
/** Works the theme out once for the whole app, which reads it at every text. */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const preference = useColorMode();
  const theme = useTheme(
    (preference === "system" ? system : preference) === "dark",
    own,
  );
  return <AppearanceContext value={theme}>{children}</AppearanceContext>;
}
export function useAppearance(): AppTheme {
  return use(AppearanceContext);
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

/** The system text styles, in the system font. `AppText` applies them. */
export const type = StyleSheet.create({
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: "700" },
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 22 },
  callout: { fontSize: 16, lineHeight: 21 },
  subhead: { fontSize: 15, lineHeight: 20 },
  footnote: { fontSize: 13, lineHeight: 18 },
  caption: { fontSize: 12, lineHeight: 16 },
});
