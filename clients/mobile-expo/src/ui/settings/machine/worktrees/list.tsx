import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  SectionList,
  StyleSheet,
  View,
  type ListViewToken,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WORKTREE_TIER_LABEL } from "@traycer-clients/shared/worktree/classify-worktree";
import { buildTaskMergeRollups } from "@/lib/worktree/task-merge-rollup";
import { useSampledNowForDisplay } from "@/lib/relative-time";
import {
  useWorktreesSettingsViewStore,
  WORKTREE_INACTIVE_DAYS_BOUNDS,
} from "@/stores/settings/worktrees-settings-view-store";
import { useAppearance } from "../../../appearance";
import { AppText, haptic, PrimaryButton, Symbol } from "../../../parts";
import { Group, Note, Row, ScopeLine, useListProps } from "../../controls";
import { useBarButtons, useSettings, type BarButton } from "../../frame";
import { useDeleting, useWorktreeActions, type HostWorktrees } from "./actions";
import { BulkDelete } from "./bulk";
import { InactiveDays } from "./days";
import { settleDeletes, watchDeletes } from "./deletes";
import type { Listing } from "./listing";
import {
  canSelect,
  checkingReason,
  filterGaps,
  groupByRepository,
  hasFilters,
  narrow,
  nothingShown,
  plural,
  rowsOf,
  selectsWithAll,
  tiersToOffer,
  type Narrowing,
  type RepositoryGroup,
  type WorktreeRow,
} from "./model";
import { WorktreePage } from "./page";
import { Card, useAgo } from "./parts";
import { DeleteFront, DeleteStrip } from "./progress";
import { Worktree } from "./row";
import { useTaskTitles } from "./titles";

const NONE: ReadonlySet<string> = new Set();

interface Section extends RepositoryGroup {
  readonly data: readonly WorktreeRow[];
}

type MenuEntry = NonNullable<BarButton["menu"]>[number];

function item(
  label: string,
  symbol: MenuEntry["symbol"],
  checked: boolean,
  onPress: () => void,
): MenuEntry {
  return {
    label,
    symbol,
    checked,
    destructive: false,
    disabled: false,
    onPress,
  };
}

