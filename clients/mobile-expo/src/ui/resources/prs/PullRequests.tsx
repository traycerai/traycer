import {
  formatPrBaseFromHead,
  formatPrRowTitle,
  formatPrStackCount,
  formatPrStateLabel,
  fullyIdentifiedPrBase,
  prChecksSummary,
  prRowIdentityLabel,
  prRowTitleText,
  prSearchSegments,
  prSearchTerms,
} from "@/lib/pr/pr-list-projection";
import { REVIEW_DECISION_LABEL } from "@/lib/pr/pr-review-decision-label";
import { prReviewDecisionTone } from "@/components/epic-canvas/pr/pr-detail-tone";
import {
  PR_STATE_FILTERS,
  usePrPanelStore,
  type PrStateFilter,
} from "@/stores/epics/pr-panel-store";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import type { SFSymbol } from "expo-symbols";
import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import type { TaskLive } from "../../../live/directory/task";
import { common, useAppearance } from "../../appearance";
import {
  AppText,
  ContextMenu,
  EmptyState,
  MenuButton,
  SearchField,
  SkeletonRows,
  Symbol,
} from "../../parts";
import { useNavigator, type TaskRef } from "../../shell/navigator";
import type { Source } from "../read";
import {
  Badge,
  Banner,
  githubItems,
  prFace,
  SourceNotice,
  StateIcon,
  toneOf,
  When,
} from "./look";
import {
  matchesElsewhere,
  prListRows,
  type PrListRow,
  type PrStack,
  type Rail,
} from "./list-rows";
import { censusOf, Owners, useTaskLive } from "./owners";
import { PrScreen } from "./PrScreen";
import { usePrList, type PrAddress } from "./streams";

const reviewSymbols: Record<
  NonNullable<PrLightItem["reviewDecision"]>,
  SFSymbol
> = {
  approved: "checkmark",
  changes_requested: "xmark",
  review_required: "eye",
};
const checkSymbols = {
  ok: "checkmark",
  fail: "xmark",
  pending: "clock",
  none: "circle.dashed",
} as const;

function filterLabel(state: PrStateFilter) {
  return state === "all" ? "All" : formatPrStateLabel(state);
}

/** The pull requests made from this task's branches. */
export function PullRequests({ remote, task }: Source) {
  const { data, error, unsupported, refreshing, refresh } = usePrList(
    remote,
    task,
  );
  const census = useTaskLive(task, censusOf);
  const navigator = useNavigator();
  const state = usePrPanelStore((store) => store.stateFilter);
  const setState = usePrPanelStore((store) => store.setStateFilter);
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const items = data?.items;
  const hostId = remote?.hostId ?? "sample";
  const rows = useMemo(
    () =>
      items === undefined
        ? []
        : prListRows({ items, state, query, folded, hostId }),
    [items, state, query, folded, hostId],
  );
  const terms = useMemo(() => prSearchTerms(query), [query]);
  const fold = useCallback((label: string) => {
    setFolded((held) => {
      const next = new Set(held);
      if (!next.delete(label)) next.add(label);
      return next;
    });
  }, []);
  const open = useCallback(
    (item: PrLightItem) => {
      const place = addressOf(item);
      if (place === null) return;
      navigator.push({
        title: formatPrRowTitle(item),
        render: () => <PrScreen remote={remote} task={task} place={place} />,
      });
    },
    [navigator, remote, task],
  );

  if (unsupported)
    return (
      <EmptyState
        symbol="arrow.down.circle"
        title="Update required to view pull requests"
        detail="Update Traycer on this computer."
      />
    );
  if (data === null || items === undefined)
    return error === null ? (
      <SkeletonRows count={5} />
    ) : (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load pull requests"
        detail={error}
        action={{ label: "Retry", onPress: refresh, busy: refreshing }}
      />
    );
  const { sourceStatus, notice } = data;
  const missing = sourceStatus === "gh-unavailable";
  const failed =
    error !== null || sourceStatus === "error" || sourceStatus === "partial";
  if (items.length === 0 && !missing && !failed)
    return (
      <EmptyState
        symbol="arrow.triangle.pull"
        title="No pull requests found for this task yet"
        detail="PRs are discovered from the branches agents worked on."
        action={{ label: "Refresh", onPress: refresh, busy: refreshing }}
      />
    );
  const searching = terms.length > 0;
  const elsewhere = matchesElsewhere(items, state, query);
  const noun = state === "all" ? "pull requests" : `${state} pull requests`;
  return (
    <>
      <View style={styles.tools}>
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Search pull requests"
          style={common.fill}
        />
        <MenuButton
          items={PR_STATE_FILTERS.map((option) => ({
            title: filterLabel(option),
            selected: option === state,
            onPress: () => setState(option),
          }))}
        >
          <FilterFace label={filterLabel(state)} />
        </MenuButton>
      </View>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.list}
        initialNumToRender={10}
        windowSize={9}
        refreshing={refreshing}
        onRefresh={refresh}
        ListHeaderComponent={
          <>
            {notice !== null && <SourceNotice notice={notice} />}
            {missing && (
              <Banner tone="notice" title="GitHub CLI unavailable">
                Install and sign in to the GitHub CLI (gh auth login) on this
                computer to refresh. Cached rows stay visible.
              </Banner>
            )}
            {failed && !missing && (
              <Banner tone="error" title="Could not refresh pull requests">
                {error ?? "Showing last-known data. Recovery is automatic."}
              </Banner>
            )}
          </>
        }
        ListEmptyComponent={
          items.length === 0 ? undefined : searching ? (
            <EmptyState
              symbol="magnifyingglass"
              title={`No ${noun} match “${query.trim()}”`}
              detail={
                elsewhere === 0
                  ? undefined
                  : elsewhere === 1
                    ? "1 match in other states"
                    : `${elsewhere} matches in other states`
              }
              action={
                elsewhere > 0
                  ? { label: "Show all", onPress: () => setState("all") }
                  : { label: "Clear search", onPress: () => setQuery("") }
              }
            />
          ) : (
            <EmptyState
              symbol="arrow.triangle.pull"
              title={`No ${noun}`}
              action={{ label: "Show all", onPress: () => setState("all") }}
            />
          )
        }
        renderItem={({ item }) => (
          <ListItem
            row={item}
            terms={terms}
            census={census}
            task={task}
            foldable={!searching}
            onFold={fold}
            onOpen={open}
          />
        )}
      />
    </>
  );
}

