import {
  impactAsync,
  ImpactFeedbackStyle,
  notificationAsync,
  NotificationFeedbackType,
  selectionAsync,
} from "expo-haptics";
import { SymbolView, type SFSymbol, type SymbolWeight } from "expo-symbols";
import SegmentedControl from "@expo/ui/community/segmented-control";
import { useSyncExternalStore, type ReactNode } from "react";
import {
  ActivityIndicator,
  Dimensions,
  PixelRatio,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { CopyDetails } from "../../native/diagnostics/CopyDetails";
import { type, useAppearance } from "../appearance";

export type Tone =
  | "text"
  | "muted"
  | "accent"
  | "error"
  | "notice"
  | "success"
  | "onPrimary"
  | "onAccent";

/** Text in a system text style. It grows with the person's text size. */
export function AppText({
  kind,
  tone,
  weight,
  style,
  ...rest
}: {
  kind: keyof typeof type;
  tone?: Tone;
  weight?: TextStyle["fontWeight"];
  style?: StyleProp<TextStyle>;
} & Omit<TextProps, "style">) {
  const { colors } = useAppearance();
  return (
    <Text
      {...rest}
      dynamicTypeRamp={ramps[kind]}
      style={[
        type[kind],
        { color: colors[tone ?? "text"] },
        weight && { fontWeight: weight },
        style,
      ]}
    />
  );
}
const ramps = {
  largeTitle: "largeTitle",
  title: "title2",
  headline: "headline",
  body: "body",
  callout: "callout",
  subhead: "subheadline",
  footnote: "footnote",
  caption: "caption1",
} as const;

const watchTextSize = (changed: () => void) => {
  const watch = Dimensions.addEventListener("change", changed);
  return () => watch.remove();
};
const textScale = () => PixelRatio.getFontScale();

/** Never read aloud: the words beside it, or its button's label, say it. */
export function Symbol({
  name,
  size,
  color,
  weight,
  withText,
  style,
}: {
  name: SFSymbol;
  /** At the usual text size. It grows a little with larger ones. */
  size: number;
  color: string;
  weight?: SymbolWeight;
  /** Keeps up with the words beside it, where there is room to grow. */
  withText?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const scale = useSyncExternalStore(watchTextSize, textScale);
  const drawn = size * Math.max(1, Math.min(scale, withText ? 2 : 1.3));
  return (
    <SymbolView
      name={name}
      size={drawn}
      weight={weight ?? "regular"}
      tintColor={color}
      resizeMode="scaleAspectFit"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width: drawn + 4, height: drawn + 4 }, style]}
    />
  );
}

/**
 * - `selection`: a choice moved, as in a picker or a tab row.
 * - `tap`: something snapped or was picked up.
 * - `success`, `warning`, `error`: an action finished that way.
 */
export function haptic(
  kind: "selection" | "tap" | "success" | "warning" | "error",
) {
  if (Platform.OS !== "ios") return;
  const played =
    kind === "selection"
      ? selectionAsync()
      : kind === "tap"
        ? impactAsync(ImpactFeedbackStyle.Light)
        : notificationAsync(
            kind === "success"
              ? NotificationFeedbackType.Success
              : kind === "warning"
                ? NotificationFeedbackType.Warning
                : NotificationFeedbackType.Error,
          );
  void played.catch(() => undefined);
}

/** A bare symbol or word with a 44 point target, as in a navigation bar. */
export function IconButton({
  symbol,
  label,
  onPress,
  badge,
  spoken,
  disabled,
  tone,
  size,
}: {
  symbol?: SFSymbol;
  /** Read aloud, and drawn when there is no symbol. */
  label: string;
  /** Read aloud instead, for words that say the badge too. */
  spoken?: string;
  /** `null` inside a `MenuButton`, which takes the tap. */
  onPress: (() => void) | null;
  /** A red count, a red dot, or a `quiet` dot for what can wait. */
  badge?: number | boolean | "quiet";
  disabled?: boolean;
  tone?: Tone;
  size?: number;
}) {
  const { colors } = useAppearance();
  const color = colors[tone ?? "text"];
  const face = (
    <>
      {symbol ? (
        <Symbol name={symbol} size={size ?? 19} weight="medium" color={color} />
      ) : (
        <Text style={[type.body, { color }]}>{label}</Text>
      )}
      {!!badge && (
        <View style={styles.corner}>
          {typeof badge === "number" ? (
            <Count value={badge} />
          ) : (
            <Dot tone={badge === "quiet" ? "accent" : "error"} />
          )}
        </View>
      )}
    </>
  );
  if (!onPress)
    return (
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={label}
        style={[styles.hit, disabled && styles.off]}
      >
        {face}
      </View>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        spoken ?? (typeof badge === "number" ? `${label}, ${badge}` : label)
      }
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.hit,
        disabled ? styles.off : pressed && styles.down,
      ]}
    >
      {face}
    </Pressable>
  );
}

