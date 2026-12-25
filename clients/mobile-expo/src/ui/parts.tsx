import Feather from "@expo/vector-icons/Feather";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useState,
  useMemo,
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
export * from "./shell/controls";
export * from "./shell/menu";
export * from "./shell/rows";
export { toast } from "./shell/toast";
export type { MenuItem } from "./shell/bar";
export type Icon = ComponentProps<typeof Feather>["name"];
export const icons: Record<Panel, Icon> = {
  bots: "cpu",
  artifacts: "copy",
  chats: "users",
  threads: "message-square",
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
                accessibilityLabel={row.title}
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
// The list stays in place. Translate the entire foreground, including its
// safe areas, without resizing the conversation or changing its scroll offset.
export function Drawer({
  open,
  enabled,
  show,
  sidebar,
  children,
}: {
  open: boolean;
  enabled: boolean;
  show: (dialog: "sidebar" | null) => void;
  sidebar: ReactNode;
  children: ReactNode;
}) {
  const { colors, dark } = useAppearance();
  const width = useWindowDimensions().width * 0.88;
  const [progress] = useState(() => new Animated.Value(0));
  const [retained, retain] = useState(false);
  const [dragging, drag] = useState(false);
  const visible = open || dragging || retained;
  useEffect(() => {
    if (open || dragging) Keyboard.dismiss();
    if (dragging) return;
    if (!visible) {
      progress.setValue(0);
      return;
    }
    const motion = Animated.spring(progress, {
      toValue: open ? 1 : 0,
      useNativeDriver: true,
      overshootClamping: true,
      speed: 24,
      bounciness: 0,
    });
    motion.start(({ finished }) => {
      if (finished) retain(open);
    });
    return () => motion.stop();
  }, [open, dragging, visible, progress]);

  const handlers = useMemo(() => {
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => {
        // x0 isn't populated until the gesture is granted.
        const start = g.moveX - g.dx;
        return (
          enabled &&
          g.numberActiveTouches === 1 &&
          Math.abs(g.dy) < Math.abs(g.dx) * 0.5 &&
          (open ? g.dx < -8 : start < 24 && g.dx > 8)
        );
      },
      onPanResponderGrant: () => {
        progress.stopAnimation();
        retain(true);
        drag(true);
      },
      onPanResponderMove: (_, g) => {
        const fraction = (open ? 1 : 0) + g.dx / width;
        progress.setValue(Math.min(1, Math.max(0, fraction)));
      },
      onPanResponderRelease: (_, g) => {
        const fraction = (open ? 1 : 0) + g.dx / width;
        const reveal =
          Math.abs(g.vx) > 0.65 ? g.vx > 0 : fraction > (open ? 0.68 : 0.32);
        drag(false);
        show(reveal ? "sidebar" : null);
      },
      onPanResponderTerminate: () => drag(false),
    }).panHandlers;
  }, [enabled, open, progress, show, width]);

  return (
    <View
      style={[
        common.fill,
        {
          backgroundColor: dark ? colors.card : colors.background,
          overflow: "hidden",
        },
      ]}
      {...handlers}
    >
      {visible && (
        <SafeAreaView
          pointerEvents={open ? "auto" : "none"}
          style={{ position: "absolute", left: 0, top: 0, bottom: 0, width }}
        >
          {sidebar}
        </SafeAreaView>
      )}
      <Animated.View
        style={[
          common.fill,
          {
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, width],
                }),
              },
            ],
          },
          visible && {
            shadowColor: "#000",
            shadowOffset: { width: -3, height: 0 },
            shadowRadius: 12,
            shadowOpacity: dark ? 0.4 : 0.14,
            backgroundColor: colors.background,
            borderTopLeftRadius: 52,
            borderBottomLeftRadius: 52,
            borderCurve: "continuous",
          },
        ]}
      >
        <View
          style={[
            common.fill,
            visible && {
              overflow: "hidden",
              borderCurve: "continuous",
              borderTopLeftRadius: 52,
              borderBottomLeftRadius: 52,
            },
          ]}
        >
          <View
            style={common.fill}
            pointerEvents={visible ? "none" : "auto"}
            accessibilityElementsHidden={visible}
            importantForAccessibility={visible ? "no-hide-descendants" : "auto"}
          >
            {children}
          </View>
          {visible && (
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: dark ? "#0007" : "#0003",
                  opacity: progress,
                  borderColor: dark ? "#ffffff36" : "#0001",
                  borderWidth: StyleSheet.hairlineWidth,
                  borderTopLeftRadius: 52,
                  borderBottomLeftRadius: 52,
                  borderCurve: "continuous",
                },
              ]}
            >
              <Pressable
                style={common.fill}
                accessibilityRole="button"
                accessibilityLabel="Close drawer"
                onPress={() => show(null)}
              />
            </Animated.View>
          )}
        </View>
      </Animated.View>
    </View>
  );
}
