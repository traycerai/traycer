import { useCallback, useMemo, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatSearchRoleFilter } from "@traycer/protocol/host/chat-search/schemas";
import {
  CHAT_SEARCH_BODY_MIN_QUERY_CHARS,
  chatSearchDateRange,
  chatSearchHitJumpTarget,
} from "@/lib/chat-search/chat-search-results";
import type { ChatSearchDatePreset } from "@/stores/chat-search/chat-search-store";
import { AppText, EmptyState, Segmented } from "../parts";
import { useBar, type MenuItem } from "../shell/bar";
import { useNavigator, useStage } from "../shell/navigator";
import { useScreenActive } from "../shell/stack";
import {
  Result,
  resultRows,
  type Hit,
  type ResultContext,
  type ResultRow,
} from "./rows";
import { useTaskNames } from "./useTaskNames";
import { useSearch } from "./useSearch";
import { WaitNote } from "./WaitNote";

const roles: readonly { value: ChatSearchRoleFilter; label: string }[] = [
  { value: "any", label: "All messages" },
  { value: "human", label: "You" },
  { value: "assistant", label: "Agent reply" },
];
const presets: readonly { value: ChatSearchDatePreset; label: string }[] = [
  { value: "any", label: "Any time" },
  { value: "day", label: "Past day" },
  { value: "week", label: "Past week" },
  { value: "month", label: "Past month" },
  { value: "year", label: "Past year" },
];

/** Search over every chat's title and messages on the computer in use. */
export function SearchScreen({ query: initial }: { query: string | null }) {
  const { computer, task } = useStage();
  const go = useNavigator();
  const active = useScreenActive();
  const { bottom } = useSafeAreaInsets();
  const [query, setQuery] = useState(initial ?? "");
  const [here, setHere] = useState(false);
  const [role, setRole] = useState<ChatSearchRoleFilter>("any");
  // The dates are measured back from the choice, so paging asks one question.
  const [dates, setDates] = useState({
    preset: "any" as ChatSearchDatePreset,
    range: chatSearchDateRange("any", 0),
  });
  const taskId = here ? (task?.id ?? null) : null;
  const search = useSearch(computer, {
    query,
    taskId,
    role,
    dates: dates.range,
    minLength: 1,
    paused: !active,
  });
  const { base, state } = search;
  const names = useTaskNames(computer, state, !active);
  const rows = useMemo(() => resultRows(state), [state]);

  const open = useCallback(
    ({ epicId, chatId, message }: Hit) =>
      go.openChatId(
        { id: epicId, title: names.get(epicId)?.title || "Untitled task" },
        chatId,
        message && { jump: chatSearchHitJumpTarget(message) },
      ),
    [go, names],
  );
  const { more } = search;
  const context = useMemo<ResultContext>(
    () => ({ remote: computer.remote, base, tasks: names, open, more }),
    [computer, base, names, open, more],
  );

  const filtered = role !== "any" || dates.preset !== "any";
  const menu: MenuItem[] = [
    {
      title: "Messages",
      inline: true,
      children: roles.map(({ value, label }) => ({
        title: label,
        selected: value === role,
        onPress: () => setRole(value),
      })),
    },
    {
      title: "Date",
      inline: true,
      children: presets.map(({ value, label }) => ({
        title: label,
        selected: value === dates.preset,
        onPress: () =>
          setDates({
            preset: value,
            range: chatSearchDateRange(value, Date.now()),
          }),
      })),
    },
  ];
  useBar({
    title: "Search",
    search: {
      placeholder: "Search agents",
      onChange: setQuery,
      autoFocus: initial === null,
    },
    right: [
      {
        label: filtered ? "Filter results, on" : "Filter results",
        symbol: filtered
          ? "line.3.horizontal.decrease.circle.fill"
          : "line.3.horizontal.decrease.circle",
        menu,
      },
    ],
  });

  const asked = query.trim();
  return (
    <FlatList<ResultRow>
      data={rows}
      keyExtractor={(row) => row.key}
      renderItem={({ item }) => <Result row={item} context={context} />}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingBottom: bottom + 24 }]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      initialNumToRender={12}
      windowSize={7}
      ListHeaderComponent={
        task ? (
          <Segmented
            label="Search scope"
            value={here ? "task" : "all"}
            options={[
              { value: "all", label: "All tasks" },
              { value: "task", label: "This task" },
            ]}
            onChange={(value) => setHere(value === "task")}
            style={styles.scope}
          />
        ) : undefined
      }
      ListEmptyComponent={
        !asked ? (
          <EmptyState
            symbol="magnifyingglass"
            title="Search your agents"
            detail={`Finds chats and messages on ${computer.name}.`}
          />
        ) : !state || state.kind === "loading" || search.waiting ? (
          <WaitNote
            key={base?.query ?? ""}
            failing={state?.kind === "loading" && state.failing}
            brief="Searching agents…"
          />
        ) : state.kind === "unsupported" ? (
          <EmptyState
            symbol="magnifyingglass"
            title="Search isn’t available"
            detail={`Update Traycer on ${computer.name} to search your agents.`}
          />
        ) : state.kind === "error" ? (
          <EmptyState
            symbol="exclamationmark.triangle"
            title="Search failed"
            detail={state.message}
          />
        ) : (
          <EmptyState
            symbol="magnifyingglass"
            title={state.indexing ? "No agents match yet" : "No agents match"}
            detail={
              state.indexing
                ? "Some messages are still being added to search."
                : `Only chats on ${computer.name} are searched.`
            }
          />
        )
      }
      ListFooterComponent={
        <View>
          {!!asked && asked.length < CHAT_SEARCH_BODY_MIN_QUERY_CHARS && (
            <AppText kind="footnote" tone="muted" style={styles.note}>
              Type at least two characters to search messages.
            </AppText>
          )}
          {state?.kind === "ready" && state.loadingMore && rows.length > 0 && (
            <WaitNote failing={false} brief={null} />
          )}
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1 },
  scope: { marginHorizontal: 16, marginTop: 8 },
  note: { paddingHorizontal: 16, paddingVertical: 10 },
});
