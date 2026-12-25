import {
  Children,
  Fragment,
  isValidElement,
  type ReactNode,
  useEffect,
  useRef,
} from "react";
import {
  Pressable,
  StyleSheet,
  Switch,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { SFSymbol } from "expo-symbols";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useAppearance } from "../appearance";
import { AppText, haptic, Symbol, type Tone } from "./controls";

/** A rounded group of rows, as in the Settings app. Dividers are drawn for you. */
export function Group({
  title,
  footer,
  children,
  style,
}: {
  title?: string;
  footer?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useAppearance();
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={[styles.group, style]}>
      {title && (
        <AppText
          kind="footnote"
          tone="muted"
          accessibilityRole="header"
          style={styles.groupTitle}
        >
          {title}
        </AppText>
      )}
      <View style={[styles.card, { backgroundColor: colors.row }]}>
        {rows.map((row, index) => (
          <Fragment key={row.key}>
            {index > 0 && (
              <View
                style={[styles.divider, { backgroundColor: colors.border }]}
              />
            )}
            {row}
          </Fragment>
        ))}
      </View>
      {footer && (
        <AppText kind="footnote" tone="muted" style={styles.groupFooter}>
          {footer}
        </AppText>
      )}
    </View>
  );
}

export interface RowProps {
  title: string;
  subtitle?: string;
  symbol?: SFSymbol;
  /** Drawn in place of `symbol`, as for an avatar. */
  leading?: ReactNode;
  /** The current value, on the right. */
  value?: string;
  /**
   * `chevron` opens another screen, `check` is the chosen one of several.
   * Anything else is drawn as given.
   */
  trailing?: "chevron" | "check" | ReactNode;
  /** Makes the row a switch. */
  toggle?: { on: boolean; onChange: (on: boolean) => void };
  tone?: Tone;
  selected?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
}
export function Row({
  title,
  subtitle,
  symbol,
  leading,
  value,
  trailing,
  toggle,
  tone,
  selected,
  disabled,
  onPress,
  onLongPress,
}: RowProps) {
  const { colors } = useAppearance();
  const body = (
    <>
      {leading ??
        (symbol && (
          <Symbol
            name={symbol}
            size={19}
            color={colors[tone ?? "muted"]}
            withText
          />
        ))}
      <View style={styles.words}>
        <AppText kind="body" tone={tone}>
          {title}
        </AppText>
        {subtitle && (
          <AppText kind="footnote" tone="muted">
            {subtitle}
          </AppText>
        )}
      </View>
      {value && (
        <AppText
          kind="body"
          tone="muted"
          numberOfLines={1}
          style={styles.value}
        >
          {value}
        </AppText>
      )}
      {toggle ? (
        <Switch
          accessibilityLabel={title}
          value={toggle.on}
          onValueChange={toggle.onChange}
          disabled={disabled}
          trackColor={{ true: colors.success }}
        />
      ) : trailing === "chevron" ? (
        <Symbol
          name="chevron.right"
          size={13}
          weight="semibold"
          color={colors.muted}
        />
      ) : trailing === "check" ? (
        <Symbol
          name="checkmark"
          size={16}
          weight="semibold"
          color={colors.accent}
        />
      ) : (
        trailing
      )}
    </>
  );
  if (!onPress && !onLongPress)
    return <View style={[styles.row, disabled && styles.off]}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, subtitle, value].filter(Boolean).join(", ")}
      accessibilityState={{
        disabled: !!disabled,
        selected: selected || trailing === "check",
      }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.row,
        disabled && styles.off,
        (pressed || selected) && { backgroundColor: colors.selected },
      ]}
    >
      {body}
    </Pressable>
  );
}

export interface SwipeAction {
  title: string;
  symbol: SFSymbol;
  destructive?: boolean;
  onPress: () => void;
}
let openRow: SwipeableMethods | null = null;
/**
 * Actions under a row. Only one row is open at a time. Swipes are invisible to
 * VoiceOver, so spread `swipeAccessibility` on the row's pressable too.
 */
