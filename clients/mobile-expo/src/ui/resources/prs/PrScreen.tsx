import {
  formatPrChecksValue,
  prChecksTone,
} from "@/components/epic-canvas/pr/pr-detail-tone";
import type { PrAttentionQueue } from "@/lib/pr/pr-attention-queue";
import { groupPrChecks, prCheckContextKey } from "@/lib/pr/pr-check-groups";
import { groupPrConversation } from "@/lib/pr/pr-conversation";
import { formatPrActorName } from "@/lib/pr/pr-detail-projection";
import {
  PR_DETAIL_TABS,
  prDetailViewKey,
  usePrDetailTab,
  usePrDetailViewStore,
  type PrDetailTabId,
} from "@/stores/epics/pr-detail-view-store";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { useCallback, useMemo, useRef, type ReactElement } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { common, useAppearance } from "../../appearance";
import {
  AppText,
  Chip,
  Count,
  EmptyState,
  MenuButton,
  SkeletonRows,
  Symbol,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, type TaskRef } from "../../shell/navigator";
import { Stats } from "../diff/FileDiffScreen";
import { MONO } from "../files/CodeView";
import type { Live } from "../read";
import { Entry, Orphans } from "./Feedback";
import { CheckRow, CommitRow, FileRow } from "./Lists";
import {
  Badge,
  Banner,
  Face,
  githubItems,
  prFace,
  SourceNotice,
  StatePill,
  toneOf,
  type PrFace,
} from "./look";
import { Attention, attentionOf, Description } from "./Overview";
import { Fold, Nothing, Summary, WebLink } from "./pieces";
import { PrDiffScreen } from "./PrDiffScreen";
import { useSendTo, type SendTo } from "./send";
import { usePrDetail, type PrAddress, type PrDetail } from "./streams";

const tabNames: Record<PrDetailTabId, string> = {
  overview: "Overview",
  commits: "Commits",
  feedback: "Feedback",
  checks: "Checks",
  files: "Files",
};
const verbs: Record<PrFace, string> = {
  open: "wants to merge",
  draft: "wants to merge",
  merged: "merged",
  closed: "wanted to merge",
};

/** One pull request, kept up to date while the screen is in front. */
export function PrScreen({
  remote,
  task,
  place,
}: {
  remote: Live | null;
  task: TaskRef;
  place: PrAddress;
}) {
  const { data, error, unsupported, refreshing, refresh } = usePrDetail(
    remote,
    task,
    place,
  );
  const url = data?.core.prUrl ?? null;
  const navigator = useNavigator();
  const openDiff = useCallback(
    (path: string | null) =>
      navigator.push({
        title: "Diff",
        render: () => (
          <PrDiffScreen remote={remote} task={task} place={place} path={path} />
        ),
      }),
    [navigator, remote, task, place],
  );
  useBar({
    title: `#${place.prNumber}`,
    right: [
      {
        label: "Pull request options",
        symbol: "ellipsis",
        menu: [
          ...githubItems(url),
          {
            title: "Open Diff",
            symbol: "plus.forwardslash.minus",
            disabled: data === null,
            onPress: () => openDiff(null),
          },
          {
            title: "Refresh",
            symbol: "arrow.clockwise",
            disabled: refreshing,
            onPress: refresh,
          },
        ],
      },
    ],
  });
  if (unsupported)
    return (
      <EmptyState
        symbol="arrow.down.circle"
        title="Update required to view pull requests"
        detail="Update Traycer on this computer."
      />
    );
  if (data === null)
    return error === null ? (
      <SkeletonRows count={8} />
    ) : (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load this pull request"
        detail={error}
        action={{ label: "Retry", onPress: refresh, busy: refreshing }}
      />
    );
  return (
    <Loaded
      detail={data}
      error={error}
      task={task}
      place={place}
      refreshing={refreshing}
      onRefresh={refresh}
      onOpenDiff={openDiff}
    />
  );
}