/** One computer's worktrees, by repository. */
export function WorktreesList({
  worktrees,
  search,
  header,
}: {
  worktrees: HostWorktrees;
  search: string;
  /** Rows about this computer, above its worktrees. */
  header: ReactNode;
}) {
  const { source, remote, editable } = worktrees;
  const { open, present, push } = useSettings();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const { contentContainerStyle, ...listProps } = useListProps();
  const listing = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const { entries, overlays, loading } = listing;
  const rows = useMemo(() => rowsOf(entries, overlays), [entries, overlays]);
  const titles = useTaskTitles(remote, entries);
  const rollups = useMemo(
    () => buildTaskMergeRollups(rows.map((row) => row.entry)),
    [rows],
  );
  const actions = useWorktreeActions(worktrees);
  const deleting = useDeleting(remote);

  const view = useWorktreesSettingsViewStore();
  const { sortMode, tierFilters: tiers, inactiveDays } = view;
  const query = useDeferredValue(search);
  const now = useSampledNowForDisplay(inactiveDays !== null);
  const narrowing = useMemo<Narrowing>(
    () => ({ search: query, tiers, inactiveDays }),
    [query, tiers, inactiveDays],
  );
  const groups = useMemo(
    () => groupByRepository(narrow(rows, titles, narrowing, now), sortMode),
    [rows, titles, narrowing, now, sortMode],
  );
  const [folded, setFolded] = useState(NONE);
  const sections = useMemo(
    () =>
      groups.map((group): Section => ({
        ...group,
        data: folded.has(group.key) ? [] : group.rows,
      })),
    [groups, folded],
  );
  const visible = useMemo(
    () => sections.flatMap((section) => section.data),
    [sections],
  );

  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const selecting = picked !== null;
  const targets = visible.filter(
    (row) => picked?.has(row.path) && canSelect(row, deleting),
  );
  const all = visible.filter((row) => selectsWithAll(row, deleting));
  const allPicked = all.length > 0 && all.every((row) => picked?.has(row.path));
  const stopSelecting = useCallback(() => setPicked(null), []);

  useEffect(() => source.sweep(), [source]);
  useEffect(
    () => (remote === null ? undefined : watchDeletes(remote.hostId)),
    [remote],
  );
  useEffect(() => {
    if (remote === null || entries === null) return;
    settleDeletes(
      remote.hostId,
      new Set(entries.map((entry) => entry.worktreePath)),
    );
  }, [remote, entries]);

  const [onViewable] = useState(
    () =>
      ({ viewableItems }: { viewableItems: readonly ListViewToken[] }) =>
        source.show(
          // A repository's header is reported too, without an index.
          viewableItems.flatMap(({ item: row, index }) =>
            typeof index === "number" ? [(row as WorktreeRow).path] : [],
          ),
        ),
  );

  const press = useCallback(
    (row: WorktreeRow) => {
      if (!selecting) {
        push({
          title: "Worktree",
          body: <WorktreePage worktrees={worktrees} path={row.path} />,
        });
        return;
      }
      haptic("selection");
      setPicked((old) => {
        const next = new Set(old);
        if (!next.delete(row.path)) next.add(row.path);
        return next;
      });
    },
    [selecting, push, worktrees],
  );
  function fold(section: Section) {
    const next = new Set(folded);
    if (!next.delete(section.key)) {
      next.add(section.key);
      if (picked !== null)
        setPicked(
          new Set(
            [...picked].filter(
              (path) => !section.rows.some((row) => row.path === path),
            ),
          ),
        );
    }
    setFolded(next);
  }
  function remove() {
    if (targets.length === 1) {
      actions.remove(targets[0]);
      return;
    }
    present({
      title: "Delete worktrees",
      detents: [0.6, 1],
      body: (
        <BulkDelete
          source={source}
          remote={remote}
          paths={new Set(targets.map((row) => row.path))}
          visible={new Set(visible.map((row) => row.path))}
          onStarted={stopSelecting}
        />
      ),
    });
  }

  const allFolded =
    groups.length > 0 && groups.every((group) => folded.has(group.key));
  const filtered = hasFilters(narrowing);
  useBarButtons(
    "right",
    selecting
      ? [
          {
            label: allPicked ? "Deselect all" : "Select all",
            symbol: null,
            disabled: all.length === 0,
            menu: null,
            onPress: () =>
              setPicked(
                allPicked ? new Set() : new Set(all.map((row) => row.path)),
              ),
          },
          {
            label: "Done",
            symbol: null,
            disabled: false,
            menu: null,
            onPress: stopSelecting,
          },
        ]
      : [
          {
            label: filtered ? "Sort and filter, filters on" : "Sort and filter",
            symbol: filtered
              ? "line.3.horizontal.decrease.circle.fill"
              : "line.3.horizontal.decrease.circle",
            disabled: false,
            onPress: () => undefined,
            menu: [
              item("Newest first", null, sortMode === "newest", () =>
                view.setSortMode("newest"),
              ),
              item("Oldest first", null, sortMode === "oldest", () =>
                view.setSortMode("oldest"),
              ),
              item(
                "All states",
                null,
                tiers.length === 0,
                view.clearTierFilters,
              ),
              ...tiersToOffer(rows, tiers).map((tier) =>
                item(
                  WORKTREE_TIER_LABEL[tier],
                  null,
                  tiers.includes(tier),
                  () => view.toggleTierFilter(tier),
                ),
              ),
              item(
                inactiveDays === null
                  ? "Last active: any time"
                  : `Last active: ${inactiveDays}+ days ago`,
                "clock",
                inactiveDays !== null,
                () =>
                  present({
                    title: "Last active",
                    detents: "fit",
                    body: <InactivityFilter />,
                  }),
              ),
            ],
          },
          {
            label: "More",
            symbol: "ellipsis",
            disabled: false,
            onPress: () => undefined,
            menu: [
              ...(editable && visible.length > 0
                ? [
                    item("Select worktrees", "checkmark.circle", false, () =>
                      setPicked(new Set()),
                    ),
                  ]
                : []),
              ...(groups.length > 1
                ? [
                    item(
                      allFolded ? "Expand all" : "Collapse all",
                      allFolded
                        ? "arrow.up.and.line.horizontal.and.arrow.down"
                        : "arrow.down.and.line.horizontal.and.arrow.up",
                      false,
                      () =>
                        setFolded(
                          allFolded
                            ? NONE
                            : new Set(groups.map((group) => group.key)),
                        ),
                    ),
                  ]
                : []),
              item(
                "Refresh",
                "arrow.clockwise",
                false,
                () => void source.refresh(),
              ),
              item("Manage hosts…", "laptopcomputer", false, () =>
                open("host", null),
              ),
            ],
          },
        ],
  );

  const gaps = filtered ? filterGaps(rows) : null;
  const checking = checkingReason(targets);
  return (
    <View style={styles.fill}>
      {remote !== null && <DeleteFront remote={remote} />}
      <SectionList<WorktreeRow, Section>
        {...listProps}
        contentContainerStyle={[
          contentContainerStyle,
          selecting && { paddingBottom: bottom + 120 },
        ]}
        sections={sections}
        keyExtractor={(row) => row.path}
        stickySectionHeadersEnabled={false}
        initialNumToRender={10}
        maxToRenderPerBatch={10}
        windowSize={7}
        refreshing={listing.refreshing}
        onRefresh={() => void source.refresh()}
        onViewableItemsChanged={onViewable}
        ListHeaderComponent={
          <View style={styles.header}>
            <ScopeLine />
            {header}
            {remote !== null && <DeleteStrip remote={remote} />}
            {listing.problem !== null && entries !== null && (
              <Group>
                <Row
                  label="Some worktrees could not be loaded"
                  detail={[
                    listing.problem,
                    "The list below is incomplete. Try again",
                  ]
                    .filter(Boolean)
                    .join("\n")}
                  symbol="exclamationmark.triangle"
                  chevron={false}
                  onPress={source.retry}
                />
              </Group>
            )}
            {gaps !== null && <Note>{gaps}</Note>}
          </View>
        }
        ListEmptyComponent={
          <Nothing
            listing={listing}
            onRetry={source.retry}
            reason={nothingShown(rows, titles, narrowing)}
            onClear={
              filtered
                ? () => {
                    view.clearTierFilters();
                    view.setInactiveDays(null);
                  }
                : null
            }
          />
        }
        ListFooterComponent={
          loading && entries !== null && entries.length > 0 ? (
            <ActivityIndicator color={colors.muted} style={styles.more} />
          ) : listing.at === null ? undefined : (
            <Updated at={listing.at} />
          )
        }
        renderSectionHeader={({ section }) => (
          <SectionTitle
            section={section}
            folded={folded.has(section.key)}
            onPress={() => fold(section)}
          />
        )}
        renderItem={({ item: row, index, section }) => (
          <Card first={index === 0} last={index === section.data.length - 1}>
            <Worktree
              row={row}
              titles={titles}
              rollups={rollups}
              editable={editable}
              deleting={deleting.has(row.path)}
              picked={picked === null ? null : picked.has(row.path)}
              selectable={canSelect(row, deleting)}
              actions={actions}
              onPress={press}
            />
          </Card>
        )}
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
          {checking !== null && (
            <AppText kind="footnote" tone="muted" style={styles.middle}>
              {checking}
            </AppText>
          )}
          <PrimaryButton
            kind="destructive"
            label={
              targets.length === 0
                ? "Delete worktrees"
                : `Delete ${plural(targets.length, "worktree")}`
            }
            disabled={targets.length === 0 || checking !== null}
            onPress={remove}
          />
        </View>
      )}
    </View>
  );
}