export function SwipeRow({
  leading,
  trailing,
  children,
}: {
  leading?: readonly SwipeAction[];
  trailing?: readonly SwipeAction[];
  children: ReactNode;
}) {
  const ref = useRef<SwipeableMethods>(null);
  useEffect(() => {
    const row = ref.current;
    return () => {
      if (openRow === row) openRow = null;
    };
  }, []);
  const actions = (
    list: readonly SwipeAction[] | undefined,
    side: "left" | "right",
  ) =>
    list?.length
      ? (_: SharedValue<number>, moved: SharedValue<number>) => (
          <Actions
            list={list}
            side={side}
            moved={moved}
            close={() => ref.current?.close()}
          />
        )
      : undefined;
  return (
    <ReanimatedSwipeable
      ref={ref}
      friction={1.6}
      overshootFriction={8}
      renderLeftActions={actions(leading, "left")}
      renderRightActions={actions(trailing, "right")}
      onSwipeableWillOpen={() => {
        if (openRow !== ref.current) openRow?.close();
        openRow = ref.current;
        haptic("tap");
      }}
      onSwipeableClose={() => {
        if (openRow === ref.current) openRow = null;
      }}
    >
      {children}
    </ReanimatedSwipeable>
  );
}
/**
 * They come in with the row and are cut off at its edge, so that a row without
 * a background of its own never shows them through itself.
 */
function Actions({
  list,
  side,
  moved,
  close,
}: {
  list: readonly SwipeAction[];
  side: "left" | "right";
  /** How far the row is from its place. */
  moved: SharedValue<number>;
  close: () => void;
}) {
  const { colors } = useAppearance();
  const width = useSharedValue(0);
  const slide = useAnimatedStyle(() => {
    const bared = side === "right" ? -moved.value : moved.value;
    const covered = Math.max(0, width.value - bared);
    return {
      opacity: bared > 0 ? 1 : 0,
      transform: [{ translateX: side === "right" ? covered : -covered }],
    };
  });
  return (
    <View
      onLayout={(event) => {
        width.value = event.nativeEvent.layout.width;
      }}
      style={styles.clip}
    >
      <Animated.View style={[styles.actions, slide]}>
        {list.map((action) => (
          <Pressable
            key={action.title}
            accessibilityRole="button"
            accessibilityLabel={action.title}
            onPress={() => {
              close();
              action.onPress();
            }}
            style={({ pressed }) => [
              styles.action,
              {
                backgroundColor: action.destructive
                  ? colors.danger
                  : colors.selected,
              },
              pressed && styles.down,
            ]}
          >
            <Symbol
              name={action.symbol}
              size={18}
              weight="medium"
              color={action.destructive ? "#ffffff" : colors.text}
            />
            <AppText
              kind="caption"
              maxFontSizeMultiplier={1.3}
              numberOfLines={1}
              style={action.destructive && { color: "#ffffff" }}
            >
              {action.title}
            </AppText>
          </Pressable>
        ))}
      </Animated.View>
    </View>
  );
}
export function swipeAccessibility(actions: readonly SwipeAction[]) {
  return {
    accessibilityActions: actions.map((action) => ({
      name: action.title,
      label: action.title,
    })),
    onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) =>
      actions
        .find((action) => action.title === event.nativeEvent.actionName)
        ?.onPress(),
  };
}

/** Grey rows in the shape of a list that is loading. */
export function SkeletonRows({ count }: { count: number }) {
  const { colors } = useAppearance();
  const still = useReducedMotion();
  const pulse = useSharedValue(1);
  useEffect(() => {
    if (!still)
      pulse.value = withRepeat(withTiming(0.45, { duration: 800 }), -1, true);
    return () => cancelAnimation(pulse);
  }, [pulse, still]);
  const fade = useAnimatedStyle(() => ({ opacity: pulse.value }));
  return (
    <Animated.View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      style={fade}
    >
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={styles.row}>
          <View style={[styles.ghostDot, { backgroundColor: colors.fill }]} />
          <View style={styles.words}>
            <View
              style={[
                styles.ghost,
                {
                  backgroundColor: colors.fill,
                  width: `${[72, 54, 63][index % 3]}%`,
                },
              ]}
            />
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  group: { paddingHorizontal: 16, paddingVertical: 10 },
  groupTitle: { paddingHorizontal: 16, paddingBottom: 6 },
  groupFooter: { paddingHorizontal: 16, paddingTop: 6 },
  card: { borderRadius: 24, borderCurve: "continuous", overflow: "hidden" },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 12,
  },
  words: { flex: 1, gap: 1 },
  value: { flexShrink: 1, maxWidth: "50%", textAlign: "right" },
  off: { opacity: 0.4 },
  down: { opacity: 0.6 },
  clip: { overflow: "hidden" },
  actions: { flex: 1, flexDirection: "row" },
  action: {
    minWidth: 74,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: 8,
  },
  ghost: { height: 13, borderRadius: 6 },
  ghostDot: { width: 20, height: 20, borderRadius: 10 },
});
