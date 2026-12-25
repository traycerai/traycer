import { grantedRole } from "@traycer/protocol/common/permission-role";
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet } from "react-native";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { listCloudTasksRequestForHistorySearch } from "@/lib/cloud-epic-tasks-query/query";
import { epicDisplayTitle } from "@/lib/display-title";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import {
  DEFAULT_HISTORY_SEARCH,
  HISTORY_SEARCH_DEBOUNCE_MS,
} from "@/lib/history-search";
import { relativeTimeInSentence } from "@/lib/relative-time";
import type { ComputerClient } from "../../../../client";
import {
  historyPages,
  isCloudPending,
  nextCursor,
} from "../../../../live/directory/history/pages";
import { useReadable } from "../../../../live/directory/use-readable";
import { EmptyState, haptic, Row, SkeletonRows } from "../../../parts";
import { useBar } from "../../../shell/bar";
import { useNavigator } from "../../../shell/navigator";

export interface PickedTask {
  readonly epicId: string;
  readonly title: string;
}

interface ListedTask extends PickedTask {
  readonly lastActiveAt: number;
}

/** Names one task the person can change, other than this one. */
export function TaskPicker({
  computer,
  taskId,
  pickedId,
  onPick,
}: {
  computer: ComputerClient;
  taskId: string;
  pickedId: string | null;
  onPick: (task: PickedTask) => void;
}) {
  const navigator = useNavigator();
  const [typed, setTyped] = useState("");
  const query = useDebouncedValue(typed.trim(), HISTORY_SEARCH_DEBOUNCE_MS);
  const list = useMemo(
    () =>
      historyPages(
        computer,
        listCloudTasksRequestForHistorySearch({
          ...DEFAULT_HISTORY_SEARCH,
          query,
        }),
      ),
    [computer, query],
  );
  const { status, pages, error, loadingMore, moreError } = useReadable(list);
  const rows = useMemo(
    () =>
      pages
        .flatMap((page) => page.tasks)
        .flatMap((task) => copyTargetOf(task, taskId)),
    [pages, taskId],
  );
  useBar({
    title: "Choose a task",
    search: { placeholder: "Search tasks", onChange: setTyped },
  });
  const [openedAt] = useState(Date.now);
  const renderItem = useCallback(
    ({ item }: { item: ListedTask }) => (
      <Row
        title={item.title}
        subtitle={`Last active ${relativeTimeInSentence(item.lastActiveAt, openedAt)}`}
        trailing={item.epicId === pickedId ? "check" : undefined}
        onPress={() => {
          haptic("selection");
          onPick(item);
          navigator.back();
        }}
      />
    ),
    [navigator, onPick, openedAt, pickedId],
  );
  const more = nextCursor(pages) !== null;
  const reading =
    status === "loading" ||
    loadingMore ||
    pages.some(isCloudPending) ||
    typed.trim() !== query;
  const failed = error !== null || moreError !== null;
  return (
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.page}
      data={rows}
      keyExtractor={taskKey}
      renderItem={renderItem}
      onEndReachedThreshold={1}
      onEndReached={more && !failed ? () => void list.loadMore() : undefined}
      ListEmptyComponent={
        reading ? (
          <SkeletonRows count={6} />
        ) : failed || more ? undefined : (
          <EmptyState
            symbol="square.stack"
            title="No other tasks you can change"
          />
        )
      }
      ListFooterComponent={
        failed ? (
          <EmptyState
            symbol="exclamationmark.triangle"
            title="Couldn't load tasks."
            action={{
              label: "Retry",
              onPress: () =>
                void (error === null ? list.loadMore() : list.refresh()),
            }}
          />
        ) : loadingMore ? (
          <ActivityIndicator style={styles.more} />
        ) : more && rows.length === 0 ? (
          <Row
            title="Show more"
            tone="accent"
            onPress={() => void list.loadMore()}
          />
        ) : undefined
      }
    />
  );
}

const taskKey = (task: ListedTask) => task.epicId;

/** A task whose dashboard the person may replace; one kept on a computer has none. */
function copyTargetOf(
  task: HistoryListedTask,
  sourceId: string,
): readonly ListedTask[] {
  const light = task.epic?.light ?? null;
  if (light === null || light.id === sourceId || task.home === "local")
    return [];
  if (grantedRole(task.epic?.permission?.role ?? null) === null) return [];
  return [
    {
      epicId: light.id,
      title: epicDisplayTitle(light),
      lastActiveAt: Math.max(light.updatedAt, task.recentAt ?? light.updatedAt),
    },
  ];
}

const styles = StyleSheet.create({
  page: { paddingBottom: 40 },
  more: { paddingVertical: 18 },
});
