import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  SectionList,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import {
  canDeleteHistoryItem,
  canEditHistoryItemTitle,
  type HistoryItem,
} from "@/components/home/data/home-page.data";
import { groupHistoryRows } from "@/components/epics/history-date-groups";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { historyNoMatches } from "@/components/epics/history-list-remedies";
import { historyPinnedFoldLabel } from "@/components/epics/history-pinned-fold";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import {
  CHAT_SEARCH_BODY_MIN_QUERY_CHARS,
  chatSearchHitJumpTarget,
} from "@/lib/chat-search/chat-search-results";
import {
  negotiatedOrganizationHistorySupportsV14,
  unsupportedHistoryFilterMessage,
} from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import { negotiatedOrganizationHistorySupportsTaskKinds } from "@/lib/cloud-epic-tasks-query/task-kinds-filter-admission";
import { negotiatedSetPinnedServesLocalHome } from "@/lib/epic-pin-admission";
import { historyCoverageIsReduced } from "@/lib/history-composition/compose-history-page";
import {
  clearableHistoryFilterCount,
  HISTORY_SEARCH_DEBOUNCE_MS,
  historyQueryPatch,
  patchHistorySearch,
  type HistorySearchState,
} from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import {
  renameTask,
  setTaskKind,
  setTaskPinned,
  TaskWriteError,
} from "../live/directory/taskActions";
import { useReadable } from "../live/directory/use-readable";
import { useAppearance } from "./appearance";
import {
  AppText,
  Chip,
  EmptyState,
  PrimaryButton,
  Segmented,
  SkeletonRows,
  Symbol,
  toast,
  type MenuItem,
} from "./parts";
import {
  Result,
  resultRows,
  type Hit,
  type ResultContext,
  type ResultRow,
} from "./search/rows";
import type { SearchState } from "./search/run";
import { SearchScreen } from "./search/SearchScreen";
import { useSearch } from "./search/useSearch";
import { useTaskNames } from "./search/useTaskNames";
import { WaitNote } from "./search/WaitNote";
import { useBar } from "./shell/bar";
import { useFrame } from "./shell/frame-context";
import { useNavigator, useStage } from "./shell/navigator";
import { Sheet } from "./shell/sheet";
import { useScreenActive } from "./shell/stack";
import { openMove } from "./task/move";
import { openSweep } from "./task/sweep";
import { DeleteTasks } from "./inbox/history/DeleteTasks";
import {
  useComputers,
  useEnvironments,
  useFilterFacts,
} from "./inbox/history/facts";
import {
  historyOf,
  type HistoryFeed,
  type HistorySource,
} from "./inbox/history/feed";
import { filterSections, type FilterFacts } from "./inbox/history/filters";
import { FilterSheet } from "./inbox/history/FilterSheet";
import { ManageLabels, TaskLabels } from "./inbox/labels/Labels";
import { organizationOf } from "./inbox/labels/organization";
import { LabelDot, nextBadgeColor } from "./inbox/history/marks";
import {
  TaskRow,
  type TaskRowActions,
  type TaskRowContext,
} from "./inbox/history/TaskRow";

type Line =
  | { readonly kind: "task"; readonly key: string; readonly item: HistoryItem }
  | { readonly kind: "moreTasks"; readonly key: string }
  | { readonly kind: "wait"; readonly key: string }
  | ResultRow;
interface HistorySection {
  readonly key: string;
  readonly title: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
  readonly data: readonly Line[];
}

const PINNED_SHOWN = 2;
const NO_LABELS: readonly string[] = [];
const kinds: readonly { value: "all" | TaskKind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "task", label: "Tasks" },
  { value: "factory", label: "Factories" },
];
const sameDay = (left: number, right: number) =>
  new Date(left).toDateString() === new Date(right).toDateString();