function addressOf(item: PrLightItem): PrAddress | null {
  const known = fullyIdentifiedPrBase(item);
  return known && { githubHost: known.githubHost, ...known.base };
}

function FilterFace({ label }: { label: string }) {
  const { colors } = useAppearance();
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={`Show ${label} pull requests`}
      style={[styles.filter, { backgroundColor: colors.fill }]}
    >
      <AppText kind="subhead">{label}</AppText>
      <Symbol name="chevron.up.chevron.down" size={11} color={colors.muted} />
    </View>
  );
}

const ListItem = memo(function ListItem({
  row,
  terms,
  census,
  task,
  foldable,
  onFold,
  onOpen,
}: {
  row: PrListRow;
  terms: readonly string[];
  census: TaskLive["census"] | null;
  task: TaskRef;
  foldable: boolean;
  onFold: (label: string) => void;
  onOpen: (item: PrLightItem) => void;
}) {
  const { colors } = useAppearance();
  switch (row.kind) {
    case "repo":
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${row.label}, ${row.count}`}
          accessibilityState={{ expanded: row.open, disabled: !foldable }}
          disabled={!foldable}
          onPress={() => onFold(row.label)}
          style={styles.repo}
        >
          <Symbol name="folder" size={13} color={colors.muted} />
          <AppText
            kind="footnote"
            tone="muted"
            weight="600"
            numberOfLines={1}
            ellipsizeMode="middle"
            style={common.fill}
          >
            {row.label}
          </AppText>
          <AppText kind="footnote" tone="muted">
            {row.count}
          </AppText>
          <Symbol
            name={row.open ? "chevron.down" : "chevron.right"}
            size={11}
            weight="semibold"
            color={colors.muted}
          />
        </Pressable>
      );
    case "stack":
      return <StackHead stack={row.stack} />;
    case "absent":
      return (
        <Railed rail={row.rail} node="dashed">
          <AppText kind="footnote" tone="muted" style={styles.line}>
            {row.count === 1
              ? "1 layer not in this task"
              : `${row.count} layers not in this task`}
          </AppText>
        </Railed>
      );
    case "base":
      return (
        <Railed rail={row.rail} node="base">
          <AppText
            kind="footnote"
            tone="muted"
            numberOfLines={1}
            ellipsizeMode="middle"
            style={styles.line}
          >
            {row.name}
          </AppText>
        </Railed>
      );
    case "pull": {
      const pull = (
        <PullRow
          item={row.item}
          terms={terms}
          census={census}
          task={task}
          onOpen={onOpen}
        />
      );
      return row.rail === null ? (
        pull
      ) : (
        <Railed rail={row.rail} node="solid">
          {pull}
        </Railed>
      );
    }
  }
});

function StackHead({ stack }: { stack: PrStack }) {
  const { colors } = useAppearance();
  return (
    <View style={styles.stack}>
      <Symbol name="square.3.layers.3d" size={13} color={colors.muted} />
      <AppText
        kind="footnote"
        tone="muted"
        numberOfLines={1}
        style={common.fill}
      >
        {`${stack.number === null ? "Stack" : `Stack #${stack.number}`} → ${stack.baseRefName ?? "unknown"}`}
      </AppText>
      <AppText kind="footnote" tone="muted">
        {formatPrStackCount(stack)}
      </AppText>
    </View>
  );
}

/** One stop on the line that joins the layers of a stack. */
function Railed({
  rail,
  node,
  children,
}: {
  rail: Rail;
  node: "solid" | "dashed" | "base";
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  const line = { backgroundColor: colors.border };
  return (
    <View style={styles.railed}>
      <View accessible={false} style={styles.rail}>
        <View style={[styles.track, rail === "next" && line]} />
        <View
          style={[
            styles.stop,
            { borderColor: colors.muted },
            node === "solid" && { backgroundColor: colors.muted },
            node === "dashed" && styles.dashed,
          ]}
        />
        <View style={[styles.track, node !== "base" && line]} />
      </View>
      <View style={common.fill}>{children}</View>
    </View>
  );
}

function PullRow({
  item,
  terms,
  census,
  task,
  onOpen,
}: {
  item: PrLightItem;
  terms: readonly string[];
  census: TaskLive["census"] | null;
  task: TaskRef;
  onOpen: (item: PrLightItem) => void;
}) {
  const { colors } = useAppearance();
  const face = prFace(item);
  const checks = prChecksSummary(item.checksRollup);
  const review = item.reviewDecision;
  const known = addressOf(item) !== null;
  return (
    <ContextMenu
      items={[
        {
          title: "Open",
          symbol: "arrow.triangle.pull",
          disabled: !known,
          onPress: () => onOpen(item),
        },
        ...githubItems(item.prUrl),
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={formatPrRowTitle(item)}
        disabled={!known}
        onPress={() => onOpen(item)}
        style={({ pressed }) => [
          styles.pull,
          { borderColor: colors.border },
          item.state === "closed" && styles.closed,
          pressed && { backgroundColor: colors.selected },
        ]}
      >
        <View style={styles.icon}>
          <StateIcon face={face} size={17} />
        </View>
        <View style={[common.fill, styles.facts]}>
          <AppText kind="callout" weight="600" numberOfLines={2}>
            {prSearchSegments(
              prRowTitleText(item) ?? "Untitled pull request",
              terms,
            ).map((segment) => (
              <Text
                key={segment.start}
                style={segment.match && { color: colors.accent }}
              >
                {segment.text}
              </Text>
            ))}
          </AppText>
          <View style={styles.meta}>
            <AppText
              kind="footnote"
              tone="muted"
              numberOfLines={1}
              ellipsizeMode="middle"
              style={common.fill}
            >
              {`${prRowIdentityLabel(item)} · ${formatPrBaseFromHead(item)}`}
            </AppText>
            {item.updatedAt !== null && <When at={item.updatedAt} />}
          </View>
          <View style={styles.badges}>
            {checks !== null && (
              <Badge
                symbol={checkSymbols[checks.tone]}
                label={checks.label}
                tone={toneOf[checks.tone]}
                spoken={checks.detail}
              />
            )}
            {review !== null && (
              <Badge
                symbol={reviewSymbols[review]}
                label={REVIEW_DECISION_LABEL[review]}
                tone={toneOf[prReviewDecisionTone(review)]}
                spoken={REVIEW_DECISION_LABEL[review]}
              />
            )}
            {!!item.commentCount && (
              <Badge
                symbol="bubble.left"
                label={String(item.commentCount)}
                tone="muted"
                spoken={`${item.commentCount} ${item.commentCount === 1 ? "comment" : "comments"}`}
              />
            )}
            {item.liveness === "cache-only" && (
              <Badge
                symbol={null}
                label="Not live"
                tone="muted"
                spoken="Not live"
              />
            )}
          </View>
          <Owners owners={item.owners} census={census} task={task} />
        </View>
      </Pressable>
    </ContextMenu>
  );
}

const styles = StyleSheet.create({
  tools: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: 16,
    marginVertical: 10,
  },
  filter: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 38,
    borderRadius: 19,
    paddingHorizontal: 14,
  },
  list: { paddingBottom: 40 },
  repo: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 40,
    paddingHorizontal: 16,
  },
  stack: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 32,
    paddingHorizontal: 16,
  },
  railed: { flexDirection: "row" },
  rail: { width: 28, paddingLeft: 12, alignItems: "center" },
  track: { flex: 1, width: 2 },
  stop: { width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
  dashed: { borderStyle: "dashed" },
  line: { paddingHorizontal: 16, paddingVertical: 8 },
  pull: {
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  closed: { opacity: 0.7 },
  icon: { paddingTop: 2 },
  facts: { gap: 5 },
  meta: { flexDirection: "row", alignItems: "center", gap: 8 },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
