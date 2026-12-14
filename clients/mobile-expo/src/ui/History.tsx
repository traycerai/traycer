import Feather from "@expo/vector-icons/Feather";
import { useCallback, useEffect, useState } from "react";
import { Pressable, SectionList, Text, View } from "react-native";
import type { ListTasksSort } from "@traycer/protocol/host/epic/unary-schemas";
import type { ComputerClient, Task } from "../client";
import { listHistory, type HistoryPage } from "../live/tasks";
import { Action, common, Loading, useAppearance } from "./appearance";
import { age, Button, Choices, layout, Search } from "./parts";
import { createRequestTracker, groupByDay, mergeRows } from "./navigation";

const sorts: Partial<Record<ListTasksSort, string>> = {
  recent: "Recently updated",
  "created-desc": "Newest first",
  "last-viewed": "Last viewed",
  oldest: "Oldest first",
  "title-asc": "Title A–Z",
  "title-desc": "Title Z–A",
};
export function History({
  computer,
  open,
  create,
}: {
  computer: ComputerClient;
  open: (task: Task) => void;
  create: () => void;
}) {
  const { colors } = useAppearance();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ListTasksSort>("recent");
  const [here, setHere] = useState(false);
  const [filter, setFilter] = useState(false);
  const [rows, setRows] = useState<readonly Task[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [request] = useState(createRequestTracker);
  const [now, setNow] = useState(Date.now);
  const load = useCallback(
    async (after: string | null) => {
      const currentRequest = request.start();
      setBusy(true);
      setFailed(false);
      if (!after) {
        setCursor(null);
        setRows([]);
        setNow(Date.now());
      }
      const term = query.trim();
      try {
        const remote = computer.remote;
        let page: HistoryPage;
        if (remote) {
          page = await listHistory(remote, {
            cursor: after,
            sort: term && sort === "recent" ? "relevance" : sort,
            filters: {
              ...(term ? { query: term } : {}),
              ...(here
                ? { chatHostIds: [remote.hostId], chatHostMatchMode: "any" }
                : {}),
            },
          });
        } else {
          const tasks = (await computer.tasks()).filter((t) =>
            t.title.toLowerCase().includes(term.toLowerCase()),
          );
          tasks.sort((a, b) =>
            sort === "title-asc"
              ? a.title.localeCompare(b.title)
              : sort === "title-desc"
                ? b.title.localeCompare(a.title)
                : sort === "oldest"
                  ? (a.updatedAt ?? 0) - (b.updatedAt ?? 0)
                  : sort === "created-desc"
                    ? (b.createdAt ?? 0) - (a.createdAt ?? 0)
                    : (b.recentAt ?? b.updatedAt ?? 0) -
                      (a.recentAt ?? a.updatedAt ?? 0),
          );
          page = { tasks, nextCursor: null };
        }
        if (!currentRequest()) return;
        setRows((previous) => mergeRows(after ? previous : [], page.tasks));
        setCursor(page.nextCursor);
      } catch {
        if (currentRequest()) setFailed(true);
      } finally {
        if (currentRequest()) setBusy(false);
      }
    },
    [computer, here, query, request, sort],
  );
  useEffect(() => {
    const timer = setTimeout(() => void load(null), query ? 250 : 0);
    return () => {
      clearTimeout(timer);
      request.cancel();
    };
  }, [query, load, revision, request]);
  const sections =
    sort === "recent" && !query.trim()
      ? groupByDay(rows, now)
      : [{ title: query ? "Results" : sorts[sort], data: rows }];
  return (
    <View style={common.fill}>
      <View style={layout.row}>
        <View style={common.fill}>
          <Search
            placeholder="Search by title, repo, branch, or PR"
            value={query}
            change={setQuery}
          />
        </View>
        <Button
          icon="sliders"
          label="Sort and filter tasks"
          badge={here || sort !== "recent"}
          onPress={() => setFilter(true)}
        />
      </View>
      {here && (
        <Action label={computer.name + "  ×"} onPress={() => setHere(false)} />
      )}
      <SectionList
        sections={sections}
        keyExtractor={(row) => row.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{
          paddingHorizontal: 10,
          paddingBottom: 12,
          flexGrow: 1,
        }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshing={busy && rows.length > 0 && !cursor}
        onRefresh={() => setRevision((v) => v + 1)}
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (!busy && !failed && cursor) void load(cursor);
        }}
        renderSectionHeader={({ section }) => (
          <Text
            accessibilityRole="header"
            style={[layout.caption, { padding: 12, color: colors.muted }]}
          >
            {section.title}
          </Text>
        )}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => open(item)}
            accessibilityRole="button"
            style={({ pressed }) => [
              layout.line,
              {
                minHeight: 60,
                marginBottom: 8,
                backgroundColor: colors.card,
                borderRadius: 6,
                gap: 8,
                paddingVertical: 12,
              },
              pressed && { backgroundColor: colors.selected },
            ]}
          >
            <Feather
              name={
                item.kind === "factory"
                  ? "box"
                  : item.pinned
                    ? "bookmark"
                    : "layers"
              }
              size={16}
              color={colors.muted}
            />
            <View style={[common.fill, { gap: 2 }]}>
              <Text
                numberOfLines={1}
                style={[
                  layout.label,
                  { color: colors.text, fontFamily: "Figtree_500Medium" },
                ]}
              >
                {item.title}
              </Text>
              <Text style={[layout.sub, { color: colors.muted }]}>
                {age(item.recentAt ?? item.updatedAt)}
              </Text>
            </View>
          </Pressable>
        )}
        ListEmptyComponent={
          busy ? (
            <Loading label="Loading history…" />
          ) : failed ? undefined : (
            <View style={common.center}>
              <Text style={{ color: colors.muted }}>
                {query ? "No matching tasks" : "No tasks yet"}
              </Text>
              <Action
                label={query ? "Clear search" : "New task"}
                onPress={query ? () => setQuery("") : create}
              />
            </View>
          )
        }
        ListFooterComponent={
          failed ? (
            <Action
              label="Couldn’t load history. Try again"
              onPress={() => void load(cursor)}
            />
          ) : cursor ? (
            <Action
              label={busy ? "Loading…" : "Load more"}
              onPress={() => {
                if (!busy) void load(cursor);
              }}
            />
          ) : undefined
        }
      />
      {filter && (
        <Choices
          title="Sort and filter"
          close={() => setFilter(false)}
          options={[
            {
              title: here ? "All computers" : computer.name,
              icon: "monitor",
              action: () => setHere(!here),
            },
            ...Object.keys(sorts)
              .filter((key): key is ListTasksSort => Object.hasOwn(sorts, key))
              .filter((key) => computer.remote || key !== "last-viewed")
              .map((key) => ({
                title: sorts[key] ?? key,
                icon: key === sort ? ("check" as const) : ("list" as const),
                action: () => setSort(key),
              })),
          ]}
        />
      )}
    </View>
  );
}