/** Every task the person can open, from any computer. */
export function History() {
  const { computer } = useStage();
  const { remote } = computer;
  const go = useNavigator();
  const active = useScreenActive();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const [typed, setTyped] = useState("");
  const query = useDebouncedValue(typed.trim(), HISTORY_SEARCH_DEBOUNCE_MS);
  const saved = useHistorySearchStore((state) => state.search);
  const search = useMemo(
    () => patchHistorySearch(saved, historyQueryPatch(saved, query)),
    [saved, query],
  );
  const source = useMemo(() => historyOf(computer, search), [computer, search]);
  const feed = useReadable(source);
  const { items } = feed;
  const computerOf = useComputers(computer);
  const environments = useEnvironments(computer);
  const organization = useReadable(organizationOf(computer));
  const facts = useFilterFacts(
    computer,
    feed,
    organization,
    environments,
    computerOf,
  );
  const [filtering, setFiltering] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const filterCount = clearableHistoryFilterCount(search);
  const searching = !!query;
  const settled = feed.status !== "loading" && query === typed.trim();

  const { picked, all, pick, start, stop, toggleAll } = useSelection(
    source,
    feed,
  );
  const selecting = picked !== null;
  const { tabs } = useFrame().frame;
  const openIds = useMemo(
    () => new Set(tabs.map((tab) => tab.task.id)),
    [tabs],
  );

  const remove = useCallback(
    (ids: readonly string[], rows: readonly HistoryItem[]) =>
      go.present({
        title: "",
        detents: "half",
        render: () => (
          <DeleteTasks
            computer={computer}
            ids={ids}
            items={rows}
            computerName={(hostId) =>
              hostId === remote?.hostId
                ? computer.name
                : computerOf(hostId).name
            }
            onDeleted={(deleted) => {
              deleted.forEach((id) => go.closeTask(id));
              stop();
            }}
          />
        ),
      }),
    [computer, computerOf, go, remote, stop],
  );
  const latest = useRef(items);
  useEffect(() => {
    latest.current = items;
  });
  const { supported: organizes } = organization;
  const actions = useMemo<TaskRowActions>(() => {
    const send = (work: Promise<void>) =>
      void work.catch((error: Error) => {
        toast({ message: error.message, tone: "error" });
        if (error instanceof TaskWriteError && error.unknown)
          void source.refresh().catch(() => undefined);
      });
    return {
      open: (item) =>
        go.openTask({
          id: item.epicId,
          title: historyItemDisplayTitle(item),
          kind: item.kind ?? "task",
          pinned: item.isPinned,
          createdAt: item.createdAtMs,
          updatedAt: item.updatedAtMs,
          recentAt: item.recentAtMs,
        }),
      pin: (item, pinned) => send(setTaskPinned(computer, item.epicId, pinned)),
      rename: (item, title) => send(renameTask(computer, item.epicId, title)),
      setKind: (item, kind) =>
        send(
          setTaskKind(
            computer,
            item.epicId,
            kind,
            nextBadgeColor(
              latest.current
                .filter((held) => held.kind === "factory")
                .map((held) => held.badgeColor ?? null),
            ),
          ),
        ),
      labels: organizes
        ? (item) =>
            go.present({
              title: "Labels",
              detents: "half",
              render: () => (
                <TaskLabels
                  computer={computer}
                  taskId={item.epicId}
                  canEdit={canEditHistoryItemTitle(item, true)}
                />
              ),
            })
        : null,
      move: (item) =>
        openMove(go, computer, {
          id: item.epicId,
          title: historyItemDisplayTitle(item),
        }),
      pick,
      remove: (item) => remove([item.epicId], [item]),
    };
  }, [computer, go, organizes, pick, remove, source]);
  const filteredLabels = search.labelNames ?? NO_LABELS;
  const context = useMemo<TaskRowContext>(
    () => ({
      remote,
      query,
      sort: feed.sort,
      filteredLabels,
      teamName: (teamId) =>
        environments.find(({ ownerId }) => ownerId === teamId)?.label ?? "Team",
      pinsLocal: negotiatedSetPinnedServesLocalHome(
        remote?.unaryVersion("epic.setPinned") ?? null,
      ),
      changesKind: (remote?.unaryVersion("epic.setTaskKind") ?? null) !== null,
      actions,
    }),
    [remote, query, feed.sort, filteredLabels, environments, actions],
  );

  const asksMessages =
    !selecting && query.length >= CHAT_SEARCH_BODY_MIN_QUERY_CHARS;
  const messages = useSearch(computer, {
    query: asksMessages ? query : "",
    taskId: null,
    role: "any",
    dates: null,
    minLength: CHAT_SEARCH_BODY_MIN_QUERY_CHARS,
    paused: !active,
  });
  const names = useTaskNames(computer, messages.state, !active);
  const openHit = useCallback(
    ({ epicId, chatId, message }: Hit) =>
      go.openChatId(
        { id: epicId, title: names.get(epicId)?.title || "Untitled task" },
        chatId,
        message && { jump: chatSearchHitJumpTarget(message) },
      ),
    [go, names],
  );
  const { base, more } = messages;
  const hits = useMemo<ResultContext>(
    () => ({ remote, base, tasks: names, open: openHit, more }),
    [remote, base, names, openHit, more],
  );

  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (active && !sameDay(now, Date.now())) setNow(Date.now());
  }, [active, items, now]);
  const taskSections = useMemo(
    () =>
      sectionsOf(items, {
        feed,
        now,
        folds: !selecting && !searching && filterCount === 0,
        unfolded,
        toggleFold: () => setUnfolded((value) => !value),
        asksForMore: asksMessages,
      }),
    [
      items,
      feed,
      now,
      selecting,
      searching,
      filterCount,
      unfolded,
      asksMessages,
    ],
  );
  const messageLines = useMemo(
    () => messageLinesOf(messages.state, computer.name),
    [messages.state, computer.name],
  );
  const sections = useMemo<readonly HistorySection[]>(
    () =>
      !asksMessages || !settled
        ? taskSections
        : [
            ...taskSections,
            {
              key: "messages",
              title:
                `Messages on ${computer.name}` +
                (filterCount ? " · filters don’t apply" : ""),
              action: {
                label: "Refine",
                run: () =>
                  go.push({
                    title: "Search",
                    render: () => <SearchScreen query={query} />,
                  }),
              },
              data: messageLines,
            },
          ],
    [
      asksMessages,
      settled,
      taskSections,
      messageLines,
      computer.name,
      filterCount,
      go,
      query,
    ],
  );

  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    source
      .refresh()
      .then(() => source.get().error !== null)
      .catch(() => true)
      .then((failed) => {
        setRefreshing(false);
        if (failed && items.length > 0)
          toast({ message: "Couldn’t refresh your tasks.", tone: "error" });
      });
  };
  const loadMore = () => void source.loadMore().catch(() => undefined);

  const canSelect =
    remote !== null && items.some((item) => canDeleteHistoryItem(item, true));
  const historyMenu: readonly MenuItem[] = [
    ...(canSelect
      ? [
          {
            title: "Select tasks",
            symbol: "checkmark.circle" as const,
            onPress: start,
          },
        ]
      : []),
    ...(organizes
      ? [
          {
            title: "Manage labels",
            symbol: "tag" as const,
            onPress: () =>
              go.present({
                title: "Labels",
                detents: "half",
                render: () => <ManageLabels computer={computer} />,
              }),
          },
        ]
      : []),
  ];
  useBar(
    selecting
      ? {
          title: picked.size === 1 ? "1 selected" : `${picked.size} selected`,
          left: [{ label: "Cancel", onPress: stop }],
          right: [
            {
              label:
                all === "running"
                  ? "Stop"
                  : all === "incomplete"
                    ? "Try again"
                    : all === "done"
                      ? "Deselect all"
                      : "Select all",
              onPress: toggleAll,
            },
          ],
        }
      : {
          title: "History",
          large: true,
          search: {
            placeholder: "Search tasks and messages",
            onChange: setTyped,
          },
          right: [
            {
              label: filterCount ? `Filters, ${filterCount} on` : "Filters",
              symbol: filterCount
                ? "line.3.horizontal.decrease.circle.fill"
                : "line.3.horizontal.decrease.circle",
              onPress: () => setFiltering(true),
            },
            ...(historyMenu.length
              ? [
                  {
                    label: "More",
                    symbol: "ellipsis" as const,
                    menu: historyMenu,
                  },
                ]
              : []),
          ],
        },
  );

  const rowState = useMemo(() => [picked, openIds], [picked, openIds]);

  return (
    <View style={styles.fill}>
      <SectionList<Line, HistorySection>
        sections={sections}
        keyExtractor={(line) => line.key}
        extraData={rowState}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottom + (selecting ? 96 : 24) },
        ]}
        stickySectionHeadersEnabled
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={14}
        maxToRenderPerBatch={12}
        windowSize={9}
        refreshing={refreshing}
        onRefresh={refresh}
        onEndReachedThreshold={0.8}
        onEndReached={() => {
          if (
            feed.hasMore &&
            !feed.loadingMore &&
            !feed.moreError &&
            !asksMessages
          )
            loadMore();
        }}
        ListHeaderComponent={
          <Controls
            search={search}
            facts={facts}
            selecting={selecting}
            reduced={
              items.length > 0 && historyCoverageIsReduced(feed.completeness)
            }
            supportsKinds={
              remote === null ||
              negotiatedOrganizationHistorySupportsTaskKinds(
                remote.unaryVersion("organization.history"),
              )
            }
            supportsBoth={
              remote === null ||
              negotiatedOrganizationHistorySupportsV14(
                remote.unaryVersion("organization.history"),
              )
            }
            onRetry={refresh}
          />
        }
        renderSectionHeader={({ section }) => (
          <View style={[styles.header, { backgroundColor: colors.background }]}>
            <AppText
              kind="footnote"
              tone={section.key === "preserved" ? "error" : "muted"}
              weight="600"
              accessibilityRole="header"
              numberOfLines={1}
              style={styles.fill}
            >
              {section.title}
            </AppText>
            {section.action && (
              <Pressable
                accessibilityRole="button"
                hitSlop={10}
                onPress={section.action.run}
              >
                <AppText kind="footnote" tone="accent">
                  {section.action.label}
                </AppText>
              </Pressable>
            )}
          </View>
        )}
        renderItem={({ item: line }) => {
          switch (line.kind) {
            case "task":
              return (
                <TaskRow
                  item={line.item}
                  isOpen={openIds.has(line.item.epicId)}
                  picked={picked && picked.has(line.item.epicId)}
                  context={context}
                />
              );
            case "moreTasks":
              return (
                <PrimaryButton
                  kind="secondary"
                  label={
                    feed.moreError
                      ? "Couldn’t load more. Try again"
                      : "Show more tasks"
                  }
                  busy={feed.loadingMore}
                  onPress={loadMore}
                  style={styles.more}
                />
              );
            case "wait":
              return (
                <WaitNote
                  key={query}
                  failing={
                    messages.state?.kind === "loading" && messages.state.failing
                  }
                  brief="Searching messages…"
                />
              );
            default:
              return <Result row={line} context={hits} />;
          }
        }}
        ListEmptyComponent={
          <Empty
            feed={feed}
            search={search}
            waiting={!settled || feed.cloudPagePending}
            retrying={refreshing}
            onRetry={refresh}
            onMore={loadMore}
          />
        }
        ListFooterComponent={
          asksMessages || !items.length ? undefined : feed.moreError ? (
            <PrimaryButton
              kind="secondary"
              label="Couldn’t load more. Try again"
              busy={feed.loadingMore}
              onPress={loadMore}
              style={styles.more}
            />
          ) : feed.loadingMore ? (
            <ActivityIndicator color={colors.muted} style={styles.more} />
          ) : undefined
        }
      />
      {selecting && (
        <View
          style={[
            styles.tools,
            {
              paddingBottom: bottom + 10,
              backgroundColor: colors.background,
              borderColor: colors.border,
            },
          ]}
        >
          {all === "incomplete" && (
            <AppText kind="footnote" tone="muted" style={styles.middle}>
              Some tasks couldn’t be loaded
            </AppText>
          )}
          <View style={styles.toolRow}>
            <PrimaryButton
              kind="secondary"
              label="Sweep worktrees"
              disabled={picked.size === 0 || all === "running"}
              onPress={() => openSweep(go, computer, [...picked])}
              style={styles.fill}
            />
            <PrimaryButton
              kind="destructive"
              label="Delete"
              disabled={picked.size === 0 || all === "running"}
              onPress={() =>
                remove(
                  [...picked],
                  items.filter((item) => picked.has(item.epicId)),
                )
              }
              style={styles.fill}
            />
          </View>
        </View>
      )}
      {filtering && (
        <Sheet
          title="Filters"
          detents="half"
          onClose={() => setFiltering(false)}
        >
          <FilterSheet
            facts={facts}
            sort={feed.sort}
            searching={searching}
            createdSortAvailable={feed.createdSortAvailable}
          />
        </Sheet>
      )}
    </View>
  );
}

