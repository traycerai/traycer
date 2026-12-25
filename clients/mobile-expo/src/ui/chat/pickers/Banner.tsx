import type { SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText, haptic, IconButton, Symbol } from "../../parts";

/** A notice above the message field, in the field's own shape. */
export function Banner({
  tone,
  symbol,
  title,
  text,
  onDismiss,
  children,
}: {
  tone: "error" | "notice";
  symbol?: SFSymbol;
  title: string;
  text?: string;
  onDismiss?: () => void;
  children?: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <View
      accessibilityRole="alert"
      style={[
        bannerStyles.frame,
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <Symbol
        name={symbol ?? "exclamationmark.triangle.fill"}
        size={15}
        color={colors[tone]}
        style={styles.symbol}
      />
      <View style={styles.words}>
        <AppText kind="subhead" weight="500">
          {title}
        </AppText>
        {text && (
          <AppText kind="footnote" tone="muted">
            {text}
          </AppText>
        )}
        {children && <View style={bannerStyles.actions}>{children}</View>}
      </View>
      {onDismiss && (
        <IconButton
          symbol="xmark"
          size={12}
          tone="muted"
          label="Dismiss"
          onPress={onDismiss}
        />
      )}
    </View>
  );
}

export function BannerButton({
  label,
  busy,
  disabled,
  primary,
  onPress,
}: {
  label: string;
  busy?: boolean;
  disabled?: boolean;
  /** The one thing to do, where there are two. */
  primary?: boolean;
  /** `null` inside a `MenuButton`, which takes the tap. */
  onPress: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const tone = primary ? "onPrimary" : "text";
  const face = (
    <>
      {busy && <ActivityIndicator size="small" color={colors[tone]} />}
      <AppText kind="footnote" weight="600" tone={tone}>
        {label}
      </AppText>
    </>
  );
  const look = [
    styles.button,
    { backgroundColor: primary ? colors.primary : colors.fill },
  ];
  return onPress === null ? (
    <View accessible accessibilityRole="button" style={look}>
      {face}
    </View>
  ) : (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy: !!busy, disabled: !!disabled }}
      disabled={busy || disabled}
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [
        look,
        disabled && !busy ? styles.off : pressed && styles.down,
      ]}
    >
      {face}
    </Pressable>
  );
}

/** A choice that goes with the banner's buttons. */
export function BannerCheck({
  label,
  on,
  onChange,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      hitSlop={6}
      onPress={() => {
        haptic("selection");
        onChange(!on);
      }}
      style={styles.check}
    >
      <Symbol
        name={on ? "checkmark.circle.fill" : "circle"}
        size={17}
        color={on ? colors.accent : colors.muted}
      />
      <AppText kind="footnote" style={styles.label}>
        {label}
      </AppText>
    </Pressable>
  );
}

/** The shape every notice over the message field shares. */
export const bannerStyles = StyleSheet.create({
  frame: {
    flexDirection: "row",
    borderRadius: 20,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 10,
    marginBottom: 8,
    gap: 10,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 6,
  },
});
const styles = StyleSheet.create({
  symbol: { marginTop: 1 },
  words: { flex: 1, gap: 2 },
  button: {
    minHeight: 32,
    borderRadius: 16,
    paddingHorizontal: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  check: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    flexBasis: "100%",
  },
  label: { flexShrink: 1 },
  off: { opacity: 0.4 },
  down: { opacity: 0.6 },
});
