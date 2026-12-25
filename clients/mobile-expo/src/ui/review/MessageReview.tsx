import {
  memo,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { A2aReviewSummary } from "@traycer/protocol/host/a2a-review/schemas";
import {
  a2aReviewNotableReason,
  type A2aReviewSessionEntry,
} from "@/lib/a2a-review/a2a-review-desk";
import {
  a2aReviewBotName,
  a2aReviewSenderName,
} from "@/lib/a2a-review/a2a-review-names";
import type { A2aReviewRowMark } from "@/lib/a2a-review/a2a-review-outcomes";
import type { A2aReviewQueueView } from "@/lib/a2a-review/a2a-review-queue-view";
import { toggleAllShownA2aReviews } from "@/lib/a2a-review/a2a-review-selection";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { common, useAppearance } from "../appearance";
import {
  AppText,
  EmptyState,
  haptic,
  IconButton,
  PrimaryButton,
  Segmented,
  SkeletonRows,
  Symbol,
} from "../parts";
import { useBar } from "../shell/bar";
import {
  useNavigator,
  useStage,
  type Navigator,
  type Screen,
} from "../shell/navigator";
import { useNames, type Names } from "./names";
import { Banner, Reason } from "./parts";
import { Reader } from "./Reader";
import { queueProblem, useDesk } from "./use-desk";

export function messageReviewScreen(environmentId: string): Screen {
  return {
    title: "Messages to review",
    render: () => <MessageReview environmentId={environmentId} />,
  };
}

export function openMessageReview(go: Navigator, environmentId: string) {
  go.push(messageReviewScreen(environmentId));
}

/**
 * A team environment's held messages, where its admins approve or reject
 * them. Closing the screen ends the review: nothing more is read or sent.
 */
export function MessageReview({ environmentId }: { environmentId: string }) {
  const go = useNavigator();
  const { computer } = useStage();
  const owner = useDesk(computer, environmentId, true);
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot);
  const names = useNames(computer, snapshot);
  const { view, desk, state, pending, waiting } = snapshot;
  const [selecting, setSelecting] = useState(false);
  const [pulled, setPulled] = useState(false);
  if (pulled && !snapshot.refreshing) setPulled(false);
  const listed = state.tab === "waiting" && desk.shown.length > 0;

  const read = useCallback(() => {
    go.push({
      title: "Message",
      render: () => <Reader desk={owner} computer={computer} />,
      onClose: () => {
        owner.dispatch({ type: "list" });
        if (owner.getSnapshot().state.picked.length === 0) setSelecting(false);
      },
    });
  }, [computer, go, owner]);
  const open = useCallback(
    (reviewId: string, index: number) => {
      const { state: before } = owner.getSnapshot();
      owner.dispatch({ type: "open", reviewId, index, focusReader: true });
      if (before.listing || before.tab === "decided") read();
    },
    [owner, read],
  );
  const pick = useCallback(
    (reviewId: string) => {
      haptic("selection");
      owner.dispatch({ type: "pick", reviewId });
    },
    [owner],
  );

  useBar({
    title: "Messages to review",
    right:
      view.kind !== "ready" || !(listed || selecting)
        ? []
        : [
            selecting
              ? {
                  label: "Done",
                  prominent: true,
                  disabled: pending !== null,
                  onPress: () => {
                    owner.dispatch({ type: "clear" });
                    setSelecting(false);
                  },
                }
              : { label: "Select", onPress: () => setSelecting(true) },
          ],
  });

  if (view.kind !== "ready")
    return (
      <QueueState
        view={view}
        summary={snapshot.summary}
        retrying={snapshot.refreshing}
        onRetry={owner.refresh}
        onConnect={go.switchComputer}
      />
    );
  const team = names.environments.get(environmentId);
  const header = (
    <View style={styles.header}>
      {team === undefined ? null : (
        <AppText kind="footnote" tone="muted">
          {team}
        </AppText>
      )}
      <Segmented
        label="Messages"
        options={[
          { value: "waiting", label: `Waiting (${waiting})` },
          { value: "decided", label: `Decided (${desk.decidedCount})` },
        ]}
        value={state.tab}
        onChange={(tab) =>
          owner.dispatch(
            tab === "waiting" ? { type: "list" } : { type: "tab", tab },
          )
        }
      />
    </View>
  );
  if (state.tab === "decided")
    return (
      <Decided
        header={header}
        log={state.log}
        shown={desk.shown}
        names={names}
        onOpen={open}
      />
    );
  return (
    <View style={common.fill}>
      {view.refreshFailed ? (
        <Banner tone="error" text="Couldn’t refresh the queue.">
          <IconButton
            label="Try again"
            tone="accent"
            disabled={snapshot.refreshing}
            onPress={owner.refresh}
          />
        </Banner>
      ) : null}
      <Waiting
        header={
          <>
            {header}
            {desk.arrivals.length === 0 ? null : (
              <PrimaryButton
                kind="secondary"
                symbol="arrow.down"
                label={
                  desk.arrivals.length === 1
                    ? "Show 1 new message"
                    : `Show ${desk.arrivals.length} new messages`
                }
                onPress={() =>
                  owner.dispatch({
                    type: "see",
                    ids: desk.arrivals.map((row) => row.reviewId),
                  })
                }
                style={styles.arrivals}
              />
            )}
          </>
        }
        rows={desk.shown}
        names={names}
        opened={state.opened}
        marks={desk.marks}
        picked={selecting ? state.picked : null}
        loadingMore={view.loadingMore}
        refreshing={pulled}
        onEnd={owner.loadMore}
        onRefresh={() => {
          owner.refresh();
          setPulled(true);
        }}
        onPress={selecting ? pick : open}
        disabled={selecting && pending !== null}
      />
      {selecting && listed ? (
        <SelectionBar
          picked={state.picked.length}
          whole={desk.selection.length === desk.shown.length}
          disabled={pending !== null}
          onToggleAll={() =>
            owner.dispatch({
              type: "select",
              picked: toggleAllShownA2aReviews(state.picked, desk.shown),
            })
          }
          onReview={() => {
            owner.dispatch({ type: "review" });
            read();
          }}
        />
      ) : null}
    </View>
  );
}