function Loaded({
  detail,
  error,
  task,
  place,
  refreshing,
  onRefresh,
  onOpenDiff,
}: {
  detail: PrDetail;
  error: string | null;
  task: TaskRef;
  place: PrAddress;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenDiff: (path: string | null) => void;
}) {
  const key = prDetailViewKey(place);
  const tab = usePrDetailTab(key);
  const setTab = usePrDetailViewStore((state) => state.setTab);
  const to = useSendTo(task, key, detail.core.owners);
  const queue = useMemo(() => attentionOf(detail), [detail]);
  const list = useRef<FlatList<ReactElement>>(null);
  const scrolled = useRef(0);
  const top = useRef(0);
  const { activity, reviewThreads, files, checks, commits } = detail;
  const counts: Record<PrDetailTabId, number> = {
    overview: 0,
    commits: commits.totalCount ?? commits.commits.length,
    feedback: activity.items.length + reviewThreads.threads.length,
    checks: checks.contexts.length,
    files: files.totalCount ?? files.files.length,
  };
  const blocking: Record<PrDetailTabId, number> = {
    overview: 0,
    commits: 0,
    feedback: queue.items.filter((item) => item.kind === "changes-requested")
      .length,
    checks: queue.checkCounts.failing,
    files: 0,
  };
  return (
    <FlatList
      ref={list}
      data={[
        <TabPicker
          key="tabs"
          tab={tab}
          counts={counts}
          blocking={blocking}
          onChange={(next) => {
            setTab(key, next);
            if (scrolled.current > top.current)
              list.current?.scrollToOffset({
                offset: top.current,
                animated: false,
              });
          }}
        />,
        ...tabRows(tab, detail, queue, to, onOpenDiff),
      ]}
      keyExtractor={(row, index) => row.key ?? String(index)}
      renderItem={({ item }) => item}
      stickyHeaderIndices={[1]}
      onScroll={(event) => {
        scrolled.current = event.nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={64}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.list}
      initialNumToRender={8}
      windowSize={7}
      refreshing={refreshing}
      onRefresh={onRefresh}
      ListHeaderComponent={
        <View
          onLayout={(event) => {
            top.current = event.nativeEvent.layout.height;
          }}
        >
          <Head detail={detail} error={error} />
        </View>
      }
    />
  );
}

function tabRows(
  tab: PrDetailTabId,
  detail: PrDetail,
  queue: PrAttentionQueue,
  to: SendTo,
  onOpenDiff: (path: string | null) => void,
): readonly ReactElement[] {
  const { core, activity, reviewThreads, files, checks, commits } = detail;
  const { prUrl } = core;
  switch (tab) {
    case "overview":
      return [
        <Attention key="queue" detail={detail} queue={queue} to={to} />,
        <Description key="description" detail={detail} to={to} />,
      ];
    case "commits": {
      const shown = commits.commits;
      if (shown.length === 0)
        return [
          <Nothing key="none" text="No commits on this pull request yet." />,
        ];
      const total = commits.totalCount ?? shown.length;
      const partial = commits.isTruncated || total > shown.length;
      return [
        <Summary
          key="summary"
          text={`${total} ${total === 1 ? "commit" : "commits"}`}
        >
          {partial && (
            <AppText kind="footnote" tone="muted">
              {`Showing the last ${shown.length}`}
            </AppText>
          )}
        </Summary>,
        ...shown.map((commit) => (
          <CommitRow key={commit.oid} commit={commit} prUrl={prUrl} />
        )),
        ...(partial && prUrl !== null
          ? [
              <WebLink
                key="more"
                url={`${prUrl}/commits`}
                label="View all commits on GitHub"
              />,
            ]
          : []),
      ];
    }
    case "feedback": {
      const { entries, orphanThreads } = groupPrConversation(
        activity.items,
        reviewThreads.threads,
      );
      if (entries.length === 0 && orphanThreads.length === 0)
        return [<Nothing key="none" text="No comments or reviews yet." />];
      return [
        ...entries.map((entry) => (
          <Entry key={entry.key} entry={entry} core={core} to={to} />
        )),
        ...(orphanThreads.length > 0
          ? [
              <Orphans
                key="orphans"
                threads={orphanThreads}
                core={core}
                to={to}
              />,
            ]
          : []),
        ...(activity.isTruncated && prUrl !== null
          ? [
              <WebLink
                key="older"
                url={prUrl}
                label="View older activity on GitHub"
              />,
            ]
          : []),
        ...(reviewThreads.isTruncated && prUrl !== null
          ? [
              <WebLink
                key="threads"
                url={prUrl}
                label="View the remaining inline comments on GitHub"
              />,
            ]
          : []),
      ];
    }
    case "checks": {
      const { contexts } = checks;
      if (contexts.length === 0)
        return [
          <Nothing
            key="none"
            text="No checks reported for this pull request."
          />,
        ];
      return [
        <Summary
          key="summary"
          text={`${contexts.length} ${contexts.length === 1 ? "check" : "checks"}${checks.isTruncated ? " · showing the first 50" : ""}`}
        >
          <AppText
            kind="subhead"
            tone={toneOf[prChecksTone(queue.checkCounts)]}
          >
            {formatPrChecksValue(queue.checkCounts)}
          </AppText>
        </Summary>,
        ...groupPrChecks(contexts).map((group) => (
          <Fold key={group.outcome} title={group.heading}>
            {group.contexts.map((context, index) => (
              <CheckRow
                key={prCheckContextKey(context, index)}
                context={context}
                outcome={group.outcome}
              />
            ))}
          </Fold>
        )),
      ];
    }
    case "files": {
      const shown = files.files;
      if (shown.length === 0)
        return [<Nothing key="none" text="No changed files reported." />];
      const total = files.totalCount ?? shown.length;
      return [
        <Summary
          key="summary"
          text={`${total} ${total === 1 ? "file" : "files"} changed${total > shown.length ? ` · showing the first ${shown.length}` : ""}`}
        >
          <Stats
            insertions={
              core.additions ??
              shown.reduce((sum, file) => sum + (file.additions ?? 0), 0)
            }
            deletions={
              core.deletions ??
              shown.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
            }
          />
          <Chip
            label="Open diff"
            symbol="plus.forwardslash.minus"
            onPress={() => onOpenDiff(null)}
          />
        </Summary>,
        ...shown.map((file) => (
          <FileRow
            key={file.path}
            file={file}
            core={core}
            to={to}
            onOpen={onOpenDiff}
          />
        )),
        <View key="source" style={styles.source}>
          <AppText kind="footnote" tone="muted">
            The diff is read from your local checkout of this branch.
          </AppText>
        </View>,
        ...(prUrl === null
          ? []
          : [
              <WebLink
                key="github"
                url={`${prUrl}/files`}
                label="View it on GitHub instead"
              />,
            ]),
      ];
    }
  }
}

/** The oldest of its parts: the page is only as fresh as that. */
function oldestAnswer(detail: PrDetail): number | null {
  const times = [
    detail.core,
    detail.checks,
    detail.activity,
    detail.files,
    detail.commits,
    detail.reviewThreads,
  ].flatMap(({ observedAt }) => (observedAt === null ? [] : [observedAt]));
  return times.length === 0 ? null : Math.min(...times);
}

function Head({ detail, error }: { detail: PrDetail; error: string | null }) {
  const { core, sourceStatus, notice, liveness } = detail;
  const { colors } = useAppearance();
  const face = prFace(core);
  const observedAt = oldestAnswer(detail);
  const missing = sourceStatus === "gh-unavailable";
  const failed =
    error !== null || sourceStatus === "error" || sourceStatus === "partial";
  return (
    <View style={styles.head}>
      {missing && (
        <Banner tone="notice" title={null}>
          GitHub CLI unavailable. Showing cached data, which may be stale.
        </Banner>
      )}
      {failed && !missing && (
        <Banner tone="error" title={null}>
          {error ??
            "Could not refresh this pull request. Showing last-known data."}
        </Banner>
      )}
      {notice !== null && <SourceNotice notice={notice} />}
      <View style={styles.facts}>
        <View style={styles.state}>
          <StatePill face={face} label={`#${core.base.prNumber}`} />
          {liveness === "cache-only" && (
            <Badge
              symbol={null}
              label="Not live"
              tone="muted"
              spoken="Not live"
            />
          )}
          <View style={common.fill} />
          {observedAt === null ? (
            <AppText kind="caption" tone="muted">
              Not yet fetched
            </AppText>
          ) : (
            <Updated at={observedAt} />
          )}
        </View>
        <AppText kind="title" accessibilityRole="header" selectable>
          {core.title || "Untitled pull request"}
        </AppText>
        <View style={styles.merge}>
          <Face actor={core.author} size={22} />
          <AppText kind="footnote" weight="600">
            {formatPrActorName(core.author)}
          </AppText>
          <AppText kind="footnote" tone="muted">
            {verbs[face]}
          </AppText>
          <Branch name={core.headRefName} />
          <Symbol name="arrow.right" size={11} color={colors.muted} />
          <Branch name={core.baseRefName} />
        </View>
      </View>
    </View>
  );
}

function Updated({ at }: { at: number }) {
  const label = useRelativeTimestamp(at);
  return (
    <AppText kind="caption" tone="muted" numberOfLines={1}>
      {label === "Just now" ? "Updated just now" : `Updated ${label}`}
    </AppText>
  );
}

function Branch({ name }: { name: string | null }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.branch, { backgroundColor: colors.fill }]}>
      <AppText
        kind="caption"
        tone="accent"
        numberOfLines={1}
        ellipsizeMode="middle"
        selectable
        style={styles.code}
      >
        {name || "unknown"}
      </AppText>
    </View>
  );
}

