import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet, View } from "react-native";
import type {
  WorktreeAutoCleanupRunSummary,
  WorktreeAutoCleanupTarget,
} from "@traycer/protocol/host/worktree-auto-cleanup-schemas";
import { WORKTREE_TIER_LABEL } from "@traycer-clients/shared/worktree/classify-worktree";
import {
  AUTO_CLEANUP_OUTCOME_LABEL,
  autoCleanupOutcomeTone,
  autoCleanupRunSummaryLine,
  autoCleanupTargetMessage,
} from "@/components/settings/panels/worktree-auto-cleanup-copy";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import {
  Group,
  Note,
  Page,
  Pending,
  Row,
  rpc,
  useListProps,
  useReading,
  type Remote,
} from "../../controls";
import { useSettings } from "../../frame";
import { Card, useAgo } from "./parts";

const PAGE = 20;

type Run = WorktreeAutoCleanupRunSummary;

interface Runs {
  readonly runs: readonly Run[] | null;
  /** Where the next page starts; null at the end. */
  readonly next: string | null;
  readonly loading: boolean;
  readonly failed: boolean;
}

const unread: Runs = { runs: null, next: null, loading: false, failed: false };

function useRuns(remote: Remote | null) {
  const [state, setState] = useState<Runs>(unread);
  const latest = useRef(0);
  const read = useCallback(
    async (cursor: string | null) => {
      if (remote === null) {
        setState({ ...unread, runs: [] });
        return;
      }
      const run = ++latest.current;
      setState((old) => ({ ...old, loading: true, failed: false }));
      try {
        const page = await rpc(remote, "worktree.listAutoCleanupRuns", {
          cursor,
          limit: PAGE,
        });
        if (run !== latest.current) return;
        setState((old) => ({
          runs:
            cursor === null
              ? page.runs
              : [
                  ...new Map(
                    [...(old.runs ?? []), ...page.runs].map((item) => [
                      item.runId,
                      item,
                    ]),
                  ).values(),
                ],
          next: page.nextCursor,
          loading: false,
          failed: false,
        }));
      } catch {
        if (run !== latest.current) return;
        setState((old) => ({ ...old, loading: false, failed: true }));
      }
    },
    [remote],
  );
  useEffect(() => {
    void read(null);
    return () => {
      latest.current += 1;
    };
  }, [read]);
  return { ...state, read };
}

export function CleanupHistory({
  remote,
  name,
}: {
  remote: Remote | null;
  name: string;
}) {
  const { push } = useSettings();
  const { colors } = useAppearance();
  const props = useListProps();
  const { runs, next, loading, failed, read } = useRuns(remote);
  if (runs === null)
    return (
      <Page>
        <Pending
          label="cleanup history"
          reading={{ failed, refresh: () => read(null) }}
        />
      </Page>
    );
  return (
    <FlatList
      {...props}
      data={runs}
      keyExtractor={(run) => run.runId}
      refreshing={false}
      onRefresh={() => void read(null)}
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (next !== null && !loading && !failed) void read(next);
      }}
      ListEmptyComponent={
        <Note>No automatic cleanup has run on this host yet.</Note>
      }
      ListFooterComponent={
        failed ? (
          <Group>
            <Row
              label="Couldn’t load cleanup history."
              detail="Try again"
              symbol="arrow.clockwise"
              chevron={false}
              onPress={() => void read(next)}
            />
          </Group>
        ) : loading ? (
          <ActivityIndicator color={colors.muted} style={styles.more} />
        ) : undefined
      }
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === runs.length - 1}>
          <RunRow
            run={item}
            onPress={() =>
              push({
                title: "Cleanup run",
                body: (
                  <RunPage remote={remote} name={name} runId={item.runId} />
                ),
              })
            }
          />
        </Card>
      )}
    />
  );
}

function RunRow({ run, onPress }: { run: Run; onPress: () => void }) {
  const started = useAgo(run.startedAt);
  const state =
    run.status === "running"
      ? "Running…"
      : run.status === "interrupted"
        ? "Unconfirmed — Host stopped during cleanup"
        : null;
  return (
    <Row
      label={started}
      detail={[
        state,
        autoCleanupRunSummaryLine(run),
        `${run.inactivityDays} day threshold`,
        run.budgetExhausted ? "more to do next pass" : null,
      ]
        .filter(Boolean)
        .join(" · ")}
      onPress={onPress}
    />
  );
}

/** What one cleanup did to each worktree it looked at. */
export function RunPage({
  remote,
  name,
  runId,
}: {
  remote: Remote | null;
  name: string;
  runId: string;
}) {
  const props = useListProps();
  const reading = useReading(
    `${name}:${runId}`,
    remote === null
      ? null
      : () => rpc(remote, "worktree.getAutoCleanupRun", { runId }),
  );
  const { data } = reading;
  if (data === null)
    return (
      <Page>
        <Pending label="this run" reading={reading} />
      </Page>
    );
  const { run, targets } = data;
  return (
    <FlatList
      {...props}
      data={targets}
      keyExtractor={(target) => target.targetId}
      refreshing={false}
      onRefresh={() => void reading.refresh()}
      ListEmptyComponent={
        <Note>
          {run === null
            ? "This run is no longer in this host's history."
            : "No worktrees were selected in this run."}
        </Note>
      }
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === targets.length - 1}>
          <TargetRow target={item} />
        </Card>
      )}
    />
  );
}

function TargetRow({ target }: { target: WorktreeAutoCleanupTarget }) {
  const { colors } = useAppearance();
  const { outcome, branchLabel, teardownExitCode: exit } = target;
  const message = autoCleanupTargetMessage(target);
  const teardown = target.teardownTimedOut
    ? "Teardown timed out."
    : exit !== null && exit !== 0
      ? `Teardown exited ${exit}.`
      : null;
  return (
    <View accessible style={[styles.target, { borderColor: colors.border }]}>
      <View style={styles.line}>
        <AppText kind="callout" weight="600" style={styles.grow}>
          {branchLabel ?? target.repoLabel}
        </AppText>
        <AppText
          kind="footnote"
          tone={
            autoCleanupOutcomeTone(outcome) === "failure" ? "error" : "muted"
          }
        >
          {outcome === null ? "Queued" : AUTO_CLEANUP_OUTCOME_LABEL[outcome]}
        </AppText>
      </View>
      <AppText kind="footnote" tone="muted">
        {[
          branchLabel === null ? null : target.repoLabel,
          WORKTREE_TIER_LABEL[target.tierAtSelection],
        ]
          .filter(Boolean)
          .join(" · ")}
      </AppText>
      <AppText
        kind="footnote"
        tone="muted"
        numberOfLines={1}
        ellipsizeMode="head"
      >
        {target.worktreePath}
      </AppText>
      {[message, teardown].map(
        (line) =>
          line !== null && (
            <AppText key={line} kind="footnote" tone="muted">
              {line}
            </AppText>
          ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  more: { padding: 20 },
  target: {
    gap: 3,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  line: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  grow: { flex: 1 },
});