function Waiting({
  header,
  rows,
  names: { naming },
  opened,
  marks,
  picked,
  loadingMore,
  disabled,
  refreshing,
  onEnd,
  onRefresh,
  onPress,
}: {
  header: ReactNode;
  rows: readonly A2aReviewSummary[];
  names: Names;
  opened: ReadonlySet<string>;
  marks: ReadonlyMap<string, A2aReviewRowMark>;
  /** Null unless messages are being selected. */
  picked: readonly string[] | null;
  loadingMore: boolean;
  disabled: boolean;
  refreshing: boolean;
  onEnd: () => void;
  onRefresh: () => void;
  onPress: (reviewId: string, index: number) => void;
}) {
  const chosen = useMemo(() => picked && new Set(picked), [picked]);
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.reviewId}
      contentInsetAdjustmentBehavior="automatic"
      ListHeaderComponent={<>{header}</>}
      ListEmptyComponent={
        <EmptyState symbol="checkmark.circle" title="Nothing waiting" />
      }
      ListFooterComponent={
        loadingMore ? <ActivityIndicator style={styles.more} /> : undefined
      }
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
      }
      onEndReached={onEnd}
      renderItem={({ item, index }) => (
        <MessageRow
          review={item}
          index={index}
          from={a2aReviewSenderName(item, naming)}
          to={a2aReviewBotName(item, naming)}
          opened={opened.has(item.reviewId)}
          mark={marks.get(item.reviewId) ?? null}
          picked={chosen && chosen.has(item.reviewId)}
          disabled={disabled}
          onPress={onPress}
        />
      )}
    />
  );
}

const MessageRow = memo(function MessageRow({
  review: { reviewId, reviewReason, createdAt },
  index,
  from,
  to,
  opened,
  mark,
  picked,
  disabled,
  onPress,
}: {
  review: A2aReviewSummary;
  index: number;
  from: string;
  to: string;
  opened: boolean;
  mark: A2aReviewRowMark | null;
  /** Null unless messages are being selected. */
  picked: boolean | null;
  disabled: boolean;
  onPress: (reviewId: string, index: number) => void;
}) {
  const { colors } = useAppearance();
  const age = useRelativeTimestamp(createdAt);
  const reason = a2aReviewNotableReason(reviewReason);
  return (
    <Pressable
      accessibilityRole={picked === null ? "button" : "checkbox"}
      accessibilityLabel={[`From ${from} to ${to}`, reason?.label, age]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={
        picked === null ? { disabled } : { disabled, checked: picked }
      }
      disabled={disabled}
      onPress={() => onPress(reviewId, index)}
      style={({ pressed }) => [
        styles.row,
        (pressed || picked) && { backgroundColor: colors.selected },
      ]}
    >
      {picked === null ? null : (
        <Symbol
          name={picked ? "checkmark.circle.fill" : "circle"}
          size={22}
          color={picked ? colors.accent : colors.muted}
        />
      )}
      <View style={[styles.words, { borderBottomColor: colors.border }]}>
        <View style={styles.line}>
          <AppText
            kind="body"
            weight={opened ? "400" : "600"}
            numberOfLines={1}
            style={common.fill}
          >
            {from}
          </AppText>
          <AppText kind="footnote" tone="muted">
            {age}
          </AppText>
          {picked === null ? (
            <Symbol
              name="chevron.right"
              size={12}
              weight="semibold"
              color={colors.muted}
            />
          ) : null}
        </View>
        <AppText kind="subhead" tone="muted" numberOfLines={1}>
          {`To ${to}`}
        </AppText>
        <Reason reason={reason} mark={mark} />
      </View>
    </Pressable>
  );
});

function SelectionBar({
  picked,
  whole,
  disabled,
  onToggleAll,
  onReview,
}: {
  picked: number;
  whole: boolean;
  disabled: boolean;
  onToggleAll: () => void;
  onReview: () => void;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.bar,
        {
          paddingBottom: Math.max(bottom, 12),
          backgroundColor: colors.background,
          borderTopColor: colors.border,
        },
      ]}
    >
      <PrimaryButton
        kind="secondary"
        label={whole ? "Deselect all" : "Select all"}
        disabled={disabled}
        onPress={onToggleAll}
        style={common.fill}
      />
      <PrimaryButton
        label={picked === 0 ? "Review" : `Review ${picked}`}
        disabled={picked === 0}
        onPress={onReview}
        style={common.fill}
      />
    </View>
  );
}

