import { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  deleteTaskFacts,
  summarizeTaskDelete,
  worktreeListDescription,
  type DeleteTaskKind,
} from "@/components/epics/delete-tasks-summary";
import { groupDeleteWorktrees } from "@/components/epics/delete-worktree-groups";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import type { TaskDeleteWorktreeCandidate } from "@/hooks/epic/use-task-delete-worktree-candidates-query";
import type { ComputerClient } from "../../../client";
import { taskActivity } from "../../../live/directory/activity";
import {
  deleteTasks,
  readDeleteWorktrees,
  type DeletedTasks,
} from "../../../live/directory/taskActions";
import { useAppearance } from "../../appearance";
import {
  AppText,
  Group,
  haptic,
  PrimaryButton,
  Row,
  Symbol,
  toast,
} from "../../parts";
import { useNavigator } from "../../shell/navigator";

/**
 * Says what deleting these tasks loses, offers the worktrees only they use,
 * and deletes. Present it as a sheet.
 */
export function DeleteTasks({
  computer,
  ids,
  items,
  computerName,
  onDeleted,
}: {
  computer: ComputerClient;
  /** Every task to delete. */
  ids: readonly string[];
  /** The ones whose row is loaded. A task without one is only counted. */
  items: readonly HistoryItem[];
  computerName: (hostId: string) => string | null;
  onDeleted: (ids: readonly string[]) => void;
}) {
  const go = useNavigator();
  const { bottom } = useSafeAreaInsets();
  const hostId = computer.remote?.hostId ?? null;
  const summary = useMemo(
    () =>
      summarizeTaskDelete({
        ids,
        facts: items.map((item) =>
          deleteTaskFacts(item, {
            working: taskActivity(item.epicId).working.size > 0,
            tellPinned: ids.length > 1,
            deletingHostId: hostId,
            computerName,
          }),
        ),
      }),
    [ids, items, hostId, computerName],
  );

  const [worktrees, setWorktrees] = useState<
    readonly TaskDeleteWorktreeCandidate[] | null
  >(null);
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  useEffect(() => {
    const reading = new AbortController();
    readDeleteWorktrees(computer, ids, reading.signal).then(
      (found) => {
        if (!reading.signal.aborted) setWorktrees(found);
      },
      () => {
        // Nothing is offered when the list could not be read whole.
        if (!reading.signal.aborted) setWorktrees([]);
      },
    );
    return () => reading.abort();
  }, [computer, ids]);
  const isChecked = (worktree: TaskDeleteWorktreeCandidate) =>
    changed.get(worktree.worktreePath) ?? worktree.provenRemovable;
  const check = (
    list: readonly TaskDeleteWorktreeCandidate[],
    checked: boolean,
  ) => {
    haptic("selection");
    setChanged(
      new Map([
        ...changed,
        ...list.map((item): [string, boolean] => [item.worktreePath, checked]),
      ]),
    );
  };

  const [busy, setBusy] = useState(false);
  const confirm = () => {
    setBusy(true);
    deleteTasks(computer, ids, (worktrees ?? []).filter(isChecked)).then(
      (result) => {
        go.back();
        onDeleted(result.deleted);
        tell(result);
      },
      (error: Error) => {
        setBusy(false);
        toast({ message: error.message, tone: "error" });
      },
    );
  };
  const groups = worktrees && groupDeleteWorktrees(worktrees);

  return (
    <View style={styles.fill}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.page}
      >
        <View style={styles.top}>
          <AppText kind="title" accessibilityRole="header">
            {summary.title}
          </AppText>
          <AppText kind="subhead" tone="muted">
            {summary.description}
          </AppText>
        </View>
        {summary.lines.length > 0 && (
          <View style={styles.lines}>
            {summary.lines.map((line) => (
              <View key={line.key} style={styles.line}>
                <LineSymbol kinds={line.kinds} />
                <View style={styles.fill}>
                  <AppText kind="subhead">
                    <AppText kind="subhead" weight="600">
                      {line.lead}
                    </AppText>
                    {!!line.rest && ` ${line.rest}`}
                  </AppText>
                  {line.isTotal && (
                    <AppText kind="footnote" tone="muted" numberOfLines={3}>
                      {line.tasks.map((task) => task.title).join(", ")}
                    </AppText>
                  )}
                </View>
              </View>
            ))}
          </View>
        )}
        {worktrees !== null && worktrees.length > 0 && (
          <Group
            title="Remove local worktrees too?"
            footer={worktreeListDescription(computer.name)}
          >
            {groups
              ? groups.map((group) => {
                  const on = group.candidates.filter(isChecked).length;
                  return (
                    <WorktreeRow
                      key={group.kind}
                      title={group.label}
                      subtitle={null}
                      checked={
                        on === group.candidates.length
                          ? true
                          : on
                            ? "some"
                            : false
                      }
                      onPress={() =>
                        check(group.candidates, on < group.candidates.length)
                      }
                    />
                  );
                })
              : worktrees.map((worktree) => {
                  const warning = worktreeWarning(worktree);
                  return (
                    <WorktreeRow
                      key={worktree.worktreePath}
                      title={worktree.branch ?? "Detached HEAD"}
                      subtitle={[
                        worktree.repoLabel,
                        worktree.worktreePath,
                        warning,
                      ]
                        .filter(Boolean)
                        .join("\n")}
                      checked={isChecked(worktree)}
                      onPress={() => check([worktree], !isChecked(worktree))}
                    />
                  );
                })}
          </Group>
        )}
      </ScrollView>
      <View style={[styles.buttons, { paddingBottom: bottom + 12 }]}>
        <PrimaryButton
          kind="destructive"
          label={
            worktrees === null ? "Checking worktrees…" : summary.confirmLabel
          }
          busy={busy || worktrees === null}
          onPress={confirm}
        />
      </View>
    </View>
  );
}

