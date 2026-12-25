import { useCallback, useEffect } from "react";
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { scheduleOnRN } from "react-native-worklets";
import { notificationBody } from "@/lib/notifications/reply-body";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { useAppearance } from "../../appearance";
import { AppText } from "../../parts";
import { NoticeFace } from "../NoticeRow";

const STAYS_MS = 5_000;
const HIDDEN = -220;
const SPRING = { mass: 1, stiffness: 320, damping: 32 };

/** The notices that arrived together. */
export interface Arrived {
  readonly id: number;
  readonly rows: readonly MergedNotificationRow[];
}

/** Drops in from the top over whatever is in front, as the phone's own do. */
export function Banner({
  arrived,
  onOpen,
  onGone,
}: {
  arrived: Arrived;
  onOpen: () => void;
  /** Has to stay the same function: a new one starts the banner over. */
  onGone: (id: number) => void;
}) {
  const { colors } = useAppearance();
  const { top } = useSafeAreaInsets();
  const offset = useSharedValue(HIDDEN);
  const [first] = arrived.rows;
  const single = arrived.rows.length === 1;
  const reply = useAgentActivityStore((state) =>
    notificationBody(first, state.byHost),
  );
  const title = single ? first.title : "Traycer";
  const body = single ? reply : `${arrived.rows.length} new notifications`;

  const { id } = arrived;
  const leave = useCallback(() => {
    offset.set(
      withTiming(HIDDEN, { duration: 180 }, (finished) => {
        "worklet";
        if (finished) scheduleOnRN(onGone, id);
      }),
    );
  }, [offset, onGone, id]);
  useEffect(() => {
    offset.set(withSpring(0, SPRING));
    const timer = setTimeout(leave, STAYS_MS);
    return () => clearTimeout(timer);
  }, [leave, offset]);
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${title}, ${body}`);
  }, [title, body]);

  const drag = usePanGesture({
    activeOffsetY: [-6, 6],
    onUpdate: (event) => {
      "worklet";
      const { translationY } = event;
      offset.set(translationY < 0 ? translationY : translationY / 6);
    },
    onDeactivate: (event) => {
      "worklet";
      if (event.translationY < -24 || event.velocityY < -400)
        scheduleOnRN(leave);
      else offset.set(withSpring(0, SPRING));
    },
  });
  const moved = useAnimatedStyle(() => ({
    transform: [{ translateY: offset.get() }],
  }));

  const card = (
    <View
      pointerEvents="box-none"
      style={[styles.place, { paddingTop: top + 6 }]}
    >
      <GestureDetector gesture={drag}>
        <Animated.View style={[styles.width, moved]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${body}`}
            accessibilityActions={[{ name: "dismiss", label: "Dismiss" }]}
            onAccessibilityAction={leave}
            onPress={() => {
              leave();
              onOpen();
            }}
            style={[
              styles.card,
              { backgroundColor: colors.row, borderColor: colors.border },
            ]}
          >
            <NoticeFace row={first} />
            <View style={styles.words}>
              <AppText kind="subhead" weight="600" numberOfLines={1}>
                {title}
              </AppText>
              <AppText kind="footnote" tone="muted" numberOfLines={2}>
                {body}
              </AppText>
            </View>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </View>
  );
  return Platform.OS === "ios" ? (
    <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
      {card}
    </FullWindowOverlay>
  ) : (
    card
  );
}

const styles = StyleSheet.create({
  place: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    paddingHorizontal: 10,
  },
  width: { width: "100%", maxWidth: 480 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 64,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 24,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 22,
    shadowOpacity: 0.2,
    elevation: 8,
  },
  words: { flex: 1, gap: 1 },
});
