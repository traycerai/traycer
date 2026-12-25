import { memo } from "react";
import { Pressable, StyleSheet } from "react-native";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { KeepClear } from "../cards/clearance";

/** Goes to the first reply the reader has not seen, while it is off screen. */
export const UnseenChip = memo(function UnseenChip({
  count,
  more,
  side,
  top,
  onPress,
}: {
  count: number;
  more: boolean;
  side: "above" | "below";
  top: number;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const label = `${count}${more ? "+" : ""} new`;
  return (
    <KeepClear style={[styles.place, { top }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, go to the first`}
        hitSlop={8}
        onPress={onPress}
        style={({ pressed }) => [
          styles.chip,
          { backgroundColor: colors.card, borderColor: colors.border },
          pressed && styles.pressed,
        ]}
      >
        <AppText kind="footnote" weight="600" style={{ color: colors.accent }}>
          {label}
        </AppText>
        <Symbol
          name={side === "above" ? "arrow.up" : "arrow.down"}
          size={12}
          color={colors.accent}
        />
      </Pressable>
    </KeepClear>
  );
});

const styles = StyleSheet.create({
  place: { position: "absolute", alignSelf: "center" },
  chip: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 13,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: "0 2px 10px rgba(0, 0, 0, 0.12)",
  },
  pressed: { opacity: 0.6 },
});
