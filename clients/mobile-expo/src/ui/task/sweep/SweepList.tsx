import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { worktreePrReferences } from "@/components/worktree/worktree-pr-metadata-model";
import {
  bannersFromSessionOutcomes,
  captureReviewSnapshot,
  removeButtonLabel,
  safeSummaryCopy,
  selectAllCountCopy,
  selectionIsSafeOnly,
  sharedRowHint,
  unprovenRowHint,
  type SweepReviewSnapshot,
  type SweepSessionOutcome,
} from "@/lib/epics/sweep-consequences";
import {
  formatUncheckedInUseKnown,
  formatUncheckedInUseUnknown,
} from "@/lib/worktree/teardown-holder-copy";
import { WORKTREE_TIER_LABEL } from "@traycer-clients/shared/worktree/classify-worktree";
import type { Remote } from "../../../live/directory/rpc";
import { useReadable } from "../../../live/directory/use-readable";
import { common, useAppearance } from "../../appearance";
import { age } from "../../parts";
import { useCell } from "../../settings/machine/cell";
import { answers, policiesOf } from "../../settings/machine/worktrees/policies";
import { useBar } from "../../shell/bar";
import {
  AppText,
  EmptyState,
  haptic,
  PrimaryButton,
  Symbol,
  type Tone,
} from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { Group, SkeletonRows } from "../../shell/rows";
import type { SweepRow } from "./candidates";
import { checkedAt, isTicked, removingPaths, sweepSession } from "./session";
import { SweepReview } from "./SweepReview";

/** The computer whose worktrees are listed. */
export interface SweepHost {
  readonly name: string | null;
  /** Null where there is no other one to go to. */
  readonly change: ((clearsSelection: boolean) => void) | null;
}

