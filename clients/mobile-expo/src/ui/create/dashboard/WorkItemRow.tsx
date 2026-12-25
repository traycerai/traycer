import type {
  FactoryItemsWidgetColumn,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  formatCount,
  NO_FIGURE,
} from "@/lib/factory-dashboard/factory-metric-value";
import {
  formatDeliveredDay,
  producerFallback,
  workItemSubtitle,
} from "@/lib/factory-dashboard/factory-work-items";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { useAgentName } from "./reads";
import { supports, useTaskScope } from "./scope";
import { WorkItemScreen } from "./WorkItemScreen";

/** One work item. A tap opens its history, where the computer can read it. */
export const WorkItemRow = memo(function WorkItemRow({
  columns,
  item,
}: {
  columns: readonly FactoryItemsWidgetColumn[];
  item: WorkItemSummary;
}) {
  const { colors } = useAppearance();
  const { computer, remote, task } = useTaskScope();
  const navigator = useNavigator();
  const readable = supports(remote, "host.work.items.read");
  const { confirmedOpen } = item.reports;
  return (
    <Pressable
      accessibilityRole={readable ? "button" : "text"}
      accessibilityHint={readable ? "Opens its history" : undefined}
      disabled={!readable}
      onPress={() =>
        navigator.push({
          title: "Work item",
          render: () => (
            <WorkItemScreen
              computer={computer}
              task={task}
              itemId={item.itemId}
              title={item.title}
            />
          ),
        })
      }
      style={({ pressed }) => [
        styles.row,
        { borderColor: colors.border },
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.words}>
        <AppText kind="subhead" numberOfLines={3}>
          {item.title}
        </AppText>
        <Caption item={item} columns={columns} />
        {columns.includes("openDefects") && confirmedOpen > 0 && (
          <View style={[styles.pill, { backgroundColor: colors.fill }]}>
            <AppText kind="caption" tone="notice" weight="600">
              {formatCount(confirmedOpen)} open{" "}
              {confirmedOpen === 1 ? "defect" : "defects"}
            </AppText>
          </View>
        )}
      </View>
      {columns.includes("delivered") && (
        <AppText kind="caption" tone="muted">
          {item.firstDeliveredAt === null
            ? NO_FIGURE
            : formatDeliveredDay(item.firstDeliveredAt)}
        </AppText>
      )}
      {readable && (
        <Symbol
          name="chevron.right"
          size={11}
          weight="semibold"
          color={colors.muted}
        />
      )}
    </Pressable>
  );
});

/** `Pull request by Canvas comments, 3 revisions`. */
function Caption({
  item,
  columns,
}: {
  item: WorkItemSummary;
  columns: readonly FactoryItemsWidgetColumn[];
}) {
  const { task } = useTaskScope();
  const { producer, iterationCount: revisions } = item;
  const named = columns.includes("agent");
  const name = useAgentName(producer.epicId, named ? producer.agentId : null);
  const by = named ? ` by ${name ?? producerFallback(item, task.id)}` : "";
  const revised =
    columns.includes("revisions") && revisions > 0
      ? `, ${formatCount(revisions)} ${revisions === 1 ? "revision" : "revisions"}`
      : "";
  return (
    <AppText kind="caption" tone="muted">
      {workItemSubtitle(item)}
      {by}
      {revised}
    </AppText>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  words: { flex: 1, gap: 3, alignItems: "flex-start" },
  pill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  pressed: { opacity: 0.55 },
});
