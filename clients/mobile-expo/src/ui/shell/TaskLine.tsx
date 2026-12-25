import { memo, useEffect, useMemo, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import type { SideTabLiveAgents } from "@/components/layout/tabs/side-strip/agent-meter";
import {
  failedWords,
  needsYouReadingWords,
} from "@/components/layout/tabs/side-strip/ping-words";
import {
  sideTabAgentCounts,
  sideTabAgentsAreFloor,
} from "@/components/layout/tabs/side-strip/side-tab-live-agents";
import type { TaskListBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { drawnTaskLabels } from "@/hooks/organization/organization-context";
import type { ComputerClient } from "../../client";
import { organizationOf } from "../../live/directory/organization";
import {
  taskRowStatus,
  type TaskRowStatus,
} from "../../live/directory/task-row-status";
import { useReadable } from "../../live/directory/use-readable";
import { common, useAppearance } from "../appearance";
import { age } from "../parts";
import type { MenuItem } from "./bar";
import { AppText, Symbol } from "./controls";
import { ContextMenu, menuAccessibility } from "./menu";
import type { DrawerLine } from "./sections";
import { fixed } from "./FrameWatch";

// The fills of the reference's `FactoryBadge`.
const badgeFills: Record<TaskListBadgeColor | "unset", string> = {
  blue: "#3f82e0",
  green: "#3fa66a",
  amber: "#e0873f",
  purple: "#8a6fe0",
  pink: "#d9589b",
  red: "#e0685a",
  unset: "#7d8582",
};
const QUIET = fixed<TaskRowStatus | null>(null);
const nothing = () => () => undefined;

/** The task's own labels, a `color name` a line, so that it compares by value. */
function useLabels(computer: ComputerClient | null, taskId: string) {
  const feed = computer?.remote ? organizationOf(computer) : null;
  const lines = useSyncExternalStore(feed?.subscribe ?? nothing, () => {
    const view = feed?.get();
    const labels = view?.taskLabels[taskId]?.labels;
    return labels
      ? drawnTaskLabels(labels, view.userId)
          .flatMap(({ color, name }) => (color ? [`${color} ${name}`] : []))
          .join("\n")
      : "";
  });
  return useMemo(
    () =>
      lines
        ? lines.split("\n").map((line) => {
            const at = line.indexOf(" ");
            return { color: line.slice(0, at), name: line.slice(at + 1) };
          })
        : [],
    [lines],
  );
}

/** One task in the drawer: its name, and the one thing to know about it now. */
export const TaskLine = memo(function TaskLine({
  computer,
  row,
  pinned,
  above,
  below,
  selected,
  open,
  menu,
}: Omit<DrawerLine, "type" | "key"> & {
  computer: ComputerClient | null;
  selected: boolean;
  open: (row: DrawerLine["row"]) => void;
  menu: (line: Omit<DrawerLine, "type" | "key">) => readonly MenuItem[];
}) {
  const { colors } = useAppearance();
  const { fontScale } = useWindowDimensions();
  const status = useReadable<TaskRowStatus | null>(
    useMemo(
      () => (computer?.remote ? taskRowStatus(computer, row.id) : QUIET),
      [computer, row.id],
    ),
  );
  const labels = useLabels(computer, row.id);
  const unread = status?.unread ?? false;
  const needs = status?.needsYou ?? null;
  const failed = status?.failed ?? null;
  const working = status?.working ?? false;
  const factory = row.kind === "factory";
  const time = age(row.recentAt);
  const spoken = [
    row.title,
    factory && "factory",
    pinned && "pinned",
    unread && "unread",
    needs && needsYouReadingWords(needs),
    failed && failedWords(failed),
    status && sideTabAgentCounts(status.agents),
    !needs && !failed && !working && time,
    ...labels.map((label) => label.name),
  ]
    .filter(Boolean)
    .join(", ");
  const items = menu({ row, pinned, above, below });
  return (
    <ContextMenu items={items}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={spoken}
        accessibilityState={{ selected }}
        {...menuAccessibility(items)}
        onPress={() => open(row)}
        style={({ pressed }) => [
          styles.row,
          (selected || pressed) && { backgroundColor: colors.fill },
        ]}
      >
        {labels.length > 0 && (
          <View style={styles.labels}>
            {labels.map(({ color, name }) => (
              <View
                key={color + name}
                style={[common.fill, { backgroundColor: color }]}
              />
            ))}
          </View>
        )}
        {factory && (
          <View
            style={[
              styles.factory,
              { backgroundColor: badgeFills[row.badgeColor ?? "unset"] },
            ]}
          >
            <Symbol name="shippingbox.fill" size={11} color="#fff" />
          </View>
        )}
        <AppText
          kind="callout"
          numberOfLines={fontScale > 1.4 ? 2 : 1}
          weight={unread ? "600" : "400"}
          style={styles.title}
        >
          {row.title}
        </AppText>
        {pinned && <Symbol name="pin.fill" size={10} color={colors.muted} />}
        {working && status && <Working agents={status.agents} />}
        {needs && <Pill tone="notice" reading={needs} />}
        {failed && <Pill tone="error" reading={failed} />}
        {!needs && !failed && !working && (
          <AppText kind="footnote" tone="muted" maxFontSizeMultiplier={1.4}>
            {time}
          </AppText>
        )}
      </Pressable>
    </ContextMenu>
  );
});

/** A count, or only the mark while the exact number isn't known. */
function Pill({
  tone,
  reading,
}: {
  tone: "notice" | "error";
  reading: { readonly count: number; readonly counted: boolean };
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.pill, { backgroundColor: colors[tone] + "26" }]}>
      <AppText
        kind="caption"
        tone={tone}
        weight="600"
        maxFontSizeMultiplier={1.3}
      >
        {reading.counted ? (reading.count > 9 ? "9+" : reading.count) : "!"}
      </AppText>
    </View>
  );
}

/** How many of the task's agents are running, breathing while they do. */
function Working({ agents }: { agents: SideTabLiveAgents }) {
  const { colors } = useAppearance();
  const count = agents.turn + agents.background;
  const still = useReducedMotion();
  const pulse = useSharedValue(1);
  useEffect(() => {
    if (!still)
      pulse.value = withRepeat(withTiming(0.3, { duration: 900 }), -1, true);
    return () => cancelAnimation(pulse);
  }, [pulse, still]);
  const style = useAnimatedStyle(() => ({ opacity: pulse.value }));
  return (
    <View style={styles.agents}>
      <Animated.View
        style={[styles.working, { backgroundColor: colors.success }, style]}
      />
      <AppText kind="caption" tone="muted" maxFontSizeMultiplier={1.3}>
        {count}
        {sideTabAgentsAreFloor(agents) && "+"}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 46,
    marginHorizontal: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    borderCurve: "continuous",
  },
  title: { flex: 1 },
  labels: {
    position: "absolute",
    left: 3,
    top: 11,
    bottom: 11,
    width: 3,
    borderRadius: 1.5,
    overflow: "hidden",
  },
  factory: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
  pill: {
    minWidth: 20,
    minHeight: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  agents: { flexDirection: "row", alignItems: "center", gap: 5 },
  working: { width: 8, height: 8, borderRadius: 4 },
});