function SectionTitle({
  section,
  folded,
  onPress,
}: {
  section: Section;
  folded: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${section.label}, ${plural(section.rows.length, "worktree")}`}
      accessibilityState={{ expanded: !folded }}
      onPress={onPress}
      style={styles.title}
    >
      <AppText kind="subhead" tone="muted" weight="600" style={styles.grow}>
        {section.label}
      </AppText>
      <AppText kind="subhead" tone="muted">
        {section.rows.length}
      </AppText>
      <Symbol
        name={folded ? "chevron.right" : "chevron.down"}
        size={12}
        color={colors.muted}
      />
    </Pressable>
  );
}

function Nothing({
  listing,
  reason,
  onRetry,
  onClear,
}: {
  listing: Listing;
  reason: string;
  onRetry: () => void;
  /** Null while no filter is on. */
  onClear: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const { entries, problem, loading } = listing;
  if (problem !== null && entries === null)
    return (
      <Group>
        <Row
          label="Couldn’t load worktrees."
          detail="Try again"
          symbol="arrow.clockwise"
          chevron={false}
          onPress={onRetry}
        />
      </Group>
    );
  if (entries === null || (entries.length === 0 && loading))
    return (
      <ActivityIndicator
        style={styles.more}
        accessibilityLabel="Loading worktrees"
        color={colors.muted}
      />
    );
  if (entries.length === 0)
    return <Note>No worktrees created on this host.</Note>;
  return (
    <View style={styles.nothing}>
      <Note>{reason}</Note>
      {onClear !== null && (
        <Group>
          <Row label="Clear filters" chevron={false} onPress={onClear} />
        </Group>
      )}
    </View>
  );
}

function Updated({ at }: { at: number }) {
  return (
    <View style={styles.more}>
      <Note>{`Updated ${useAgo(at)}`}</Note>
    </View>
  );
}

function InactivityFilter() {
  const inactiveDays = useWorktreesSettingsViewStore(
    (state) => state.inactiveDays,
  );
  const setInactiveDays = useWorktreesSettingsViewStore(
    (state) => state.setInactiveDays,
  );
  return (
    <Group>
      <InactiveDays
        days={inactiveDays}
        bounds={WORKTREE_INACTIVE_DAYS_BOUNDS}
        anyTime
        disabled={false}
        onCommit={setInactiveDays}
      />
    </Group>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1 },
  middle: { textAlign: "center" },
  header: { gap: 20 },
  title: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 24,
    paddingBottom: 8,
    minHeight: 44,
  },
  nothing: { gap: 14, paddingTop: 24 },
  more: { paddingVertical: 20 },
  tools: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
