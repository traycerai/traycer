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
import type { Chat } from "../../client";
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
  sidebar,
  notifications,
  badge,
  panels,
  more,
  tabs,
  edit,
}: {
  chat: Chat;
  sidebar: () => void;
  notifications: () => void;
  badge: boolean;
  panels: () => void;
  more: () => void;
  tabs: () => void;
  edit: () => void;
}) {
  const { colors } = useAppearance();
  const [name, ...rest] = chat.title.split(" - ");
  const subtitle = rest.join(" - ");
  return (
    <View style={styles.header}>
      <Surface style={styles.pair}>
        <Control
          label="Tasks and factories"
          symbol="sidebar.left"
          icon="menu"
          press={sidebar}
        />
        <Control
          label="Notifications"
          symbol="bell"
          icon="bell"
          press={notifications}
          badge={badge}
        />
      </Surface>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={chat.title + ", open tabs"}
        style={({ pressed }) => [styles.identity, pressed && styles.dim]}
        onPress={tabs}
        onLongPress={() => {
          selection();
          edit();
        }}
      >
        <View style={styles.name}>
          <Mascot chat={chat} />
          <Text
            style={[styles.title, { color: colors.text }]}
            numberOfLines={1}
          >
            {name || chat.title}
          </Text>
          <Glyph
            name="chevron.down"
            fallback="chevron-down"
            size={11}
            color={colors.muted}
          />
        </View>
        {!!subtitle && (
          <Text style={[styles.sub, { color: colors.muted }]} numberOfLines={1}>
            {subtitle}
          </Text>
        )}
      </Pressable>
      <Surface style={styles.pair}>
        <Control
          label="In this task"
          symbol="list.bullet"
          icon="list"
          press={panels}
        />
        <Control
          label="More"
          symbol="ellipsis"
          icon="more-horizontal"
          press={more}
        />
      </Surface>
    </View>
  );
}
const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 12,
    paddingTop: 3,
    paddingBottom: 9,
  },
  pair: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 24,
    paddingHorizontal: 2,
  },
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
  identity: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    gap: 1,
  },
  name: {
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  title: {
    fontSize: 17,
    letterSpacing: -0.4,
    fontWeight: "600",
    flexShrink: 1,
  },
  sub: {
    fontSize: 12,
    letterSpacing: -0.1,
    textAlign: "center",
    maxWidth: "100%",
  },
});