/** The one main action of a screen, or a quieter one beside it. */
export function PrimaryButton({
  label,
  onPress,
  kind,
  symbol,
  busy,
  disabled,
  style,
}: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "destructive";
  symbol?: SFSymbol;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useAppearance();
  const color =
    kind === "secondary"
      ? colors.text
      : kind === "destructive"
        ? colors.danger
        : colors.onPrimary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.primary,
        {
          backgroundColor:
            kind === "secondary" || kind === "destructive"
              ? colors.fill
              : colors.primary,
        },
        disabled ? styles.off : pressed && styles.down,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={color} />
      ) : (
        symbol && (
          <Symbol
            name={symbol}
            size={17}
            weight="semibold"
            color={color}
            withText
          />
        )
      )}
      <Text style={[type.headline, { color, flexShrink: 1 }]}>{label}</Text>
    </Pressable>
  );
}

/** A search field inside a page. A screen with a bar uses `useBar`'s `search`. */
export function SearchField({
  value,
  onChange,
  placeholder,
  autoFocus,
  style,
}: {
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.search, { backgroundColor: colors.fill }, style]}>
      <Symbol name="magnifyingglass" size={16} color={colors.muted} />
      <TextInput
        accessibilityLabel={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={autoFocus}
        clearButtonMode="while-editing"
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        returnKeyType="search"
        value={value}
        onChangeText={onChange}
        style={[styles.searchText, { color: colors.text }]}
      />
    </View>
  );
}

/** The system segmented control. */
export function Segmented<Value extends string>({
  options,
  value,
  onChange,
  label,
  style,
}: {
  options: readonly { value: Value; label: string }[];
  value: Value;
  onChange: (value: Value) => void;
  label: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { dark } = useAppearance();
  return (
    <SegmentedControl
      accessibilityLabel={label}
      appearance={dark ? "dark" : "light"}
      values={options.map((option) => option.label)}
      selectedIndex={options.findIndex((option) => option.value === value)}
      onChange={(event) => {
        const next = options[event.nativeEvent.selectedSegmentIndex];
        if (next && next.value !== value) onChange(next.value);
      }}
      style={[{ height: 34 }, style]}
    />
  );
}

export function Chip({
  label,
  symbol,
  tone,
  selected,
  onPress,
}: {
  label: string;
  symbol?: SFSymbol;
  tone?: Tone;
  selected?: boolean;
  onPress?: () => void;
}) {
  const { colors } = useAppearance();
  const color = selected ? colors.onPrimary : colors[tone ?? "text"];
  const body = (
    <>
      {symbol && <Symbol name={symbol} size={12} color={color} withText />}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={2}
        style={[type.footnote, { color }]}
      >
        {label}
      </Text>
    </>
  );
  const look = [
    styles.chip,
    { backgroundColor: selected ? colors.primary : colors.fill },
  ];
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      hitSlop={{ top: 8, bottom: 8 }}
      onPress={onPress}
      style={({ pressed }) => [look, pressed && styles.down]}
    >
      {body}
    </Pressable>
  ) : (
    <View style={look}>{body}</View>
  );
}

export function Dot({ tone }: { tone: Tone }) {
  const { colors } = useAppearance();
  return <View style={[styles.dot, { backgroundColor: colors[tone] }]} />;
}

/** A red count. It draws nothing at zero and stops at 99+. */
export function Count({ value }: { value: number }) {
  const { colors } = useAppearance();
  if (value < 1) return null;
  return (
    <View style={[styles.count, { backgroundColor: colors.danger }]}>
      <Text maxFontSizeMultiplier={1.3} style={styles.countText}>
        {value > 99 ? "99+" : value}
      </Text>
    </View>
  );
}

/** What a list or page says when it has nothing to show or could not load. */
export function EmptyState({
  symbol,
  title,
  detail,
  action,
  children,
}: {
  symbol: SFSymbol;
  title: string;
  detail?: string;
  action?: { label: string; onPress: () => void; busy?: boolean };
  children?: ReactNode;
}) {
  const { colors } = useAppearance();
  // An empty list has nothing to report; an error does.
  const failed = /exclamationmark|^wifi\./.test(symbol);
  return (
    <View style={styles.empty}>
      <Symbol name={symbol} size={34} weight="light" color={colors.muted} />
      <AppText kind="headline" accessibilityRole="header" style={styles.middle}>
        {title}
      </AppText>
      {detail && (
        <AppText kind="subhead" tone="muted" style={styles.middle}>
          {detail}
        </AppText>
      )}
      {action && (
        <PrimaryButton
          kind="secondary"
          label={action.label}
          onPress={action.onPress}
          busy={action.busy}
          style={{ marginTop: 8 }}
        />
      )}
      {children}
      {failed && (
        <CopyDetails
          problem={detail ? `${title}. ${detail}` : title}
          color={colors.muted}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  hit: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  down: { opacity: 0.45 },
  off: { opacity: 0.35 },
  corner: { position: "absolute", top: 5, right: 4 },
  primary: {
    minHeight: 50,
    borderRadius: 25,
    borderCurve: "continuous",
    paddingHorizontal: 22,
    paddingVertical: 12,
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  search: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 38,
    borderRadius: 19,
    borderCurve: "continuous",
    paddingHorizontal: 11,
    gap: 6,
  },
  searchText: { flex: 1, fontSize: 17, paddingVertical: 8 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 5,
    minHeight: 28,
    borderRadius: 14,
    paddingHorizontal: 11,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  count: {
    minWidth: 18,
    minHeight: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  countText: {
    color: "#ffffff",
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  empty: {
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 32,
    paddingVertical: 48,
  },
  middle: { textAlign: "center" },
});