/** One computer's worktrees of these tasks, and the step before removing any. */
export function SweepList({
  remote,
  taskIds,
  names,
  host,
  countRead,
  keepConnected,
  reopen,
  setUpCleanup,
}: {
  remote: Remote;
  taskIds: readonly string[];
  /** Agent titles by the reference's `ownerNameKey`. */
  names: ReadonlyMap<string, string>;
  host: SweepHost;
  /** Told how many worktrees there are, once the list was read. */
  countRead: (count: number) => void;
  /** Holds the connection until `work` ends, also once the screen is gone. */
  keepConnected: (work: Promise<void>) => void;
  /** Shows this cleanup again, for a question that comes after it closed. */
  reopen: () => void;
  /** Opens this computer's settings for cleaning up by itself. */
  setUpCleanup: () => void;
}) {
  const go = useNavigator();
  const { bottom } = useSafeAreaInsets();
  const { colors } = useAppearance();
  const session = useMemo(
    () => sweepSession(remote, taskIds),
    [remote, taskIds],
  );
  const sweep = useReadable(session);
  const removing = useReadable(removingPaths(remote));
  const selected = useMemo(() => new Set(taskIds), [taskIds]);
  const [review, setReview] = useState<{
    readonly snapshot: SweepReviewSnapshot;
    readonly changed: boolean;
  } | null>(null);

  const { parked, rows, checking, status, outcomes } = sweep;
  useEffect(() => {
    if (parked === null) return;
    const snapshot = session.takeParked();
    if (snapshot !== null) setReview({ snapshot, changed: true });
  }, [parked, session]);
  const read = status === "ready" && !checking;
  const tell = useRef(countRead);
  useEffect(() => {
    tell.current = countRead;
  });
  useEffect(() => {
    if (read) tell.current(rows.length);
  }, [read, rows.length]);

  const isBusy = (row: SweepRow) =>
    sweep.proving.has(row.entry.worktreePath) ||
    removing.has(row.entry.worktreePath);
  const canTick = (row: SweepRow) =>
    !row.disabled &&
    !isBusy(row) &&
    outcomes.get(row.entry.worktreePath)?.kind !== "uncertain";
  const open = rows.filter(canTick);
  const ticked = open.filter((row) => isTicked(row, sweep));
  const allTicked = open.length > 0 && ticked.length === open.length;
  const toggle = useCallback(
    (row: SweepRow, on: boolean) => {
      haptic("selection");
      session.tick([row.entry.worktreePath], on);
    },
    [session],
  );
  const { name, change } = host;

  useBar({
    title: review === null ? "Clean up worktrees" : "Review this sweep",
    left:
      review === null
        ? []
        : [
            {
              label: "Back",
              symbol: "chevron.left",
              onPress: () => setReview(null),
            },
          ],
    right:
      review !== null || open.length === 0
        ? []
        : [
            {
              label: allTicked ? "Deselect all" : "Select all",
              onPress: () =>
                session.tick(
                  open.map((row) => row.entry.worktreePath),
                  !allTicked,
                ),
            },
          ],
  });

  function start(agreed: readonly SweepRow[]) {
    keepConnected(session.start(agreed, name, reopen));
    go.back();
  }

  if (review !== null)
    return (
      <SweepReview
        remote={remote}
        snapshot={review.snapshot}
        changed={review.changed}
        taskIds={selected}
        names={names}
        hostName={name}
        busy={sweep.proving.size > 0}
        confirm={() =>
          start(
            review.snapshot.all.filter(
              (row) =>
                outcomes.get(row.entry.worktreePath)?.kind !== "uncertain",
            ),
          )
        }
      />
    );

  const at = checkedAt(rows);
  const safe = selectionIsSafeOnly(ticked);
  return (
    <View style={common.fill}>
      <FlatList
        style={common.fill}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.list}
        data={rows}
        extraData={sweep}
        keyExtractor={(row) => row.entry.worktreePath}
        refreshing={checking && status === "ready"}
        onRefresh={() => session.refresh()}
        ListHeaderComponent={
          <View style={styles.header}>
            <AppText kind="subhead" tone="muted">
              Choose the worktrees to remove. Proven-safe worktrees are selected
              for you.
            </AppText>
            {change !== null && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Host, ${name ?? "unknown"}`}
                onPress={() => change(sweep.ticks.size > 0)}
                style={({ pressed }) => [
                  styles.host,
                  { backgroundColor: pressed ? colors.selected : colors.row },
                ]}
              >
                <Symbol name="desktopcomputer" size={16} color={colors.muted} />
                <AppText kind="body" numberOfLines={1} style={styles.words}>
                  {name ?? "Choose a host"}
                </AppText>
                <Symbol name="chevron.right" size={13} color={colors.muted} />
              </Pressable>
            )}
          </View>
        }
        ListEmptyComponent={
          status === "failed" ? (
            <EmptyState
              symbol="exclamationmark.triangle"
              title="Couldn’t check these worktrees"
              action={{ label: "Try again", onPress: () => session.refresh() }}
            />
          ) : read ? (
            <EmptyState
              symbol="arrow.triangle.branch"
              title="No worktrees"
              detail={
                taskIds.length > 1
                  ? "No worktrees on this host for the selected tasks."
                  : `No worktrees for this task${name === null ? "" : ` on ${name}`}.`
              }
            />
          ) : (
            <Group>
              <SkeletonRows count={4} />
            </Group>
          )
        }
        ListFooterComponent={
          rows.length === 0 ? undefined : (
            <View style={styles.footer}>
              <AppText kind="footnote" tone="muted">
                {checking
                  ? "Checking worktrees…"
                  : at === null
                    ? ""
                    : `Folder snapshot · ${age(at)}`}
              </AppText>
              {read &&
                rows.some((row) => row.defaultChecked) &&
                answers(remote, "worktree.getAutoCleanupPolicy", 0) && (
                  <AutoCleanupOffer remote={remote} setUp={setUpCleanup} />
                )}
            </View>
          )
        }
        renderItem={({ item, index }) => (
          <WorktreeRow
            row={item}
            taskIds={selected}
            ticked={canTick(item) && isTicked(item, sweep)}
            locked={!canTick(item)}
            busy={isBusy(item)}
            outcome={outcomes.get(item.entry.worktreePath)}
            first={index === 0}
            last={index === rows.length - 1}
            toggle={toggle}
          />
        )}
      />
      {rows.length > 0 && (
        <View
          style={[
            styles.bar,
            {
              borderColor: colors.border,
              paddingBottom: Math.max(bottom, 12),
            },
          ]}
        >
          <AppText kind="footnote" tone="muted" style={styles.middle}>
            {safe
              ? safeSummaryCopy(
                  ticked.length,
                  ticked.filter((row) => row.entry.branch !== null).length,
                )
              : selectAllCountCopy({
                  selected: ticked.length,
                  total: open.length,
                })}
          </AppText>
          <PrimaryButton
            label={removeButtonLabel(ticked.length)}
            kind="destructive"
            disabled={ticked.length === 0 || sweep.proving.size > 0}
            onPress={() => {
              if (safe) start(ticked);
              else
                setReview({
                  snapshot: captureReviewSnapshot(
                    ticked,
                    selected,
                    bannersFromSessionOutcomes(outcomes),
                  ),
                  changed: false,
                });
            }}
          />
        </View>
      )}
    </View>
  );
}

/** Offered only while the computer has just said that it does not do this. */
function AutoCleanupOffer({
  remote,
  setUp,
}: {
  remote: Remote;
  setUp: () => void;
}) {
  const policy = useCell(policiesOf(remote).cleanup);
  if (policy.data === null || policy.loading || policy.failed) return null;
  if (policy.data.enabled) return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={setUp}
      style={({ pressed }) => [styles.offer, pressed && styles.off]}
    >
      <AppText kind="footnote" tone="muted">
        Proven-safe worktrees can be removed automatically.{" "}
        <AppText kind="footnote" tone="accent">
          Set up automatic cleanup
        </AppText>
      </AppText>
    </Pressable>
  );
}

const WorktreeRow = memo(function WorktreeRow({
  row,
  taskIds,
  ticked,
  locked,
  busy,
  outcome,
  first,
  last,
  toggle,
}: {
  row: SweepRow;
  taskIds: ReadonlySet<string>;
  ticked: boolean;
  locked: boolean;
  busy: boolean;
  outcome: SweepSessionOutcome | undefined;
  first: boolean;
  last: boolean;
  toggle: (row: SweepRow, on: boolean) => void;
}) {
  const { colors } = useAppearance();
  const { entry } = row;
  const title = entry.branch ?? "detached HEAD";
  const hint = busy
    ? { text: "Sweeping…", tone: "muted" as const }
    : hintOf(row, ticked, taskIds, outcome);
  const facts = [
    entry.repoLabel,
    ...worktreePrReferences([entry]).map((pr) => pr.label),
  ].join(" · ");
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={[
        `Sweep worktree ${title}`,
        WORKTREE_TIER_LABEL[row.tier],
        facts,
        hint?.text,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityState={{ checked: ticked, disabled: locked, busy }}
      disabled={locked}
      onPress={() => toggle(row, !ticked)}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? colors.selected : colors.row },
        first && styles.top,
        last && styles.bottom,
      ]}
    >
      <Symbol
        name={ticked ? "checkmark.circle.fill" : "circle"}
        size={22}
        color={ticked ? colors.accent : colors.muted}
      />
      <View style={[styles.words, locked && styles.off]}>
        <View style={styles.name}>
          <AppText kind="body" numberOfLines={1} style={styles.shrink}>
            {title}
          </AppText>
          <AppText
            kind="footnote"
            tone={row.defaultChecked ? "success" : "muted"}
          >
            {WORKTREE_TIER_LABEL[row.tier]}
          </AppText>
        </View>
        <AppText kind="footnote" tone="muted" numberOfLines={2}>
          {facts}
        </AppText>
        <AppText
          kind="caption"
          tone="muted"
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {entry.worktreePath}
        </AppText>
        {hint && (
          <AppText kind="footnote" tone={hint.tone}>
            {hint.text}
          </AppText>
        )}
      </View>
      {!last && (
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
      )}
    </Pressable>
  );
});

function hintOf(
  row: SweepRow,
  ticked: boolean,
  taskIds: ReadonlySet<string>,
  outcome: SweepSessionOutcome | undefined,
): { readonly text: string; readonly tone: Tone } | null {
  if (outcome?.kind === "uncertain")
    return {
      text: "Unconfirmed — check the worktree. This deletion is not being retried.",
      tone: "notice",
    };
  if (outcome?.kind === "failed")
    return {
      text: "Couldn’t be removed — select again to retry.",
      tone: "error",
    };
  switch (row.note) {
    case null:
      return null;
    case "checking":
      return { text: "Still checking — facts unverified", tone: "muted" };
    case "not-landed":
      return { text: unprovenRowHint(row), tone: "notice" };
    case "shared":
      return { text: sharedRowHint(row, taskIds), tone: "notice" };
    case "in-use":
      return {
        text: ticked
          ? "In use · selected for this review"
          : row.holdersStatus === "ready"
            ? formatUncheckedInUseKnown(row.holders.length)
            : formatUncheckedInUseUnknown(),
        tone: "muted",
      };
  }
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 16, paddingBottom: 24 },
  header: { gap: 12, paddingVertical: 12 },
  host: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 46,
    paddingHorizontal: 16,
    borderRadius: 23,
    borderCurve: "continuous",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  words: { flex: 1, gap: 2 },
  name: { flexDirection: "row", alignItems: "center", gap: 8 },
  shrink: { flex: 1 },
  off: { opacity: 0.5 },
  top: { borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  bottom: { borderBottomLeftRadius: 24, borderBottomRightRadius: 24 },
  divider: {
    position: "absolute",
    left: 50,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
  footer: { paddingHorizontal: 16, paddingTop: 8 },
  offer: { minHeight: 44, justifyContent: "center" },
  bar: {
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  middle: { textAlign: "center" },
});