function LineSymbol({ kinds }: { kinds: readonly DeleteTaskKind[] }) {
  const { colors } = useAppearance();
  return (
    <Symbol
      name={
        kinds.includes("factory")
          ? "shippingbox"
          : kinds.includes("shared")
            ? "person.2"
            : kinds.includes("working")
              ? "ellipsis.circle"
              : "pin"
      }
      size={17}
      color={colors.muted}
    />
  );
}

function WorktreeRow({
  title,
  subtitle,
  checked,
  onPress,
}: {
  title: string;
  subtitle: string | null;
  checked: boolean | "some";
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Row
      title={title}
      subtitle={subtitle ?? undefined}
      selected={checked === true}
      leading={
        <Symbol
          name={
            checked === "some"
              ? "minus.circle.fill"
              : checked
                ? "checkmark.circle.fill"
                : "circle"
          }
          size={21}
          color={checked ? colors.accent : colors.muted}
        />
      }
      onPress={onPress}
    />
  );
}

/** What removing the worktree could lose, as far as the computer could tell. */
function worktreeWarning(worktree: TaskDeleteWorktreeCandidate): string | null {
  const { uncommittedCount, branch, branchStatus: status } = worktree;
  if (uncommittedCount > 0)
    return `${uncommittedCount} uncommitted ${uncommittedCount === 1 ? "change" : "changes"} will be lost`;
  if (branch === null) return "Commits could be orphaned by removal";
  if (status === null) return "Branch status unverified";
  if (status.mergedIntoDefault) return null;
  if (status.ahead === null)
    return "Commits that exist only here, never pushed";
  return status.ahead > 0
    ? `${status.ahead} ${status.ahead === 1 ? "commit" : "commits"} not on the default branch`
    : null;
}

const tasksWord = (count: number) =>
  count === 1 ? "1 task" : `${count} tasks`;
const worktreesWord = (count: number) =>
  count === 1 ? "1 worktree" : `${count} worktrees`;

function tell({ deleted, failed, worktrees }: DeletedTasks) {
  if (failed.length) {
    const reasons = [...new Set(failed.map(({ message }) => message))];
    toast({
      message:
        `Couldn’t delete ${tasksWord(failed.length)}.` +
        (reasons.length === 1 ? ` ${reasons[0]}` : ""),
      tone: "error",
    });
  } else toast({ message: `Deleted ${tasksWord(deleted.length)}` });
  void worktrees?.then(({ removed, failed: kept, uncertain }) => {
    if (kept.length)
      toast({
        message: `${worktreesWord(kept.length)} couldn’t be removed.`,
        tone: "error",
      });
    else if (uncertain.length)
      toast({
        message: `Still removing ${worktreesWord(uncertain.length)}. A notification will say when it’s done.`,
      });
    else toast({ message: `Removed ${worktreesWord(removed.length)}` });
  });
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { paddingBottom: 16 },
  top: { paddingHorizontal: 20, paddingTop: 8, gap: 4 },
  lines: { paddingHorizontal: 20, paddingTop: 16, gap: 12 },
  line: { flexDirection: "row", gap: 10 },
  buttons: { paddingHorizontal: 16, paddingTop: 10 },
});