/** What this review session decided, newest first. */
function Decided({
  header,
  log,
  shown,
  names: { naming },
  onOpen,
}: {
  header: ReactNode;
  log: readonly A2aReviewSessionEntry[];
  shown: readonly A2aReviewSummary[];
  names: Names;
  onOpen: (reviewId: string, index: number) => void;
}) {
  const { colors } = useAppearance();
  return (
    <FlatList
      data={log}
      keyExtractor={(entry) => entry.reviewId}
      contentInsetAdjustmentBehavior="automatic"
      ListHeaderComponent={<>{header}</>}
      ListEmptyComponent={
        <EmptyState
          symbol="tray"
          title="No decisions yet"
          detail="Decisions from this review session show here."
        />
      }
      renderItem={({ item: { reviewId, review, outcome, settled } }) => {
        const retryAt = settled
          ? -1
          : shown.findIndex((row) => row.reviewId === reviewId);
        return (
          <View style={[styles.entry, { borderBottomColor: colors.border }]}>
            <View style={common.fill}>
              {review === undefined ? null : (
                <AppText kind="body">
                  {`${a2aReviewSenderName(review, naming)} → ${a2aReviewBotName(review, naming)}`}
                </AppText>
              )}
              <AppText
                kind="subhead"
                weight="600"
                tone={
                  outcome.tone === "success"
                    ? "success"
                    : outcome.tone === "warning"
                      ? "notice"
                      : "text"
                }
              >
                {outcome.title}
              </AppText>
              {outcome.detail === null ? null : (
                <AppText kind="footnote" tone="muted">
                  {outcome.detail}
                </AppText>
              )}
            </View>
            {retryAt === -1 ? null : (
              <IconButton
                label="Try again"
                tone="accent"
                onPress={() => onOpen(reviewId, retryAt)}
              />
            )}
          </View>
        );
      }}
    />
  );
}

function QueueState({
  view,
  summary,
  retrying,
  onRetry,
  onConnect,
}: {
  view: Exclude<A2aReviewQueueView, { kind: "ready" }>;
  summary: string | null;
  retrying: boolean;
  onRetry: () => void;
  onConnect: () => void;
}) {
  switch (view.kind) {
    case "loading":
      return <SkeletonRows count={6} />;
    case "error":
      return (
        <EmptyState
          symbol="exclamationmark.triangle"
          title={queueProblem(view)}
          action={{ label: "Try again", busy: retrying, onPress: onRetry }}
        />
      );
    case "computer-needed":
    case "no-host":
      return (
        <EmptyState
          symbol="desktopcomputer"
          title={queueProblem(view)}
          action={{ label: "Connect a computer", onPress: onConnect }}
        />
      );
    case "unsupported":
      return (
        <EmptyState symbol="arrow.down.circle" title={queueProblem(view)} />
      );
    case "refused":
      return (
        <EmptyState
          symbol="lock"
          title={queueProblem(view)}
          detail={summary ?? undefined}
        />
      );
  }
}

const styles = StyleSheet.create({
  header: { gap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 },
  arrivals: { marginHorizontal: 16, marginBottom: 8 },
  more: { padding: 16 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 16,
  },
  words: {
    flex: 1,
    minHeight: 64,
    justifyContent: "center",
    gap: 2,
    paddingVertical: 10,
    paddingRight: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  bar: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  entry: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginLeft: 16,
    paddingRight: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
