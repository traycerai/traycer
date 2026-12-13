import Feather from "@expo/vector-icons/Feather";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useState,
  useCallback,
} from "react";
import {
  Animated,
  Keyboard,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { common, useAppearance } from "./appearance";
import type { Panel } from "./navigation";
export type Icon = ComponentProps<typeof Feather>["name"];
export const icons: Record<Panel, Icon> = {
  bots: "cpu",
  artifacts: "copy",
  chats: "users",
  threads: "message-square",
  skills: "zap",
  terminals: "terminal",
  browsers: "globe",
  simulators: "smartphone",
  "git-diff": "git-branch",
  "pull-requests": "git-pull-request",
  "file-tree": "folder",
  sharing: "share-2",
  comments: "message-circle",
};
export const layout = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  line: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 46,
    paddingHorizontal: 12,
    gap: 10,
    borderRadius: 9,
  },
  caption: {
    fontSize: 11,
    letterSpacing: 0.65,
    textTransform: "uppercase",
    fontWeight: "500",
  },
  title: { fontSize: 16, fontWeight: "600", flexShrink: 1 },
  label: { fontSize: 14, lineHeight: 19 },
  sub: { fontSize: 12, lineHeight: 17 },
});
export function Button({
  icon,
  label,
  onPress,
  badge,
  disabled,
}: {
  icon: Icon;
  label: string;
  onPress: () => void;
  badge?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        common.action,
        { opacity: disabled ? 0.3 : pressed ? 0.5 : 1 },
      ]}
    >
      <Feather name={icon} size={18} color={colors.muted} />
      {badge && (
        <View
          style={{
            position: "absolute",
            right: 10,
            top: 9,
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: colors.notice,
          }}
        />
      )}
    </Pressable>
  );
}
export function Search({
  value,
  change,
  placeholder,
}: {
  value: string;
  change: (text: string) => void;
  placeholder: string;
}) {
  const { colors } = useAppearance();
  return (
    <View
      style={[
        layout.row,
        {
          margin: 10,
          borderRadius: 10,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          paddingHorizontal: 10,
        },
      ]}
    >
      <Feather name="search" size={16} color={colors.muted} />
      <TextInput
        accessibilityLabel={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        style={{ flex: 1, color: colors.text, fontSize: 14, minHeight: 42 }}
        value={value}
        onChangeText={change}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        clearButtonMode="while-editing"
        returnKeyType="search"
      />
    </View>
  );
}
export function age(date: number | undefined) {
  if (!date) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - date) / 60000));
  return minutes < 1
    ? "now"
    : minutes < 60
      ? minutes + "m"
      : minutes < 1440
        ? Math.floor(minutes / 60) + "h"
        : Math.floor(minutes / 1440) + "d";
}
export function Choices({
  title,
  options,
  close,
}: {
  title: string;
  options: readonly { title: string; icon: Icon; action: () => void }[];
  close: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View
        style={{
          flex: 1,
          justifyContent: "flex-end",
          backgroundColor: "#0007",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          onPress={close}
          style={StyleSheet.absoluteFill}
        />
        <SafeAreaView
          edges={["bottom", "left", "right"]}
          style={{
            maxHeight: "86%",
            backgroundColor: colors.card,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            paddingHorizontal: 12,
          }}
        >
          <View
            style={[
              layout.line,
              { justifyContent: "space-between", marginTop: 6 },
            ]}
          >
            <Text style={[layout.title, { color: colors.text }]}>{title}</Text>
            <Button label="Close" icon="x" onPress={close} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled">
            {options.map((row, index) => (
              <Pressable
                key={row.title + index}
                accessibilityRole="button"
                onPress={() => {
                  close();
                  row.action();
                }}
                style={({ pressed }) => [
                  layout.line,
                  pressed && { backgroundColor: colors.selected },
                ]}
              >
                <Feather name={row.icon} size={17} color={colors.muted} />
                <Text style={{ color: colors.text, fontSize: 15, flex: 1 }}>
                  {row.title}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}
export function Drawer({
  children,
  close,
  wide,
}: {
  children: ReactNode;
  close: () => void;
  wide: boolean;
}) {
  const { colors } = useAppearance();
  const width = useWindowDimensions().width * (wide ? 0.87 : 0.82);
  const [offset] = useState(() => new Animated.Value(-width));
  const reveal = useCallback(() => {
    Animated.spring(offset, {
      toValue: 0,
      useNativeDriver: true,
      overshootClamping: true,
      speed: 24,
    }).start();
  }, [offset]);
  function dismiss() {
    Animated.timing(offset, {
      toValue: -width,
      duration: 150,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) close();
    });
  }
  useEffect(() => {
    Keyboard.dismiss();
    reveal();
  }, [reveal]);
  const swipe = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) =>
      g.dx < -12 &&
      Math.abs(g.dy) < -g.dx * 0.55 &&
      (g.x0 > width - 32 || g.y0 > 200),
    onPanResponderMove: (_, g) => offset.setValue(Math.min(0, g.dx)),
    onPanResponderRelease: (_, g) => {
      if (g.dx < -width * 0.28 || g.vx < -0.65) dismiss();
      else reveal();
    },
    onPanResponderTerminate: reveal,
  });
  return (
    <Modal transparent visible onRequestClose={dismiss} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: "#0007" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close drawer"
          onPress={dismiss}
          style={StyleSheet.absoluteFill}
        />
        <Animated.View
          {...swipe.panHandlers}
          style={{
            width,
            flex: 1,
            transform: [{ translateX: offset }],
            borderRightWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            backgroundColor: colors.background,
          }}
        >
          <SafeAreaView style={common.fill}>{children}</SafeAreaView>
        </Animated.View>
      </View>
    </Modal>
  );
}