function TabPicker({
  tab,
  counts,
  blocking,
  onChange,
}: {
  tab: PrDetailTabId;
  counts: Record<PrDetailTabId, number>;
  blocking: Record<PrDetailTabId, number>;
  onChange: (tab: PrDetailTabId) => void;
}) {
  const { colors } = useAppearance();
  const total = Object.values(blocking).reduce((sum, count) => sum + count, 0);
  return (
    <View style={[styles.picker, { backgroundColor: colors.background }]}>
      <MenuButton
        items={PR_DETAIL_TABS.map((id) => ({
          title: [
            tabNames[id],
            counts[id] > 0 ? `${counts[id]}` : null,
            blocking[id] > 0 ? `${blocking[id]} blocking` : null,
          ]
            .filter(Boolean)
            .join(" · "),
          selected: id === tab,
          onPress: () => onChange(id),
        }))}
      >
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${tabNames[tab]}. Choose a section`}
          style={[styles.tab, { backgroundColor: colors.fill }]}
        >
          <AppText kind="callout" weight="600" style={common.fill}>
            {tabNames[tab]}
          </AppText>
          {counts[tab] > 0 && blocking[tab] === 0 && (
            <AppText kind="subhead" tone="muted">
              {counts[tab]}
            </AppText>
          )}
          <Count value={tab === "overview" ? total : blocking[tab]} />
          <Symbol
            name="chevron.up.chevron.down"
            size={13}
            color={colors.muted}
          />
        </View>
      </MenuButton>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 48 },
  head: { paddingTop: 8 },
  facts: { gap: 10, paddingHorizontal: 16, paddingTop: 6, paddingBottom: 6 },
  state: { flexDirection: "row", alignItems: "center", gap: 8 },
  merge: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  branch: {
    maxWidth: "100%",
    borderRadius: 7,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  code: { fontFamily: MONO },
  picker: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 46,
    borderRadius: 14,
    borderCurve: "continuous",
    paddingHorizontal: 14,
  },
  source: { paddingHorizontal: 16, paddingTop: 14 },
});
