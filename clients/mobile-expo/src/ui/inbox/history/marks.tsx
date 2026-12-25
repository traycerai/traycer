import Svg, { Path, Rect } from "react-native-svg";
import { StyleSheet, View } from "react-native";
import {
  TASK_LIST_BADGE_COLORS,
  type TaskListBadgeColor,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useAppearance } from "../../appearance";

/** A factory's colour is its identity, the same in every theme. */
const fills: Readonly<Record<TaskListBadgeColor, string>> = {
  blue: "#3f82e0",
  green: "#3fa66a",
  amber: "#e0873f",
  purple: "#8a6fe0",
  pink: "#d9589b",
  red: "#e0685a",
};

/** A new factory's colour: the first no other factory has. */
export function nextBadgeColor(
  taken: readonly (TaskListBadgeColor | null)[],
): TaskListBadgeColor {
  const used = new Set(taken);
  return (
    TASK_LIST_BADGE_COLORS.find((color) => !used.has(color)) ??
    TASK_LIST_BADGE_COLORS[taken.length % TASK_LIST_BADGE_COLORS.length]
  );
}

export function FactoryBadge({
  color,
  size,
}: {
  color: TaskListBadgeColor | null;
  size: number;
}) {
  return (
    <Svg viewBox="0 0 24 24" width={size} height={size}>
      <Rect
        x={1}
        y={1}
        width={22}
        height={22}
        rx={6}
        fill={color ? fills[color] : "#7d8582"}
      />
      <Path fill="#ffffff" d="M6 18V7h3v4.5l4-3v3l4-3V18z" />
    </Svg>
  );
}

export function LabelDot({ color }: { color: string | null }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.dot, { backgroundColor: color ?? colors.muted }]} />
  );
}

const styles = StyleSheet.create({
  dot: { width: 9, height: 9, borderRadius: 5 },
});