/** Loads one more page, or waits for the one already on its way. */
async function nextPage(source: HistorySource): Promise<void> {
  if (!source.get().loadingMore) return source.loadMore();
  await new Promise<void>((resolve) => {
    const stop = source.subscribe(() => {
      if (source.get().loadingMore) return;
      stop();
      resolve();
    });
  });
}

type SelectAll = "idle" | "running" | "incomplete" | "done";

/** Tasks picked for one action. `picked` is null while none are being picked. */
function useSelection(source: HistorySource, feed: HistoryFeed) {
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [all, setAll] = useState<SelectAll>("idle");
  const run = useRef<object | null>(null);
  const stop = useCallback(() => {
    run.current = null;
    setPicked(null);
    setAll("idle");
  }, []);
  useEffect(
    () => () => {
      run.current = null;
    },
    [source],
  );
  const start = () => setPicked(new Set());
  const pick = useCallback((item: HistoryItem) => {
    run.current = null;
    setAll("idle");
    setPicked((held) => {
      const next = new Set(held);
      if (!next.delete(item.epicId)) next.add(item.epicId);
      return next;
    });
  }, []);
  const eligible = (rows: readonly HistoryItem[]) =>
    new Set(
      rows
        .filter((item) => canDeleteHistoryItem(item, true))
        .map((item) => item.epicId),
    );
  const everyPage = async () => {
    const mine = {};
    run.current = mine;
    setAll("running");
    setPicked(eligible(source.get().items));
    while (source.get().hasMore) {
      await nextPage(source);
      if (run.current !== mine) return;
      setPicked(eligible(source.get().items));
      if (source.get().moreError !== null) {
        setAll("incomplete");
        return;
      }
    }
    setAll("done");
  };
  const toggleAll = () => {
    if (all === "running") {
      run.current = null;
      setAll("idle");
    } else if (all === "done") {
      setPicked(new Set());
      setAll("idle");
    } else
      void everyPage().catch(() => {
        if (run.current !== null) setAll("incomplete");
      });
  };
  // A task that left the list cannot stay picked unseen.
  const kept = useMemo(() => {
    if (picked === null || feed.status !== "ready") return picked;
    const listed = new Set(feed.items.map((item) => item.epicId));
    const next = new Set([...picked].filter((id) => listed.has(id)));
    return next.size === picked.size ? picked : next;
  }, [picked, feed]);
  return { picked: kept, all, pick, start, stop, toggleAll };
}

