import type { ReactNode } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import { useAppearance } from "../../../appearance";
import { ProviderMark } from "../../../chat/pickers/ProviderMark";
import {
  SwipeRow,
  swipeAccessibility,
  type SwipeAction,
} from "../../../shell/rows";
import { Symbol } from "../../controls";

const NO_ACTIONS: readonly SwipeAction[] = [];

/** One place in an order: when it is tried, whose it is, and what it is. */
export function Line({
  lead,
  leadWidth,
  harnessId,
  title,
  details,
  notice,
  dim,
  trailing,
  actions,
  onPress,
}: {
  lead: string;
  leadWidth: number;
  /** The provider whose mark it carries. */
  harnessId: string | null;
  title: string;
  details: string | null;
  /** What keeps it from being used. */
  notice: string | null;
  dim: boolean;
  trailing: ReactNode;
  actions: readonly SwipeAction[] | null;
  onPress: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const { fontScale } = useWindowDimensions();
  const scale = Math.min(Math.max(fontScale, 1), 1.8);
  const provider = harnessId === null ? null : harnessLabel(harnessId);
  const said = [lead, provider, title, details, notice]
    .filter((part) => part !== null && part !== "")
    .join(", ");
  const row = (
    <Pressable
      accessibilityRole={onPress === null ? undefined : "button"}
      accessibilityLabel={said}
      disabled={onPress === null}
      onPress={onPress ?? undefined}
      {...swipeAccessibility(actions ?? NO_ACTIONS)}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? colors.selected : colors.card },
      ]}
    >
      <Text
        style={{
          width: leadWidth * scale,
          color: colors.muted,
          fontSize: 15,
          lineHeight: 22,
          fontVariant: ["tabular-nums"],
        }}
      >
        {lead}
      </Text>
      {harnessId !== null && (
        <View style={styles.mark}>
          <ProviderMark id={harnessId} size={20 * scale} />
        </View>
      )}
      <View style={styles.words}>
        <Text
          style={{
            color: dim ? colors.muted : colors.text,
            fontSize: 17,
            lineHeight: 22,
          }}
        >
          {title}
        </Text>
        {details !== null && (
          <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>
            {details}
          </Text>
        )}
        {notice !== null && (
          <Text style={{ color: colors.notice, fontSize: 13, lineHeight: 18 }}>
            {notice}
          </Text>
        )}
      </View>
      {trailing}
      {onPress !== null && (
        <View style={styles.mark}>
          <Symbol name="chevron.right" size={13 * scale} color={colors.muted} />
        </View>
      )}
      <View
        pointerEvents="none"
        style={[
          styles.line,
          { left: 28 + leadWidth * scale, backgroundColor: colors.border },
        ]}
      />
    </Pressable>
  );
  return actions === null ? row : <SwipeRow trailing={actions}>{row}</SwipeRow>;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  mark: { height: 22, justifyContent: "center" },
  words: { flex: 1, gap: 2 },
  line: {
    position: "absolute",
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});
