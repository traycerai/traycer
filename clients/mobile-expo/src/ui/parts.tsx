import Feather from "@expo/vector-icons/Feather";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useState,
  useMemo,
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
    fontFamily: "Figtree_500Medium",
  },
  title: { fontSize: 16, fontFamily: "Figtree_600SemiBold", flexShrink: 1 },
  label: { fontFamily: "Figtree_400Regular", fontSize: 14, lineHeight: 19 },
  sub: { fontFamily: "Figtree_400Regular", fontSize: 12, lineHeight: 17 },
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
const sidebarRatio = 0.87;
function settle(progress: Animated.Value, opened: boolean, close: () => void) {
  Animated.spring(progress, {
    toValue: opened ? 1 : 0,
    useNativeDriver: true,
    overshootClamping: true,
    speed: 24,
    bounciness: 0,
  }).start(({ finished }) => {
    if (finished && !opened) close();
  });
}

export function useDrawerGesture(
  open: boolean,
  pulling: boolean,
  hasTask: boolean,
  show: (dialog: "sidebar" | "task" | "pull" | "pullTask" | null) => void,
) {
  const screen = useWindowDimensions().width;
  const width = screen * sidebarRatio;
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (pulling) return;
    if (open) settle(progress, true, () => show(null));
    else progress.setValue(0);
  }, [open, pulling, progress, show]);
  const handlers = useMemo(() => {
    const cancel = () => settle(progress, false, () => show(null));
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => {
        // PanResponder sets x0 only after granting the gesture. Before that
        // moveX and dx describe the finger's position and total travel.
        const start = g.moveX - g.dx;
        return (
          g.numberActiveTouches === 1 &&
          Math.abs(g.dy) < Math.abs(g.dx) * 0.5 &&
          ((start < 24 && g.dx > 8) ||
            (hasTask && start > screen - 24 && g.dx < -8))
        );
      },
      onPanResponderGrant: (_, g) =>
        show(g.x0 < screen / 2 ? "pull" : "pullTask"),
      onPanResponderMove: (_, g) => {
        const delta = g.x0 < screen / 2 ? g.dx : -g.dx;
        progress.setValue(Math.min(1, Math.max(0, delta / width)));
      },
      onPanResponderRelease: (_, g) => {
        const direction = g.x0 < screen / 2 ? 1 : -1;
        const speed = g.vx * direction;
        if (speed > 0.65 || (speed > -0.65 && g.dx * direction > width * 0.32))
          show(direction === 1 ? "sidebar" : "task");
        else cancel();
      },
      onPanResponderTerminate: cancel,
    }).panHandlers;
  }, [width, screen, hasTask, progress, show]);
  return { handlers, progress };
}

export function Drawer({
  children,
  close,
  progress,
  right,
}: {
  children: ReactNode;
  close: () => void;
  progress: Animated.Value;
  right?: boolean;
}) {
  const { colors, dark } = useAppearance();
  const side = right ? 1 : -1;
  const width = useWindowDimensions().width * sidebarRatio;
  const reveal = useCallback(
    () => settle(progress, true, () => {}),
    [progress],
  );
  function dismiss() {
    settle(progress, false, close);
  }
  useEffect(() => {
    Keyboard.dismiss();
  }, []);
  const swipe = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) =>
      g.dx * side > 10 && Math.abs(g.dy) < g.dx * side * 0.55,
    onPanResponderMove: (_, g) =>
      progress.setValue(Math.min(1, Math.max(0, 1 - (side * g.dx) / width))),
    onPanResponderRelease: (_, g) => {
      if (
        side * g.vx > 0.65 ||
        (side * g.dx > width * 0.32 && side * g.vx > -0.65)
      )
        dismiss();
      else reveal();
    },
    onPanResponderTerminate: reveal,
  });
  return (
    <View
      accessibilityViewIsModal
      style={StyleSheet.absoluteFill}
      {...swipe.panHandlers}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: "#0007", opacity: progress },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close drawer"
          onPress={dismiss}
          style={[
            StyleSheet.absoluteFill,
            !right ? { left: width } : { right: width },
          ]}
        />
      </Animated.View>
      <Animated.View
        style={{
          width,
          flex: 1,
          transform: [
            {
              translateX: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [side * width, 0],
              }),
            },
          ],
          alignSelf: !right ? "flex-start" : "flex-end",
          borderTopRightRadius: !right ? 32 : 0,
          borderBottomRightRadius: !right ? 32 : 0,
          borderTopLeftRadius: !right ? 0 : 32,
          borderBottomLeftRadius: !right ? 0 : 32,
          borderCurve: "continuous",
          overflow: "hidden",
          backgroundColor: dark ? colors.background : colors.card,
        }}
      >
        <SafeAreaView style={common.fill}>{children}</SafeAreaView>
      </Animated.View>
    </View>
  );
}