function sectionsOf(
  items: readonly HistoryItem[],
  {
    feed,
    now,
    folds,
    unfolded,
    toggleFold,
    asksForMore,
  }: {
    feed: HistoryFeed;
    now: number;
    /** Pinned tasks past the first two are folded away. */
    folds: boolean;
    unfolded: boolean;
    toggleFold: () => void;
    /** Paging is a button, because something follows the tasks. */
    asksForMore: boolean;
  },
): readonly HistorySection[] {
  const line = (item: HistoryItem): Line => ({
    kind: "task",
    key: item.id,
    item,
  });
  const preserved = items.filter((item) => item.isPreservedOrphan === true);
  const ordinary = items.filter((item) => item.isPreservedOrphan !== true);
  const sections: HistorySection[] = preserved.length
    ? [
        {
          key: "preserved",
          title: "Deleted — unsynced edits kept",
          action: null,
          data: preserved.map(line),
        },
      ]
    : [];
  for (const group of groupHistoryRows(ordinary, feed.sort, now)) {
    const fold =
      folds && group.key === "pinned" && group.items.length > PINNED_SHOWN;
    const shown =
      fold && !unfolded ? group.items.slice(0, PINNED_SHOWN) : group.items;
    sections.push({
      key: group.key,
      title: group.label,
      action: fold
        ? {
            label: historyPinnedFoldLabel({
              unfolded,
              items: ordinary,
              hasNextPage: feed.hasMore,
            }),
            run: toggleFold,
          }
        : null,
      data: shown.map(line),
    });
  }
  const last = sections.at(-1);
  if (asksForMore && feed.hasMore && last)
    sections[sections.length - 1] = {
      ...last,
      data: [...last.data, { kind: "moreTasks", key: "more tasks" }],
    };
  return sections;
}

