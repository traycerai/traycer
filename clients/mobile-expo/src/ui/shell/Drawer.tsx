import {
  Activity,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import {
  Keyboard,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import {
  GestureDetector,
  usePanGesture,
  useSimultaneousGestures,
} from "react-native-gesture-handler";
import Animated, {
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  mobileSidebarFits,
  mobileSidebarStartsOpen,
} from "@/lib/layout/mobile-layout-form";
import { common, useAppearance } from "../appearance";
import { Guard } from "./Guard";

// The reference's numbers for the same gesture.
const EDGE = 32;
const START = 15;
const ABANDON = 14;
const FLING = 500;
const COMMIT = 1 / 3;
const SPRING = {
  mass: 1,
  stiffness: 380,
  damping: 40,
  overshootClamping: true,
};

const SIDEBAR_WIDTH = 320;
const PANE_MIN_WIDTH = 384;

/**
 * - `drawer`: the list slides the page aside, as on an upright phone.
 * - `docked`: the list sits beside the page, where both fit.
 * - `docked-open`: the same, on a screen so wide that the list starts open.
 */
export type DrawerForm = "drawer" | "docked" | "docked-open";
export function useDrawerForm(): DrawerForm {
  const { width, height } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const screen = {
    contentWidth: width - left - right,
    portrait: height > width,
  };
  if (mobileSidebarStartsOpen(screen)) return "docked-open";
  return mobileSidebarFits({ ...screen, openTiles: 1 }) ? "docked" : "drawer";
}

interface DrawerProps {
  open: boolean;
  onOpen: (open: boolean) => void;
  /** False while a screen is pushed over the page, whose own swipe goes back. */
  swipe: boolean;
  /** What a swipe in from the left edge does in place of pulling the list. */
  onLeftEdge: (() => void) | null;
  /** A swipe in from the right edge. */
  onRightEdge: (() => void) | null;
  sidebar: ReactNode;
  children: ReactNode;
}
export function Drawer(props: DrawerProps) {
  const sidebar = <Guard name="The task list">{props.sidebar}</Guard>;
  return useDrawerForm() !== "drawer" ? (
    <Docked {...props} sidebar={sidebar} />
  ) : (
    <Sliding {...props} sidebar={sidebar} />
  );
}

function Docked({ open, sidebar, children }: DrawerProps) {
  const { colors } = useAppearance();
  const { left, right } = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const room = width - left - right - PANE_MIN_WIDTH;
  return (
    <View style={[common.fill, { flexDirection: "row" }]}>
      <Activity mode={open ? "visible" : "hidden"}>
        <View
          style={{
            width: Math.min(SIDEBAR_WIDTH, room) + left,
            backgroundColor: colors.sheet,
            borderRightWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
          }}
        >
          {sidebar}
        </View>
      </Activity>
      <View style={common.fill}>{children}</View>
    </View>
  );
}

function Sliding({
  open,
  onOpen,
  swipe,
  onLeftEdge,
  onRightEdge,
  sidebar,
  children,
}: DrawerProps) {
  const { colors, dark } = useAppearance();
  const window = useWindowDimensions();
  const width = Math.min(window.width * 0.84, 360);
  const still = useReducedMotion();
  const progress = useSharedValue(open ? 1 : 0);
  const start = useSharedValue(0);
  const target = useSharedValue(open ? 1 : 0);
  // The list stays mounted but idle behind a closed drawer, so a swipe finds it
  // drawn, and nothing in it holds a subscription meanwhile.
  const [shown, setShown] = useState(open);

  const settle = useCallback(
    (to: number, velocity: number) => {
      "worklet";
      target.value = to;
      progress.value = still
        ? withTiming(to, { duration: 0 })
        : withSpring(to, { ...SPRING, velocity });
    },
    [progress, target, still],
  );
  useEffect(() => {
    if (open) {
      setShown(true);
      Keyboard.dismiss();
    }
    // A swipe has settled itself, at the finger's own speed.
    const to = open ? 1 : 0;
    if (target.value !== to) settle(to, 0);
  }, [open, settle, target]);
  useAnimatedReaction(
    () => progress.value > 0,
    (moved, before) => {
      if (before !== null && moved !== before) scheduleOnRN(setShown, moved);
    },
    [],
  );
  const begin = useCallback(() => {
    setShown(true);
    Keyboard.dismiss();
  }, []);

  const drag = usePanGesture({
    enabled: open || (swipe && onLeftEdge === null),
    hitSlop: open ? undefined : { left: 0, width: EDGE },
    activeOffsetX: open ? -START : START,
    failOffsetX: open ? ABANDON : -ABANDON,
    failOffsetY: [-ABANDON, ABANDON],
    onActivate: () => {
      "worklet";
      start.value = progress.value;
      scheduleOnRN(begin);
    },
    onUpdate: (event) => {
      "worklet";
      const next = start.value + event.translationX / width;
      progress.value = Math.min(1, Math.max(0, next));
    },
    onDeactivate: (event) => {
      "worklet";
      const { velocityX } = event;
      const reveal =
        Math.abs(velocityX) > FLING
          ? velocityX > 0
          : progress.value > (start.value > 0.5 ? 1 - COMMIT : COMMIT);
      settle(reveal ? 1 : 0, velocityX / width);
      scheduleOnRN(onOpen, reveal);
    },
  });
  const fromLeft = usePanGesture({
    enabled: !open && swipe && onLeftEdge !== null,
    hitSlop: { left: 0, width: EDGE },
    activeOffsetX: START,
    failOffsetX: -ABANDON,
    failOffsetY: [-ABANDON, ABANDON],
    onActivate: () => {
      "worklet";
      if (onLeftEdge) scheduleOnRN(onLeftEdge);
    },
  });
  const fromRight = usePanGesture({
    enabled: !open && swipe && onRightEdge !== null,
    hitSlop: { right: 0, width: EDGE },
    activeOffsetX: -START,
    failOffsetX: ABANDON,
    failOffsetY: [-ABANDON, ABANDON],
    onActivate: () => {
      "worklet";
      if (onRightEdge) scheduleOnRN(onRightEdge);
    },
  });
  const gesture = useSimultaneousGestures(drag, fromLeft, fromRight);

  const page = useAnimatedStyle(() => {
    const radius = progress.value > 0 ? 44 : 0;
    return {
      transform: [{ translateX: progress.value * width }],
      borderTopLeftRadius: radius,
      borderBottomLeftRadius: radius,
    };
  });
  const list = useAnimatedStyle(() => ({
    transform: [{ translateX: (progress.value - 1) * width * 0.25 }],
  }));

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={[common.fill, { backgroundColor: colors.sheet }]}
        onAccessibilityEscape={open ? () => onOpen(false) : undefined}
      >
        <Animated.View
          pointerEvents={open ? "auto" : "none"}
          accessibilityElementsHidden={!open}
          style={[styles.list, { width }, list]}
        >
          <Activity mode={shown ? "visible" : "hidden"}>{sidebar}</Activity>
        </Animated.View>
        <Animated.View
          style={[
            common.fill,
            styles.page,
            { backgroundColor: colors.background },
            page,
          ]}
        >
          <View
            style={common.fill}
            accessibilityElementsHidden={open}
            importantForAccessibility={open ? "no-hide-descendants" : "auto"}
          >
            {children}
          </View>
          <Shade progress={progress} dark={dark} open={open} onOpen={onOpen} />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

function Shade({
  progress,
  dark,
  open,
  onOpen,
}: {
  progress: SharedValue<number>;
  dark: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const shade = useAnimatedStyle(() => ({ opacity: progress.value }));
  return (
    <Animated.View
      pointerEvents={open ? "auto" : "none"}
      style={[
        StyleSheet.absoluteFill,
        styles.shade,
        {
          backgroundColor: dark ? "#ffffff0d" : "#00000014",
          borderColor: dark ? "#ffffff2e" : "#0000001f",
        },
        shade,
      ]}
    >
      <Pressable
        style={common.fill}
        accessibilityRole="button"
        accessibilityLabel="Close the task list"
        onPress={() => onOpen(false)}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  list: { position: "absolute", left: 0, top: 0, bottom: 0 },
  page: { overflow: "hidden", borderCurve: "continuous" },
  shade: {
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: 44,
    borderBottomLeftRadius: 44,
    borderCurve: "continuous",
  },
});
