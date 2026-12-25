import { type ReactNode, useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  bindingHeading,
  distinctExternalEpicIds,
  finalSweepButtonLabel,
  removalSummaryCopy,
  unprovenRowHint,
  worktreeIdentity,
  type SweepReviewSnapshot,
} from "@/lib/epics/sweep-consequences";
import {
  formatTeardownActors,
  formatUnknownHolderConsequence,
} from "@/lib/worktree/teardown-holder-copy";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
} from "@traycer/protocol/host/epic/unary-schemas";
import { call, type Remote } from "../../../live/directory/rpc";
import { common } from "../../appearance";
import { AppText, PrimaryButton, type Tone } from "../../shell/controls";
import { Group } from "../../shell/rows";

/** Everything the removal will do that the person must agree to. */
export function SweepReview({
  remote,
  snapshot,
  changed,
  taskIds,
  names,
  hostName,
  busy,
  confirm,
}: {
  remote: Remote;
  snapshot: SweepReviewSnapshot;
  /** The worktrees changed after the person last agreed. */
  changed: boolean;
  taskIds: ReadonlySet<string>;
  names: ReadonlyMap<string, string>;
  hostName: string | null;
  busy: boolean;
  confirm: () => void;
}) {
  const { bottom } = useSafeAreaInsets();
  const others = useMemo(
    () => distinctExternalEpicIds(snapshot.shared, taskIds),
    [snapshot, taskIds],
  );
  const titles = useTaskTitles(remote, others);
  const removal = removalSummaryCopy(
    snapshot.all.length,
    snapshot.branchNames.length,
  );
  return (
    <View style={common.fill}>
      <ScrollView
        style={common.fill}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.body}
      >
        <View style={styles.lead}>
          <AppText kind="subhead" tone="muted">
            {hostName === null
              ? "Only the consequences of your current selection are shown."
              : `Only the consequences of your current selection are shown. On ${hostName} — go Back to change host.`}
          </AppText>
          {changed && (
            <AppText kind="subhead" tone="notice" accessibilityRole="alert">
              These worktrees changed, so nothing was removed. Review the
              updated consequences before continuing.
            </AppText>
          )}
          {snapshot.pendingUncertain.length > 0 && (
            <AppText kind="subhead" tone="notice">
              {snapshot.pendingUncertain.join(", ")} unconfirmed — check the
              worktree. That deletion is not being retried.
            </AppText>
          )}
          {snapshot.retryableFailed.length > 0 && (
            <AppText kind="subhead" tone="error">
              {snapshot.retryableFailed.join(", ")} couldn’t be removed — go
              back and select again to retry.
            </AppText>
          )}
        </View>
        {snapshot.unproven.length > 0 && (
          <Group title="Work may be permanently lost">
            {snapshot.unproven.map((row) => (
              <Item
                key={row.entry.worktreePath}
                title={worktreeIdentity(row)}
                lines={[unprovenRowHint(row)]}
                tone="notice"
              />
            ))}
          </Group>
        )}
        {snapshot.inUse.length > 0 && (
          <Group title="Anything working in this worktree when the delete runs will be stopped.">
            {snapshot.inUse.map((row) => (
              <Item
                key={row.entry.worktreePath}
                title={worktreeIdentity(row)}
                lines={
                  row.holders.length === 0
                    ? [formatUnknownHolderConsequence(worktreeIdentity(row))]
                    : formatTeardownActors(row.holders, names).flatMap(
                        (actor) => [actor.sentence, ...actor.evidence],
                      )
                }
                tone="text"
              />
            ))}
          </Group>
        )}
        {snapshot.shared.length > 0 && (
          <Group title={bindingHeading(Math.max(others.length, 1))}>
            {snapshot.shared.map((row) => (
              <Item
                key={row.entry.worktreePath}
                title={worktreeIdentity(row)}
                lines={distinctExternalEpicIds([row], taskIds).map(
                  (id) => titles.get(id) ?? id,
                )}
                tone="muted"
              />
            ))}
          </Group>
        )}
        <Group>
          <Item
            title={removal.worktrees}
            lines={[removal.branches]}
            tone="muted"
          />
        </Group>
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: Math.max(bottom, 12) }]}>
        <PrimaryButton
          label={finalSweepButtonLabel(snapshot.all)}
          kind="destructive"
          disabled={busy}
          onPress={confirm}
        />
      </View>
    </View>
  );
}

function Item({
  title,
  lines,
  tone,
}: {
  title: string;
  lines: readonly string[];
  tone: Tone;
}): ReactNode {
  return (
    <View style={styles.item}>
      <AppText kind="body">{title}</AppText>
      {lines.map((line) => (
        <AppText key={line} kind="footnote" tone={tone}>
          {line}
        </AppText>
      ))}
    </View>
  );
}

const NO_TITLES: ReadonlyMap<string, string> = new Map();

/** Names of tasks that may not be open here. One without an answer is absent. */
function useTaskTitles(
  remote: Remote,
  ids: readonly string[],
): ReadonlyMap<string, string> {
  const [titles, setTitles] = useState(NO_TITLES);
  useEffect(() => {
    if (ids.length === 0) return;
    const ended = new AbortController();
    call(
      remote,
      "epic.getTaskContexts",
      { taskIds: ids.slice(0, GET_TASK_CONTEXTS_MAX_IDS) },
      ended.signal,
    ).then(
      ({ tasks }) =>
        setTitles(
          new Map(
            Object.values(tasks).flatMap((task) => {
              const light = isFoundTaskContext(task)
                ? task.task.epic?.light
                : null;
              const title = light?.title.trim();
              return light && title ? [[light.id, title] as const] : [];
            }),
          ),
        ),
      () => undefined,
    );
    return () => ended.abort();
  }, [remote, ids]);
  return titles;
}

const styles = StyleSheet.create({
  body: { paddingBottom: 24 },
  lead: { gap: 8, paddingHorizontal: 32, paddingVertical: 12 },
  item: { gap: 3, paddingHorizontal: 16, paddingVertical: 12 },
  bar: { paddingHorizontal: 16, paddingTop: 10 },
});
