import Feather from "@expo/vector-icons/Feather";
import {
  GlassView,
  isLiquidGlassAvailable,
  isGlassEffectAPIAvailable,
} from "expo-glass-effect";
import { LinearGradient } from "expo-linear-gradient";
import { selectionAsync } from "expo-haptics";
import { SymbolView, type SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import {
  ActionSheetIOS,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { Chat, Task } from "../../client";
import { Mascot } from "../Mascot";
import type { Icon } from "../parts";
import { useAppearance } from "../appearance";

const glass =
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
  return Platform.OS === "ios" ? (
    <SymbolView
      name={name}
      weight="medium"
      size={size}
      tintColor={color}
      style={{ width: size, height: size }}
    />
  ) : (
    <Feather name={fallback} size={size} color={color} />
  );
}
export function selection() {
  if (Platform.OS === "ios") void selectionAsync().catch(() => undefined);
}

export function nativeActions(
  title: string,
  actions: readonly { title: string; action: () => void }[],
  dark: boolean,
) {
  Keyboard.dismiss();
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title,
      options: [...actions.map((item) => item.title), "Cancel"],
      cancelButtonIndex: actions.length,
      userInterfaceStyle: dark ? "dark" : "light",
    },
    (index) => actions[index]?.action(),
  );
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

export function ChatBar({
  chat,
  task,
  measure,
  sidebar,
  badge,
  panels,
  tabs,
  edit,
  children,
}: {
  chat: Chat;
  task: Task;
  measure: (height: number) => void;
  sidebar: () => void;
  badge: boolean;
  panels: () => void;
  tabs: () => void;
  edit: () => void;
  children: ReactNode;
}) {
  const { colors, dark } = useAppearance();
  const background = dark ? colors.background : colors.card;
  return (
    <View
      pointerEvents="box-none"
      style={styles.layer}
      accessibilityViewIsModal={!!children}
      onAccessibilityEscape={children ? tabs : undefined}
    >
      {children ? (
        <Pressable
          accessibilityLabel="Dismiss switcher"
          accessibilityRole="button"
          style={[StyleSheet.absoluteFill, { backgroundColor: "#0003" }]}
          onPress={tabs}
        />
      ) : null}
      <View
        pointerEvents="box-none"
        style={styles.header}
        onLayout={(e) => measure(e.nativeEvent.layout.height)}
      >
        <LinearGradient
          pointerEvents="none"
          colors={[background, background + "ef", background + "00"]}
          locations={[0, 0.75, 1]}
          style={StyleSheet.absoluteFill}
        />
        <Surface style={styles.pair}>
          <Control
            label="Tasks and factories"
            symbol="sidebar.left"
            icon="menu"
            press={sidebar}
            badge={badge}
          />
        </Surface>
        <View style={styles.center} pointerEvents="box-none">
          <Surface style={styles.capsule} interactive>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={chat.title + ", switch bots, " + task.title}
              accessibilityState={{ expanded: !!children }}
              accessibilityHint="Hold for chat settings"
              style={({ pressed }) => [styles.identity, pressed && styles.dim]}
              onPress={() => {
                selection();
                tabs();
              }}
              onLongPress={() => {
                selection();
                edit();
              }}
            >
              <Mascot chat={chat} />
              <View style={styles.names}>
                <Text
                  style={[styles.title, { color: colors.text }]}
                  numberOfLines={1}
                >
                  {chat.title}
                </Text>
                <Text
                  style={[styles.sub, { color: colors.muted }]}
                  numberOfLines={1}
                >
                  {task.title}
                </Text>
              </View>
              <Glyph
                name={children ? "chevron.up" : "chevron.down"}
                fallback={children ? "chevron-up" : "chevron-down"}
                size={10}
                color={colors.muted}
              />
            </Pressable>
          </Surface>
        </View>
        <Surface style={styles.pair}>
          <Control
            label="In this task"
            symbol="ellipsis"
            icon="more-horizontal"
            press={panels}
          />
        </Surface>
      </View>
      {children ? (
        <View pointerEvents="box-none" style={styles.dropdown}>
          {children}
        </View>
      ) : null}
    </View>
  );
}
// Each side button takes the same space, so the dropdown shares both
// edges with the title even when its text or the screen width changes.
const inset = 15;
const gap = 7;
const buttonSize = 44;
const fadeHeight = 22;
const styles = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, zIndex: 2 },
  dropdown: {
    marginTop: 6 - fadeHeight,
    marginHorizontal: inset + buttonSize + gap,
    flexShrink: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap,
    paddingHorizontal: inset,
    paddingTop: 3,
    paddingBottom: fadeHeight,
  },
  pair: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 24,
    paddingHorizontal: 1,
  },
  hit: {
    width: buttonSize - 2,
    height: buttonSize,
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
  center: { flex: 1, alignItems: "center" },
  capsule: { width: "100%", borderRadius: 26 },
  identity: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 5,
    minHeight: 48,
  },
  names: { alignItems: "center", flexShrink: 1, maxWidth: "100%" },
  title: { fontSize: 16, fontWeight: "600", letterSpacing: -0.3 },
  sub: { fontSize: 12, letterSpacing: -0.1 },
});