function messageLinesOf(
  state: SearchState | null,
  computer: string,
): readonly Line[] {
  if (state === null || state.kind === "loading")
    return [{ kind: "wait", key: "messages:wait" }];
  if (state.kind !== "ready")
    return [
      {
        kind: "note",
        key: "messages:none",
        text: "Message search isn’t available right now.",
      },
    ];
  const lines = resultRows(state).filter(
    (row) =>
      row.kind === "messages" ||
      (row.kind === "more" && row.section === "messages"),
  );
  return lines.length
    ? lines
    : [
        {
          kind: "note",
          key: "messages:none",
          text: `No messages match on ${computer}. Messages on other computers aren’t searched.`,
        },
      ];
}

function Controls({
  search,
  facts,
  selecting,
  reduced,
  supportsKinds,
  supportsBoth,
  onRetry,
}: {
  search: HistorySearchState;
  facts: FilterFacts;
  selecting: boolean;
  reduced: boolean;
  supportsKinds: boolean;
  /** Whether a kind and labels can be asked for together. */
  supportsBoth: boolean;
  onRetry: () => void;
}) {
  const { colors } = useAppearance();
  const { update } = useHistorySearchStore.getState();
  const chosen = search.taskKinds ?? [];
  const blocked = !supportsBoth && (search.labelNames?.length ?? 0) > 0;
  const chips = useMemo(() => {
    const all = filterSections(search, facts).flatMap((section) =>
      section.options.map((option) => ({
        section,
        option,
        on: section.selected.has(option.value),
      })),
    );
    return [
      ...all.filter((chip) => chip.on),
      ...all.filter(
        ({ section, on }) =>
          !selecting && !on && section.group === "label" && section.canAdd,
      ),
    ];
  }, [search, facts, selecting]);
  return (
    <View>
      {!selecting && (supportsKinds || chosen.length > 0) && (
        <Segmented
          label="Kind"
          value={chosen.length === 1 ? chosen[0] : "all"}
          options={kinds}
          onChange={(value) => {
            if (!blocked || value === "all")
              update({ taskKinds: value === "all" ? [] : [value] });
            else toast({ message: "Update to combine Type and Labels." });
          }}
          style={styles.kinds}
        />
      )}
      {chips.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.chips}
        >
          {chips.map(({ section, option, on }) => (
            <View key={`${section.group}:${option.value}`} style={styles.chip}>
              {option.icon === null && <LabelDot color={option.color} />}
              <Chip
                label={option.label}
                symbol={on ? "xmark" : undefined}
                selected={on}
                onPress={() => update(section.toggle(option.value))}
              />
            </View>
          ))}
        </ScrollView>
      )}
      {reduced && (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Reads the list again"
          onPress={onRetry}
          style={styles.reduced}
        >
          <Symbol
            name="exclamationmark.triangle"
            size={14}
            color={colors.notice}
          />
          <AppText kind="footnote" tone="muted" style={styles.fill}>
            Some tasks may be missing from this list.
          </AppText>
          <AppText kind="footnote" tone="accent">
            Retry
          </AppText>
        </Pressable>
      )}
    </View>
  );
}

function Empty({
  feed,
  search,
  waiting,
  retrying,
  onRetry,
  onMore,
}: {
  feed: HistoryFeed;
  search: HistorySearchState;
  waiting: boolean;
  retrying: boolean;
  onRetry: () => void;
  onMore: () => void;
}) {
  const { update } = useHistorySearchStore.getState();
  if (waiting) return <SkeletonRows count={9} />;
  if (
    feed.status === "failed" ||
    feed.completeness?.cloudPage === "unavailable"
  )
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load your tasks"
        detail={feed.error ?? undefined}
        action={{ label: "Try again", onPress: onRetry, busy: retrying }}
      />
    );
  if (feed.chatHostFilterUnsupported)
    return (
      <EmptyState
        symbol="desktopcomputer"
        title="Can’t filter by computer here"
        detail="Clear the Computers filter to see your tasks."
        action={{
          label: "Clear filter",
          onPress: () => update({ chatHosts: [] }),
        }}
      />
    );
  if (feed.filterUnsupported) {
    const { title, detail } = unsupportedHistoryFilterMessage(
      feed.filterUnsupported,
    );
    return (
      <EmptyState
        symbol="line.3.horizontal.decrease.circle"
        title={title}
        detail={detail}
      />
    );
  }
  const none = historyNoMatches(search);
  if (!none)
    return (
      <EmptyState
        symbol="square.stack.3d.up"
        title="No tasks yet"
        detail="Tasks you start show up here."
      />
    );
  return (
    <EmptyState
      symbol="magnifyingglass"
      title={none.title}
      action={
        feed.hasMore
          ? { label: "Look further", onPress: onMore, busy: feed.loadingMore }
          : none.patch.query === undefined
            ? { label: none.action, onPress: () => update(none.patch) }
            : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 36,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 4,
  },
  kinds: { marginHorizontal: 16, marginTop: 8 },
  chips: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  chip: { flexDirection: "row", alignItems: "center", gap: 5 },
  reduced: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 16,
  },
  more: { marginHorizontal: 16, marginVertical: 12 },
  middle: { textAlign: "center" },
  toolRow: { flexDirection: "row", gap: 10 },
  tools: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
